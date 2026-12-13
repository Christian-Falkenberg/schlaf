// Sync between devices through one file in a private GitHub repository.
// Optional end-to-end encryption: with a password GitHub only ever sees ciphertext.
import { decodeBackup, encodeSyncFile, mergeSync } from './model.js?v=1.4';

export const SYNC_FILE = 'schlafdaten.json';
export const github = { api: 'https://api.github.com' };

export class SyncError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

// ---- Bytes <-> base64 / text ---------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function b64ToBytes(b64) {
  const s = atob(String(b64).replace(/\s/g, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

// ---- GitHub contents API ----------------------------------------------------

export const validRepo = (repo) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '');
const repoPath = (cfg) => `/repos/${cfg.repo.split('/').map(encodeURIComponent).join('/')}`;

async function request(cfg, method, path, { body = null, accept = 'application/vnd.github+json' } = {}) {
  const headers = { Authorization: `Bearer ${cfg.token}`, Accept: accept };
  if (body) headers['Content-Type'] = 'application/json';
  try {
    return await fetch(`${github.api}${path}`, { method, headers, cache: 'no-store', body: body ? JSON.stringify(body) : undefined });
  } catch (_) {
    throw new SyncError('Keine Verbindung zu GitHub.', 'offline');
  }
}

function failure(res) {
  if (res.status === 401) return new SyncError('Der Zugangsschlüssel ist ungültig oder abgelaufen.', 'auth');
  if (res.status === 403) return new SyncError('Kein Zugriff. Der Schlüssel braucht „Contents: Read and write“ für dieses Repo.', 'auth');
  if (res.status === 404) return new SyncError('Repo nicht gefunden. Prüf den Namen und ob der Schlüssel für dieses Repo gilt.', 'notfound');
  return new SyncError(`GitHub meldet Fehler ${res.status}.`, 'http');
}

/** Setup check: the repo must exist, be reachable with the key and be private. */
export async function checkRepo(cfg) {
  const res = await request(cfg, 'GET', repoPath(cfg));
  if (!res.ok) throw failure(res);
  const info = await res.json();
  if (!info.private) throw new SyncError('Dieses Repo ist öffentlich. Für deine Schlafdaten bitte ein privates Repo nehmen.', 'public');
  return info;
}

async function pull(cfg) {
  const path = `${repoPath(cfg)}/contents/${SYNC_FILE}`;
  const res = await request(cfg, 'GET', path);
  if (res.status === 404) return null; // no sync file yet
  if (!res.ok) throw failure(res);
  const meta = await res.json();
  if (meta.content && meta.encoding === 'base64') return { sha: meta.sha, text: dec.decode(b64ToBytes(meta.content)) };
  // Files over 1 MB come without content: fetch them raw
  const raw = await request(cfg, 'GET', path, { accept: 'application/vnd.github.raw+json' });
  if (!raw.ok) throw failure(raw);
  return { sha: meta.sha, text: await raw.text() };
}

/** Returns the new sha, or null when the file changed in the meantime. */
async function push(cfg, text, sha) {
  const body = { message: 'Schlafdaten aktualisiert', content: bytesToB64(enc.encode(text)) };
  if (sha) body.sha = sha;
  const res = await request(cfg, 'PUT', `${repoPath(cfg)}/contents/${SYNC_FILE}`, { body });
  if (res.status === 409 || res.status === 422) return null;
  if (!res.ok) throw failure(res);
  const out = await res.json();
  return (out.content && out.content.sha) || 'ok';
}

// ---- Encryption (AES-GCM, key from the password via PBKDF2) ----------------

const ITERATIONS = 310000;
const keyCache = new Map(); // memory only

async function keyFor(pass, saltB64, iterations) {
  const id = `${iterations}:${saltB64}:${pass}`;
  if (!keyCache.has(id)) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    keyCache.set(id, await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: b64ToBytes(saltB64), iterations },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    ));
  }
  return keyCache.get(id);
}

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

export async function encryptText(text, pass, saltB64 = null) {
  const salt = saltB64 || bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = enc.encode(text);
  const gzip = typeof CompressionStream !== 'undefined';
  const packed = gzip ? await pipe(plain, new CompressionStream('gzip')) : plain;
  const key = await keyFor(pass, salt, ITERATIONS);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, packed));
  return JSON.stringify({
    app: 'Schlaftagebuch', encrypted: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS, gzip,
    salt, iv: bytesToB64(iv), data: bytesToB64(data),
  });
}

export async function decryptText(obj, pass) {
  if (!pass) throw new SyncError('Die Daten im Repo sind verschlüsselt. Gib unter „Ändern …“ das Passwort ein.', 'pass');
  let plain;
  try {
    const key = await keyFor(pass, obj.salt, Number(obj.iterations) || ITERATIONS);
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(obj.iv) }, key, b64ToBytes(obj.data)));
  } catch (_) {
    throw new SyncError('Das Passwort passt nicht zu den Daten im Repo.', 'pass');
  }
  return dec.decode(obj.gzip ? await pipe(plain, new DecompressionStream('gzip')) : plain);
}

// ---- One sync round ---------------------------------------------------------

/**
 * Pull, merge (newer change wins per day), apply locally, push when the repo is behind.
 * Retries when another device pushed in between.
 */
export async function syncOnce(cfg, store) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const remote = await pull(cfg);
    let remoteData = null;
    let salt = null;
    if (remote) {
      let parsed;
      try { parsed = JSON.parse(remote.text); } catch (_) { throw new SyncError('Die Datei im Repo ist beschädigt.', 'data'); }
      let text = remote.text;
      if (parsed && parsed.encrypted) {
        salt = parsed.salt;
        text = await decryptText(parsed, cfg.pass);
      }
      try { remoteData = decodeBackup(text); } catch (_) { throw new SyncError('Die Datei im Repo ist keine Schlaf-Datei.', 'data'); }
    }
    const local = store.syncState();
    const { data, fromRemote } = remoteData ? mergeSync(local, remoteData) : { data: local, fromRemote: 0 };
    const mergedText = encodeSyncFile(data.entries, data);
    if (mergedText !== encodeSyncFile(local.entries, local)) store.replaceAll(data);
    const remoteText = remoteData ? encodeSyncFile(remoteData.entries, remoteData) : null;
    const encrypt = !!cfg.pass;
    if (mergedText === remoteText && encrypt === !!salt) return { fromRemote, pushed: false };
    const body = encrypt ? await encryptText(mergedText, cfg.pass, salt) : mergedText;
    if (await push(cfg, body, remote && remote.sha)) return { fromRemote, pushed: true };
  }
  throw new SyncError('Die Daten haben sich gleichzeitig geändert. Bitte gleich noch einmal synchronisieren.', 'conflict');
}

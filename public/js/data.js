// Settings, chats and media, all kept in this browser, plus the server API.
import { newId } from './util.js';

const LEGACY = 'vgpt.state.v1', KEY = 'vgpt.settings.v2';
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };

export const settings = Object.assign({
  mode: 'agent', maxSteps: 50, orchestrator: '', budget: 5, approveOver: 1, privateOnly: false, safeMode: true, referenceRights: false, referenceSubject: 'unknown', adultContent: false, adultConsentAt: null, theme: 'auto',
  swarm: false, whenOut: 'auto', effort: '', quality: '', off: [], instructions: '',
  direct: { type: 'text', models: {}, params: {} }, shares: [],
}, read(KEY));
// Upgrade the old pair of defaults once. Preserve custom thresholds and limits.
if (!settings.runApprovalV1) {
  if (settings.approveOver === 0.5 && settings.whenOut === 'ask') {
    settings.approveOver = 1; settings.whenOut = 'auto';
  }
  settings.runApprovalV1 = true;
}
export const saveSettings = () => { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {} };

// The key and free-use count stay in the classic studio's record so both share them.
export const account = { get key() { return read(LEGACY).key || ''; }, get freeUses() { return read(LEGACY).freeUses || 0; } };
export const setAccount = (patch) => localStorage.setItem(LEGACY, JSON.stringify({ ...read(LEGACY), ...patch }));

// ── server API ──
export async function api(path, { method = 'GET', body, headers = {}, raw, signal } = {}) {
  const h = { ...headers }; const key = account.key;
  if (key) h['x-venice-key'] = key;
  if (body !== undefined && !raw) h['content-type'] = 'application/json';
  let r;
  try { r = await fetch(path, { method, headers: h, body: raw ? body : body === undefined ? undefined : JSON.stringify(body), signal }); }
  catch (e) { if (e.name === 'AbortError') throw e; throw Object.assign(new Error('Can’t reach vGPT. Check your connection.'), { offline: true }); }
  if (r.ok) return r;
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = {}; }
  const err = d.error;
  let msg = typeof err === 'string' ? err : err?.message || `Request failed (${r.status})`;
  if (d.issues?.length) msg += `: ${d.issues.slice(0, 2).map(i => `${(i.path || []).join('.')} ${i.message}`).join('; ')}`;
  throw Object.assign(new Error(msg), { status: r.status, data: d, code: d.code });
}
export const getJson = async (p) => (await api(p)).json();
export const postJson = async (p, body, o) => (await api(p, { method: 'POST', body, ...o })).json();

// ── IndexedDB ──
const open = new Promise((resolve) => {
  try {
    const q = indexedDB.open('vgpt-chat', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('chats', { keyPath: 'id' }); q.result.createObjectStore('blobs', { keyPath: 'id' }); };
    q.onsuccess = () => resolve(q.result); q.onerror = () => resolve(null);
  } catch { resolve(null); }
});
const memory = { chats: new Map(), blobs: new Map() }; // private browsing fallback
async function tx(store, mode, fn) {
  const db = await open;
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode), rq = fn(t.objectStore(store));
    t.oncomplete = () => resolve(rq?.result); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
  });
}
const hasDb = async () => !!(await open);
export const db = {
  async all(s) { return (await hasDb()) ? tx(s, 'readonly', o => o.getAll()) : [...memory[s].values()]; },
  async get(s, id) { return (await hasDb()) ? tx(s, 'readonly', o => o.get(id)) : memory[s].get(id); },
  async put(s, v) { if (await hasDb()) await tx(s, 'readwrite', o => o.put(v)); else memory[s].set(v.id, structuredClone(v)); },
  async del(s, id) { if (await hasDb()) await tx(s, 'readwrite', o => o.delete(id)); else memory[s].delete(id); },
  async clear(s) { if (await hasDb()) await tx(s, 'readwrite', o => o.clear()); else memory[s].clear(); },
};

// ── files ──
const urls = new Map(), onServer = new Set(), fetching = new Map();
export function keepFile(rec, chatId, blob) {
  if (fetching.has(rec.id)) return fetching.get(rec.id);
  const p = (async () => {
    if (!blob && await db.get('blobs', rec.id)) return;
    if (!blob) { blob = await (await api(`/f/${rec.id}?raw`)).blob(); onServer.add(rec.id); }
    await db.put('blobs', { ...rec, blob, chatId, at: Date.now() });
  })().finally(() => fetching.delete(rec.id));
  fetching.set(rec.id, p); return p;
}
export async function blobOf(rec) {
  await fetching.get(rec.id)?.catch(() => {});
  const b = await db.get('blobs', rec.id);
  if (b) return b.blob;
  return (await api(`/f/${rec.id}?raw`)).blob();
}
export async function urlOf(rec) {
  if (!urls.has(rec.id)) urls.set(rec.id, blobOf(rec).then(b => URL.createObjectURL(b.type === rec.mime ? b : new Blob([b], { type: rec.mime }))).catch(e => { urls.delete(rec.id); throw e; }));
  return urls.get(rec.id);
}
export async function upload(ids) {
  for (const id of ids) {
    const f = await db.get('blobs', id);
    if (!f) throw new Error('One of this chat’s files is missing from this browser, so it can’t be sent.');
    const q = new URLSearchParams({ mime: f.mime, name: f.name || '', refs: JSON.stringify(f.refs || {}) });
    await api(`/api/files/${id}?${q}`, { method: 'PUT', body: f.blob, raw: true, headers: { 'content-type': 'application/octet-stream' } });
    onServer.add(id);
  }
}
// Runs `fn`, uploading whatever files the server reports missing, then retrying.
export async function withFiles(fn) {
  try { return await fn(); } catch (e) {
    if (e.status !== 409 || !e.data?.missing) throw e;
    await upload(e.data.missing); return fn();
  }
}
// Artifact previews load from the server, where they run sandboxed.
export async function ensureServed(rec) {
  const need = [];
  for (const id of [rec.id, ...Object.values(rec.refs || {})]) {
    if (onServer.has(id)) continue;
    const r = await fetch(`/f/${id}?raw`, { method: 'HEAD' }).catch(() => null);
    if (r?.ok) onServer.add(id); else need.push(id);
  }
  if (need.length) await upload(need);
  return `/f/${rec.id}`;
}

// ── models ──
export const catalog = { models: [], styles: [], shared: false, ready: false, error: null };
export async function loadCatalog() {
  catalog.error = null;
  try { catalog.shared = !!(await getJson('/api/config')).sharedKey; } catch {}
  if (!account.key && !catalog.shared) { catalog.ready = true; return; }
  try {
    const result = await getJson('/api/models?type=all');
    catalog.models = result.data || []; catalog.at = result.at;
  } catch (e) { catalog.error = e; }
  catalog.ready = true;
  getJson('/api/image/styles').then(s => { catalog.styles = s.data || []; }).catch(() => {});
}
export { newId };

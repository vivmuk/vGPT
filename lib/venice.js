// Venice API client used by the agent: retries, streaming chat, async media
// polling, and the live model catalog.
const BASE = process.env.VENICE_API_BASE || 'https://api.venice.ai/api/v1';

class VeniceError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data; }
}

function messageFrom(data, status) {
  const e = data && data.error;
  let msg = typeof e === 'string' ? e : (e && e.message) || (data && data.message) || '';
  const issues = (data && data.issues) || (e && e.issues);
  if (Array.isArray(issues) && issues.length) {
    msg += ' — ' + issues.slice(0, 3).map(i => `${(i.path || []).join('.')}: ${i.message}`).join('; ');
  }
  return msg || `Venice error ${status}`;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => { clearTimeout(t); reject(signal.reason); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

class Venice {
  constructor(key, signal) { this.key = key; this.signal = signal; }

  // retries: only safe where a duplicate request can't double-charge. Queueing
  // and synchronous generation pass 0 for 5xx but still retry on 429.
  async request(endpoint, { method = 'POST', body, form, timeoutMs = 120_000, retries = 2, only429 = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        const signals = [AbortSignal.timeout(timeoutMs)];
        if (this.signal) signals.push(this.signal);
        const headers = { Authorization: `Bearer ${this.key}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        res = await fetch(BASE + endpoint, {
          method, headers, signal: AbortSignal.any(signals),
          body: form || (body !== undefined ? JSON.stringify(body) : undefined),
        });
      } catch (err) {
        if (this.signal?.aborted) throw err;
        if (attempt < retries && !only429) { await sleep(800 * 2 ** attempt, this.signal); continue; }
        throw new VeniceError(err.name === 'TimeoutError' ? 'Venice took too long to respond' : `Network error reaching Venice: ${err.message}`, 0);
      }
      if (res.ok) return res;
      const text = await res.text().catch(() => '');
      let data; try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 400) }; }
      const canRetry = only429 ? res.status === 429 : RETRYABLE.has(res.status);
      if (attempt < retries && canRetry) {
        const after = Number(res.headers.get('retry-after'));
        await sleep(after > 0 ? Math.min(after, 30) * 1000 : 1200 * 2 ** attempt, this.signal);
        continue;
      }
      throw new VeniceError(messageFrom(data, res.status), res.status, data);
    }
  }

  async json(endpoint, body, opts) { return (await this.request(endpoint, { body, ...opts })).json(); }

  async binary(endpoint, body, opts) {
    const res = await this.request(endpoint, { body, timeoutMs: 180_000, only429: true, ...opts });
    return { buffer: Buffer.from(await res.arrayBuffer()), mime: cleanMime(res.headers.get('content-type')), headers: res.headers };
  }

  // Streams a chat completion and returns the assembled assistant message.
  async chat(body, { onText, onReasoning, onToolDraft, timeoutMs = 600_000 } = {}) {
    for (let attempt = 0; ; attempt++) {
      let emitted = false;
      const mark = (fn) => fn && ((d) => { emitted = true; fn(d); });
      try {
        return await this.chatOnce(body, mark(onText), mark(onReasoning), timeoutMs, onToolDraft);
      } catch (err) {
        // A stream that dies mid-sentence can't be replayed without duplicating
        // what the reader already saw, so only silent failures are retried.
        const transient = err.midStream && (!err.status || RETRYABLE.has(err.status));
        if (!transient || emitted || attempt >= 2 || this.signal?.aborted) throw err;
        await sleep(1500 * 2 ** attempt, this.signal);
      }
    }
  }

  async chatOnce(body, onText, onReasoning, timeoutMs, onToolDraft) {
    const res = await this.request('/chat/completions', { body: { ...body, stream: true }, timeoutMs });
    const out = { content: '', reasoning: '', toolCalls: [], details: [], finish: null, usage: null, cost: null, citations: [] };
    const dec = new TextDecoder();
    let buf = '';
    const handle = (line) => {
      if (!line.startsWith('data:')) return;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') return;
      let j; try { j = JSON.parse(raw); } catch { return; }
      if (j.error) {
        const e = new VeniceError(messageFrom(j, 0), j.error.code === 'model_overloaded' ? 429 : (j.error.code === 'content_blocked_by_provider' ? 422 : 502), j);
        e.midStream = true; throw e;
      }
      if (j.usage) out.usage = j.usage;
      if (j.cost) out.cost = j.cost;
      if (j.venice_parameters?.web_search_citations?.length) out.citations = j.venice_parameters.web_search_citations;
      const ch = j.choices?.[0]; if (!ch) return;
      if (ch.finish_reason) out.finish = ch.finish_reason;
      const d = ch.delta || ch.message || {};
      const r = d.reasoning_content || d.reasoning;
      if (r || d.content || d.tool_calls?.length) out.firstAt ||= Date.now();
      if (typeof r === 'string' && r) { out.reasoning += r; onReasoning?.(r); }
      if (typeof d.content === 'string' && d.content) { out.content += d.content; onText?.(d.content); }
      if (Array.isArray(d.reasoning_details)) mergeDetails(out.details, d.reasoning_details);
      for (const tc of d.tool_calls || []) {
        const i = tc.index ?? (tc.id ? out.toolCalls.length : Math.max(0, out.toolCalls.length - 1));
        const slot = out.toolCalls[i] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
        for (const [k, v] of Object.entries(tc)) if (!['index', 'id', 'type', 'function'].includes(k)) slot[k] = v;
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.function.name = tc.function.name;
        const a = tc.function?.arguments;
        if (a) slot.function.arguments += typeof a === 'string' ? a : JSON.stringify(a);
        if (a) onToolDraft?.(slot.function);
      }
    };
    try {
      if ((res.headers.get('content-type') || '').includes('application/json')) {
        handle('data:' + JSON.stringify(await res.json()));
      } else {
        for await (const chunk of res.body) {
          buf += dec.decode(chunk, { stream: true });
          const lines = buf.split('\n'); buf = lines.pop();
          lines.forEach(handle);
        }
        if (buf) handle(buf);
      }
    } catch (err) { if (!this.signal?.aborted) err.midStream = true; throw err; }
    out.toolCalls = out.toolCalls.filter(t => t && t.function.name);
    out.toolCalls.forEach((t, i) => { if (!t.id) t.id = `call_${Date.now().toString(36)}_${i}`; });
    return out;
  }

  // Shared poll loop for /video and /audio jobs. Transient 5xx/429s mid-render
  // are documented as retryable, so they consume a budget rather than fail.
  async pollJob(kind, { model, queueId, downloadUrl }, onProgress, maxMs = 30 * 60_000) {
    const started = Date.now();
    let delay = 3000, soft = 0, misses = 0;
    while (Date.now() - started < maxMs) {
      await sleep(delay, this.signal);
      delay = Math.min(delay + 500, 8000);
      let res;
      try {
        res = await this.request(`/${kind}/retrieve`, { body: { model, queue_id: queueId }, timeoutMs: 180_000, retries: 0 });
        soft = 0;
      } catch (err) {
        if (this.signal?.aborted) throw err;
        if ((err.status && !RETRYABLE.has(err.status)) || ++soft > 12) throw err;
        continue;
      }
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) return { buffer: Buffer.from(await res.arrayBuffer()), mime: cleanMime(ct) };
      const j = await res.json();
      const url = j.download_url || j.url || downloadUrl;
      if (j.status === 'COMPLETED' && url) {
        try {
          const m = await fetch(url, { signal: this.signal });
          if (m.ok) return { buffer: Buffer.from(await m.arrayBuffer()), mime: cleanMime(m.headers.get('content-type')) || 'video/mp4' };
        } catch (err) { if (this.signal?.aborted) throw err; }
        if (++misses > 5) throw new VeniceError('The clip was rendered and paid for, but it could not be downloaded from Venice. Do not generate it again. Tell the user what happened.', 502);
      } else if (j.status === 'FAILED') throw new VeniceError(messageFrom(j, 0), 500);
      const cur = j.execution_duration ?? Date.now() - started;
      onProgress?.(j.average_execution_time ? Math.min(0.96, cur / j.average_execution_time) : null);
    }
    throw new VeniceError('Timed out waiting for Venice to finish rendering', 504);
  }
}

// reasoning_details arrive as fragments keyed by index; providers require them
// back intact during a tool loop.
function mergeDetails(acc, parts) {
  for (const p of parts) {
    const hit = p.index != null && acc.find(a => a.index === p.index && a.type === p.type);
    if (!hit) { acc.push({ ...p }); continue; }
    for (const k of ['text', 'summary', 'data']) if (typeof p[k] === 'string') hit[k] = (hit[k] || '') + p[k];
    if (p.signature) hit.signature = p.signature;
  }
}

const cleanMime = (s) => (s || '').split(';')[0].trim().toLowerCase();

const evolution = require('./evolution');
const { excluded } = require('./router');
const digest = key => require('node:crypto').createHash('sha256').update(key).digest('hex');
const catalogs = new Map();
let dir, sharedId;
function initCatalog(directory, shared) {
  dir = directory; sharedId = shared && digest(shared);
}
const FRESH = 5 * 60_000, MAX_AGE = 30 * 60_000;
async function getCatalog(key, { wait = false, force = false } = {}) {
  const id = digest(key), now = Date.now();
  let slot = catalogs.get(id);
  if (!slot) {
    if (catalogs.size >= 128) {
      const victim = [...catalogs].find(([,s]) => !s.pending && !s.profile?.probing && !s.profile?.timer && !s.profile?.active);
      if (victim) catalogs.delete(victim[0]);
      else throw new VeniceError('Catalog busy. Try again shortly.', 503);
    }
    slot = {}; catalogs.set(id, slot);
  }
  const p = slot.profile, age = now - (p?.at || 0);
  if (p && age < (force ? 10_000 : FRESH)) return p.models;
  if (!slot.pending && (!p || age >= MAX_AGE || now >= (slot.retryAt || 0))) {
    slot.pending = (async () => {
      const [j, next] = await Promise.all([
        new Venice(key).json('/models?type=all', undefined, { method: 'GET', timeoutMs: 15_000, retries: 1 }),
        p || evolution.openProfile(id, dir, id === sharedId),
      ]);
      const models = Array.isArray(j.data) && j.data.filter(m => m && typeof m.id === 'string' && typeof m.type === 'string' && !excluded(m));
      if (!models?.length) throw new VeniceError('Venice returned no models for this key', 502);
      next.scheduled = !next.shared && key === process.env.VENICE_BENCHMARK_KEY;
      evolution.install(next, models);
      slot.profile = next; slot.retryAt = 0;
      return models;
    })().catch(e => {
      slot.retryAt = Date.now() + 30_000;
      if (!p || [401,403].includes(e.status)) catalogs.delete(id);
      throw e;
    }).finally(() => { slot.pending = null; });
  }
  // A stale but usable snapshot stays available to concurrent runs during a refresh.
  if (p && age < MAX_AGE && (!wait || !slot.pending)) {
    slot.pending?.catch(() => {});
    return p.models;
  }
  return slot.pending;
}
module.exports = { Venice, VeniceError, getCatalog, initCatalog, BASE };

const crypto = require('crypto');
const compression = require('compression');
const express = require('express');
const path = require('path');
const fs = require('fs');

// ═══════════════════════════════════════════════════════════════════════════
// vGPT — Venice AI Super App server
// Serves the static PWA in /public and proxies the FULL Venice AI API surface:
//   chat · image generate/edit/multi-edit/upscale/background-remove/styles
//   video (queue/retrieve/quote/complete) · music (audio queue/retrieve/...)
//   speech (TTS) · transcription (STT) · document parsing · embeddings · billing
//
// API key resolution (so "anyone with the key can use it"):
//   1. Per-request header `x-venice-key` (bring-your-own-key, never stored)
//   2. Server env `VENICE_API_KEY` (shared key baked into the deployment)
// ═══════════════════════════════════════════════════════════════════════════

const VENICE_API_BASE = process.env.VENICE_API_BASE || 'https://api.venice.ai/api/v1';
const SERVER_API_KEY = process.env.VENICE_API_KEY || '';

const app = express();
app.set('trust proxy', 1); // one hop: Railway's edge
// Event streams must reach the phone token by token, so they are never compressed.
app.use(compression({ filter: (req, res) => !/event-stream/.test(res.getHeader('Content-Type') || '') && compression.filter(req, res) }));
const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DIST_DIR = path.join(__dirname, 'dist');
// Prefer the hand-built PWA in /public; fall back to an Expo export if present.
const WEB_ROOT = fs.existsSync(PUBLIC_DIR) ? PUBLIC_DIR : DIST_DIR;

// /api/files takes raw bytes of any type and parses its own body.
const jsonBody = express.json({ limit: '60mb' });
const textBody = express.text({ type: 'text/plain', limit: '60mb' });
app.use((req, res, next) => (req.path.startsWith('/api/files/') ? next() : jsonBody(req, res, (e) => (e ? next(e) : textBody(req, res, next)))));

const { excluded } = require('./lib/router');
// Classic Studio has its own proxy and can retain an old model selection.
app.use('/api', (req,res,next) => {
  const body = req.body;
  if (req.method === 'POST' && [body?.model,body?.modelId].some(id => id && excluded({id}))) {
    return res.status(400).json({ error: 'This model is excluded from vGPT.' });
  }
  next();
});

// CORS for the /api surface.
app.use('/api', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-venice-key');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

console.log('=== vGPT server starting ===');
console.log('Node:', process.version, '| PORT:', PORT);
console.log('Shared VENICE_API_KEY:', SERVER_API_KEY ? 'set' : 'NOT SET (users must bring their own key)');
console.log('Web root:', WEB_ROOT, fs.existsSync(WEB_ROOT) ? '(ok)' : '(MISSING!)');

// ── helpers ──────────────────────────────────────────────────────────────────

// Resolve the key for this request: per-request override wins, else shared key.
function resolveKey(req) {
  const header = req.headers['x-venice-key'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  return SERVER_API_KEY;
}

function requireKey(req, res) {
  const key = resolveKey(req);
  if (!key) {
    res.status(401).json({
      error: 'No Venice API key available. Add your own key in Settings, or configure VENICE_API_KEY on the server.',
      code: 'NO_API_KEY',
    });
    return null;
  }
  return key;
}

// Default fetch timeout. 95s lines up with Venice's documented ~80s average
// for slow video models so generation completes before we give up, while still
// cutting off hung connections that would otherwise surface as Express 500s.
const VENICE_FETCH_TIMEOUT_MS = 95_000;
const VENICE_VIDEO_TIMEOUT_MS = 180_000; // video / audio queue+retrieve need more headroom

async function veniceFetch(key, endpoint, { method = 'GET', body, stream, timeoutMs } = {}) {
  const headers = { Authorization: `Bearer ${key}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (stream) headers['Accept'] = 'text/event-stream';
  // Determine default timeout by route family.
  const isAsync = endpoint.startsWith('/video/') || endpoint.startsWith('/audio/queue') || endpoint.startsWith('/audio/retrieve');
  const ms = timeoutMs ?? (isAsync ? VENICE_VIDEO_TIMEOUT_MS : VENICE_FETCH_TIMEOUT_MS);
  const ctl = new AbortController();
  const tid = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(`${VENICE_API_BASE}${endpoint}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
  } finally {
    clearTimeout(tid);
  }
}

// Forward a JSON request and return Venice's JSON verbatim (status preserved).
// Logs upstream errors so we can debug the 500 cascade hits on /video/retrieve.
async function proxyJson(req, res, endpoint, method = 'POST') {
  const key = requireKey(req, res);
  if (!key) return;
  try {
    const r = await veniceFetch(key, endpoint, {
      method,
      body: method === 'GET' ? undefined : (req.body ?? {}),
    });
    const text = await r.text();
    if (!r.ok) {
      console.warn(`[proxyJson ${endpoint}] upstream ${r.status}: ${text.slice(0, 300)}`);
    }
    res.status(r.status);
    res.setHeader('Content-Type', 'application/json');
    passMeta(r, res);
    res.send(text && isJson(text) ? text : JSON.stringify({ error: text || `Venice error ${r.status}` }));
  } catch (err) {
    const isAbort = err?.name === 'AbortError' || /aborted|abort/i.test(err?.message || '');
    console.error(`proxyJson ${endpoint}: ${isAbort ? 'TIMEOUT' : ''}${err.message}`);
    if (isAbort) {
      return res.status(504).json({ error: 'Venice upstream timed out', endpoint });
    }
    res.status(502).json({ error: 'Upstream request failed', details: err.message });
  }
}

// Forward a request whose successful response is binary (image/audio/video).
// Returns JSON: { data: "data:<ctype>;base64,...", contentType, ...meta }
// If Venice responds with JSON (status poll or error), it's passed through.
// On non-OK upstream we read the body once and forward as a structured JSON
// {error, status, upstreamBody} so the client can surface the actual reason
// and so we have a server-side record when something goes wrong (helps debug
// the "500 cascade" that hits /video/retrieve mid-poll).
async function proxyBinary(req, res, endpoint) {
  const key = requireKey(req, res);
  if (!key) return;
  try {
    const r = await veniceFetch(key, endpoint, { method: 'POST', body: req.body ?? {} });
    const ct = r.headers.get('content-type') || '';
    passMeta(r, res);

    if (ct.includes('application/json')) {
      const text = await r.text();
      if (!r.ok) {
        console.warn(`[proxyBinary ${endpoint}] upstream ${r.status} (${ct}, ${text.length} bytes): ${text.slice(0, 300)}`);
      }
      res.status(r.status).type('application/json');
      return res.send(text && isJson(text) ? text : JSON.stringify({ error: text }));
    }
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      console.warn(`[proxyBinary ${endpoint}] upstream ${r.status} non-JSON (${ct}, ${text.length} bytes): ${text.slice(0, 300)}`);
      return res.status(r.status).json({ error: text || `Venice error ${r.status}`, status: r.status });
    }
    // Successful binary: only safe up to a reasonable size per response. mp4
    // outputs rarely exceed 30MB; anything bigger is almost certainly a runaway
    // upstream and would OOM the proxy. Forward as base64 data URL.
    const aBuf = await r.arrayBuffer();
    if (aBuf.byteLength > 80 * 1024 * 1024) {
      console.error(`[proxyBinary ${endpoint}] upstream ${aBuf.byteLength} bytes exceeds 80MB cap; refusing to forward`);
      return res.status(502).json({ error: 'Upstream payload too large', bytes: aBuf.byteLength });
    }
    const buf = Buffer.from(aBuf);
    const dataUrl = `data:${ct};base64,${buf.toString('base64')}`;
    res.json({
      data: dataUrl,
      contentType: ct,
      bytes: buf.length,
      model: r.headers.get('x-venice-model-id') || undefined,
      modelName: r.headers.get('x-venice-model-name') || undefined,
      balance: r.headers.get('x-balance-remaining') || undefined,
    });
  } catch (err) {
    const isAbort = err?.name === 'AbortError' || /aborted|abort/i.test(err?.message || '');
    console.error(`proxyBinary ${endpoint}: ${isAbort ? 'TIMEOUT' : ''}${err.message}`);
    if (isAbort) {
      return res.status(504).json({ error: 'Venice upstream timed out', endpoint });
    }
    res.status(502).json({ error: 'Upstream request failed', details: err.message });
  }
}

function passMeta(r, res) {
  const bal = r.headers.get('x-balance-remaining');
  if (bal) res.setHeader('x-balance-remaining', bal);
}

function isJson(s) {
  try { JSON.parse(s); return true; } catch { return false; }
}

// Build a multipart/form-data body from a base64 payload (Node 18+ FormData/Blob).
function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl || '');
  if (!m) {
    // Maybe a raw base64 string with no prefix.
    return { blob: new Blob([Buffer.from(dataUrl || '', 'base64')]), type: 'application/octet-stream' };
  }
  return { blob: new Blob([Buffer.from(m[2], 'base64')], { type: m[1] }), type: m[1] };
}

// ── health / config ───────────────────────────────────────────────────────────

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), sharedKey: !!SERVER_API_KEY });
});

// Tells the client whether a shared key exists (so it can prompt for one if not).
app.get('/api/config', (req, res) => {
  res.json({ sharedKey: !!SERVER_API_KEY, hasKey: !!resolveKey(req) });
});

// ── models & styles (with a tiny cache) ─────────────────────────────────────────

const modelCache = new Map(); // key -> { at, body }
const MODEL_TTL = 60_000;

app.get('/api/models', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  const type = typeof req.query.type === 'string' ? req.query.type : 'all';
  if (type === 'all') {
    try {
      const data = await require('./lib/venice').getCatalog(key, { wait: true });
      return res.set('Cache-Control','private, no-store').json({ data, at: require('./lib/evolution').profile(data)?.at });
    } catch (e) { return res.status(e.status || 502).json({ error: e.message }); }
  }
  const cacheKey = type + ':' + crypto.createHash('sha256').update(key).digest('hex');
  const cached = modelCache.get(cacheKey);
  if (cached && Date.now() - cached.at < MODEL_TTL) {
    return res.type('application/json').send(cached.body);
  }
  try {
    const r = await veniceFetch(key, `/models?type=${encodeURIComponent(type)}`);
    let text = await r.text();
    if (r.ok) {
      const result = JSON.parse(text);
      if (Array.isArray(result.data)) result.data = result.data.filter(m => !excluded(m));
      text = JSON.stringify(result);
      modelCache.set(cacheKey, { at: Date.now(), body: text });
    }
    res.status(r.status).type('application/json').send(text);
  } catch (err) {
    console.error('models:', err.message);
    res.status(502).json({ error: 'Failed to fetch models', details: err.message });
  }
});

app.get('/api/image/styles', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  try {
    const r = await veniceFetch(key, '/image/styles');
    res.status(r.status).type('application/json').send(await r.text());
  } catch (err) {
    res.status(502).json({ error: 'Failed to fetch styles', details: err.message });
  }
});

// ── chat (streaming passthrough) ────────────────────────────────────────────────

app.post('/api/chat', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  try {
    const wantsStream = req.body?.stream !== false;
    const response = await veniceFetch(key, '/chat/completions', {
      method: 'POST',
      body: req.body,
      stream: wantsStream,
    });

    if (!response.ok) {
      const errorText = await response.text();
      return res.status(response.status).type('application/json')
        .send(isJson(errorText) ? errorText : JSON.stringify({ error: errorText }));
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream') && response.body) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const pump = async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) { res.end(); break; }
            res.write(decoder.decode(value, { stream: true }));
          }
        } catch (e) {
          console.error('stream:', e.message);
          res.end();
        }
      };
      pump();
      res.on('close', () => reader.cancel().catch(() => {})); // stop paying when the reader leaves
    } else {
      res.status(response.status).type('application/json').send(await response.text());
    }
  } catch (err) {
    console.error('chat:', err.message);
    res.status(502).json({ error: 'Chat request failed', details: err.message });
  }
});

// ── image ────────────────────────────────────────────────────────────────────

app.post('/api/image/generate', (req, res) => proxyJson(req, res, '/image/generate'));
app.post('/api/image', (req, res) => proxyJson(req, res, '/image/generate')); // legacy alias
app.post('/api/image/edit', (req, res) => proxyBinary(req, res, '/image/edit'));
app.post('/api/image/multi-edit', (req, res) => proxyBinary(req, res, '/image/multi-edit'));
app.post('/api/image/upscale', (req, res) => proxyBinary(req, res, '/image/upscale'));
app.post('/api/image/background-remove', (req, res) => proxyBinary(req, res, '/image/background-remove'));

// ── video (async queue/poll) ────────────────────────────────────────────────────

app.post('/api/video/quote', (req, res) => proxyJson(req, res, '/video/quote'));
app.post('/api/video/queue', (req, res) => proxyJson(req, res, '/video/queue'));
app.post('/api/video/retrieve', (req, res) => proxyBinary(req, res, '/video/retrieve'));
app.post('/api/video/complete', (req, res) => proxyJson(req, res, '/video/complete'));

// ── audio: music (async queue/poll), speech (TTS), transcription (STT) ───────────

app.post('/api/audio/quote', (req, res) => proxyJson(req, res, '/audio/quote'));
app.post('/api/audio/queue', (req, res) => proxyJson(req, res, '/audio/queue'));
app.post('/api/audio/retrieve', (req, res) => proxyBinary(req, res, '/audio/retrieve'));
app.post('/api/audio/complete', (req, res) => proxyJson(req, res, '/audio/complete'));
app.post('/api/audio/speech', (req, res) => proxyBinary(req, res, '/audio/speech'));

// Transcription expects multipart/form-data upstream. Client sends JSON with a
// base64 data URL; we rebuild a multipart body here (Node 18+ FormData/Blob).
app.post('/api/audio/transcriptions', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  try {
    const { audio, filename = 'audio.mp3', model, response_format, timestamps, language } = req.body || {};
    if (!audio) return res.status(400).json({ error: 'Missing audio data.' });
    const { blob } = dataUrlToBlob(audio);
    const form = new FormData();
    form.append('file', blob, filename);
    if (model) form.append('model', model);
    if (response_format) form.append('response_format', response_format);
    if (timestamps != null) form.append('timestamps', String(timestamps));
    if (language) form.append('language', language);
    const r = await fetch(`${VENICE_API_BASE}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
    res.status(r.status).type(r.headers.get('content-type') || 'application/json').send(await r.text());
  } catch (err) {
    console.error('transcriptions:', err.message);
    res.status(502).json({ error: 'Transcription failed', details: err.message });
  }
});

// ── augment: document text extraction ───────────────────────────────────────────

app.post('/api/augment/text-parser', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  try {
    const { file, filename = 'document', response_format = 'json' } = req.body || {};
    if (!file) return res.status(400).json({ error: 'Missing file data.' });
    const { blob } = dataUrlToBlob(file);
    const form = new FormData();
    form.append('file', blob, filename);
    form.append('response_format', response_format);
    const r = await fetch(`${VENICE_API_BASE}/augment/text-parser`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
    res.status(r.status).type(r.headers.get('content-type') || 'application/json').send(await r.text());
  } catch (err) {
    console.error('text-parser:', err.message);
    res.status(502).json({ error: 'Document parsing failed', details: err.message });
  }
});

// ── embeddings & billing ──────────────────────────────────────────────────────

app.post('/api/embeddings', (req, res) => proxyJson(req, res, '/embeddings'));
app.get('/api/billing/balance', (req, res) => proxyJson(req, res, '/billing/balance', 'GET'));

// ── media fetch (presigned download URLs for VPS-backed video models) ─────────────

const MEDIA_HOST_ALLOW = ['venice.ai', 'amazonaws.com', 'cloudfront.net', 'byteplus.com',
  'bytepluses.com', 'googleapis.com', 'blob.core.windows.net', 'tos-s3-cn', 'oss-'];
const MEDIA_MAX_BYTES = 80 * 1024 * 1024;

app.post('/api/fetch-media', async (req, res) => {
  try {
    const url = (req.body || {}).url;
    if (typeof url !== 'string' || !url.startsWith('https://')) {
      return res.status(400).json({ error: 'A https URL is required.' });
    }
    let host = '';
    try { host = new URL(url).hostname; } catch { return res.status(400).json({ error: 'Invalid URL.' }); }
    if (!MEDIA_HOST_ALLOW.some(h => host.includes(h))) {
      return res.status(400).json({ error: `Refusing to fetch from host: ${host}` });
    }
    const r = await fetch(url);
    if (!r.ok) return res.status(r.status).json({ error: `Fetch failed: ${r.status}` });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MEDIA_MAX_BYTES) return res.status(413).json({ error: 'Media too large.' });
    const ct = r.headers.get('content-type') || 'video/mp4';
    res.json({ data: `data:${ct};base64,${buf.toString('base64')}`, contentType: ct, bytes: buf.length });
  } catch (err) {
    console.error('fetch-media:', err.message);
    res.status(502).json({ error: 'Media fetch failed', details: err.message });
  }
});

// ── agent runs, files, share links ─────────────────────────────────────────────

const { checkpoint } = require('./lib/routes')(app, { requireKey, sharedKey: SERVER_API_KEY, webRoot: WEB_ROOT, page: (f) => assets.page(f) });

// ── static files + SPA fallback ────────────────────────────────────────────────

// Scripts, styles and fonts live under a path that changes with their content,
// so a phone downloads them once and opens straight from its cache.
const assets = {
  hash: (() => {
    const h = crypto.createHash('sha256');
    for (const d of ['js', 'css', 'fonts']) { const p = path.join(WEB_ROOT, d); if (fs.existsSync(p)) for (const f of fs.readdirSync(p).sort()) h.update(f).update(fs.readFileSync(path.join(p, f))); }
    return h.digest('hex').slice(0, 10);
  })(),
  page: (file) => fs.readFileSync(path.join(WEB_ROOT, file), 'utf8').replaceAll('{{v}}', `/a/${assets.hash}`),
};
app.use('/a/:v', express.static(WEB_ROOT, { index: false, maxAge: '1y', immutable: true }));
app.get(['/', '/index.html'], (req, res, next) => {
  if (!fs.existsSync(path.join(WEB_ROOT, 'index.html'))) return next();
  res.set('Cache-Control', 'no-cache').type('html').send(assets.page('index.html'));
});

app.use(express.static(WEB_ROOT, {
  extensions: ['html'],
  index: 'index.html',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  },
}));

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  const indexPath = path.join(WEB_ROOT, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('html').send(assets.page('index.html'));
  } else {
    res.status(500).send('index.html not found — web root is missing.');
  }
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`=== vGPT ready on http://0.0.0.0:${PORT} ===`);
});
server.on('error', (err) => { console.error('Server error:', err); process.exit(1); });
// Runs in progress are written down so the next process can pick them up.
process.on('SIGTERM', () => { checkpoint(); process.exit(0); });

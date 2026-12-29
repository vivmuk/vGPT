// HTTP surface for the agent, file blobs, share links and characters.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { Run, RUN_TTL, keyIdOf } = require('./agent');
const { Store, ID, MAX_FILE } = require('./store');
const { DEFS } = require('./tools');
const { Venice } = require('./venice');

const TOOL_NAMES = new Set(DEFS.map(d => d.function.name));
const KINDS = new Set(['image', 'video', 'audio', 'doc', 'artifact']);
const HANDLE = /^(img|vid|aud|doc|art)_\d{1,4}$/;

// Runs on the server's own key are someone else's money, so they are capped.
const SHARED = {
  maxSteps: Number(process.env.SHARED_MAX_STEPS) || 20,
  budget: Number(process.env.SHARED_MAX_USD) || 0.5,
  perDay: Number(process.env.SHARED_RUNS_PER_DAY) || 5,
};
const OWN = { maxSteps: 100, budget: 100, cap: 500 }; // cap: the most calls one request can be extended to

function counter(limit, windowMs) {
  const hits = new Map();
  return (id) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.at > windowMs) hits.delete(k);
    const h = hits.get(id);
    if (!h || now - h.at > windowMs) { hits.set(id, { at: now, n: 1 }); return true; }
    return ++h.n <= limit;
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function cleanFile(f) {
  if (!f || !HANDLE.test(f.handle) || !KINDS.has(f.kind) || !ID.test(f.id)) return null;
  const s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
  const refs = {};
  for (const [k, v] of Object.entries(f.refs || {})) if (HANDLE.test(k) && ID.test(v)) refs[k] = v;
  return { handle: f.handle, kind: f.kind, id: f.id, mime: s(f.mime, 100) || 'application/octet-stream', name: s(f.name, 160) || f.handle, title: s(f.title, 160), type: ['html', 'markdown', 'svg', 'code', 'csv'].includes(f.type) ? f.type : undefined, language: s(f.language, 30), prompt: s(f.prompt, 2000), modelName: s(f.modelName, 100), version: Number(f.version) || undefined, size: Number(f.size) || undefined, refs, adult: f.adult === true || undefined };
}

module.exports = function mount(app, { requireKey, sharedKey, webRoot, page }) {
  const dir = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '..', '.data');
  const store = new Store(dir);
  require('./venice').initCatalog(dir, sharedKey);
  const runs = new Map();
  const sharedRuns = counter(SHARED.perDay, 24 * 3600_000), sharedChats = counter(SHARED.perDay, 24 * 3600_000);
  const shareLimit = counter(60, 3600_000);
  const uploadLimit = counter(600, 3600_000);
  if (!store.persistent) console.log('Share links are stored in', dir, '- set DATA_DIR or attach a volume to keep them across deploys');

  setInterval(() => { for (const [id, r] of runs) if (r.endedAt && Date.now() - r.endedAt > RUN_TTL) runs.delete(id); }, 60_000).unref();

  // Pick up shared-key runs a restart cut short. Runs on someone's own key wait
  // for their browser to reconnect, because keys are never written to disk.
  if (sharedKey) store.unfinishedRuns().then((l) => { for (const s of l) if (s.keyId === keyIdOf(sharedKey) && s.resumes < 3 && !runs.has(s.id)) { const r = Run.restore(s, { store }); runs.set(r.id, r); r.resume(sharedKey); } }).catch(e => console.error('resume:', e.message));
  const checkpoint = () => { for (const r of runs.values()) if (r.status === 'running') try { r.flush(); store.saveRunSync(r.id, r.snapshot()); } catch (e) { console.error('checkpoint:', e.message); } };

  const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
    console.error(req.method, req.path, e.message);
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong on the server' });
  });
  const missing = async (ids) => {
    const out = [];
    for (const id of new Set(ids)) if (!await store.stat(id)) out.push(id);
    return out;
  };

  app.get('/api/agent/config', (req, res) => res.json({ shared: SHARED, persistentShares: store.persistent }));

  const E = require('./evolution');
  const { getCatalog } = require('./venice');
  const { probe, schedule } = require('./probes');
  schedule(process.env.VENICE_BENCHMARK_KEY, sharedKey, getCatalog);
  const routing = wrap(async (req,res) => {
    res.set('Cache-Control','private, no-store');
    const key = requireKey(req,res);
    if (!key) return;
    const action = req.method === 'GET' ? 'view' : req.body?.action;
    if (key === sharedKey && !['view','sync'].includes(action)) return res.status(403).json({error:'Add a personal key to customize routing.'});
    const models = await getCatalog(key, {wait:true, force:action === 'refresh'});
    const p = E.profile(models);
    if (action === 'settings') {
      try { await E.configure(p, req.body.settings); }
      catch { return res.status(503).json({error:'Could not save settings. Check server storage.'}); }
    } else if (action === 'rate') {
      if (!E.rate(p,req.body.id,req.body.rating)) return res.status(400).json({error:'Check the model and enable learning.'});
    } else if (action === 'sync') {
      // The browser supplies its personal key on each idle heartbeat. No stored credential.
      if (key !== sharedKey && !p.scheduled && !p.active) setImmediate(() => probe(p,key).catch(() => {}));
      return res.json({ at:p.at, data:req.body.at === p.at ? undefined : models });
    } else if (!['refresh','view'].includes(action)) return res.status(400).json({error:'Unknown routing action'});
    res.json({ ...E.view(p), data: action === 'refresh' || (action === 'view' && String(req.query.at) !== String(p.at)) ? models : undefined });
  });
  app.get('/api/routing', routing);
  app.post('/api/routing', routing);

  // ── runs ──
  app.post('/api/agent/runs', wrap(async (req, res) => {
    const key = requireKey(req, res); if (!key) return;
    const b = req.body || {};
    const files = (Array.isArray(b.files) ? b.files : []).slice(0, 400).map(cleanFile).filter(Boolean);
    const input = { chatId: typeof b.chatId === 'string' ? b.chatId.replace(/[^\w-]/g, '').slice(0, 40) : '', settings: b.settings || {}, files };
    if (b.id != null && !ID.test(b.id)) return res.status(400).json({ error: 'Bad run id' });
    const same = b.id && await find(b.id); // the reply to an earlier attempt was lost
    if (same) return same.keyId === keyIdOf(key) ? res.json({ id: same.id, maxSteps: same.maxSteps, budget: same.budget }) : res.status(409).json({ error: 'This run already exists' });
    if (b.chat) {
      if (typeof b.chat.model !== 'string' || !Array.isArray(b.chat.messages) || !b.chat.messages.length) return res.status(400).json({ error: 'Choose a model and write a message' });
      input.chat = b.chat;
    } else if (b.direct) {
      if (!TOOL_NAMES.has(b.direct.tool)) return res.status(400).json({ error: 'Unknown tool' });
      input.direct = { tool: b.direct.tool, args: b.direct.args || {} };
    } else {
      input.messages = (Array.isArray(b.messages) ? b.messages : [])
        .filter(m => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')
        .map(m => ({ role: m.role, content: m.content.slice(0, 400_000), files: (m.files || []).filter(h => HANDLE.test(h)) }));
      const last = input.messages[input.messages.length - 1];
      if (!last || last.role !== 'user' || (!last.content.trim() && !last.files.length)) return res.status(400).json({ error: 'There is no message to answer' });
      if (!last.content.trim()) last.content = 'Take a look at the attached files.';
    }
    // The browser keeps the durable copy of each file and re-sends what we've swept.
    const gone = await missing(files.map(f => f.id));
    if (gone.length) return res.status(409).json({ error: 'Files need uploading again', missing: gone });

    const shared = key === sharedKey;
    const run = new Run({ id: b.id, key, store, input, limits: shared ? SHARED : OWN });
    if (busy(run.keyId, shared)) return res.status(429).json({ error: 'Too many runs are in progress. Wait for one to finish.' });
    if (shared && !(b.chat ? sharedChats : sharedRuns)(req.ip)) return res.status(429).json({ error: 'You have used today’s free runs. Add your own Venice key to continue.', code: 'FREE_LIMIT' });
    runs.set(run.id, run);
    run.execute();
    res.json({ id: run.id, maxSteps: run.maxSteps, budget: run.budget });
  }));

  const busy = (keyId, shared) => [...runs.values()].filter(r => r.status === 'running' && r.keyId === keyId).length >= (shared ? 20 : 8);
  const find = async (id) => {
    if (runs.has(id)) return runs.get(id);
    const snap = await store.loadRun(id);
    if (!snap) return null;
    if (!runs.has(id)) runs.set(id, Run.restore(snap, { store })); // another request may have loaded it meanwhile
    return runs.get(id);
  };
  const getRun = async (req, res) => { const r = await find(req.params.id); if (!r) res.status(404).json({ error: 'This run is no longer on the server', code: 'RUN_GONE' }); return r; };

  app.delete('/api/agent/runs/:id', wrap(async (req, res) => {
    const r = await getRun(req, res); if (!r) return;
    r.gone = true; r.stop(); runs.delete(r.id); await store.deleteRun(r.id); res.json({ ok: true });
  }));
  app.get('/api/agent/runs/:id/events', wrap(async (req, res) => {
    const run = await getRun(req, res); if (!run) return;
    if (run.status === 'paused') {
      const key = requireKey(req, res); if (!key) return;
      if (run.keyId !== keyIdOf(key)) return res.status(401).json({ error: 'The server restarted during this run. Add the Venice key it was using to continue.', code: 'key' });
      if (run.status === 'paused') run.resume(key);
    }
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (ev) => { if (ev === null) return res.end(); res.write(`data: ${JSON.stringify(ev)}\n\n`); };
    const from = Math.max(0, parseInt(req.query.from, 10) || 0);
    for (const e of run.events) if (e.n >= from) send(e);
    if (run.status !== 'running') return res.end();
    run.subs.add(send);
    const beat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    res.on('close', () => { clearInterval(beat); run.subs.delete(send); });
  }));
  app.post('/api/agent/runs/:id/stop', wrap(async (req, res) => { const r = await getRun(req, res); if (!r) return; r.stop(); res.json({ ok: true }); }));
  app.post('/api/agent/runs/:id/approve', wrap(async (req, res) => {
    const r = await getRun(req, res); if (!r) return;
    const done = r.approvals.get(req.body?.approval);
    if (!done) return res.status(409).json({ error: 'This request was already answered' });
    done(req.body.ok === true); res.json({ ok: true });
  }));
  app.post('/api/agent/runs/:id/steer', wrap(async (req, res) => {
    const r = await getRun(req, res); if (!r) return;
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 20_000) : '';
    if (!text) return res.status(400).json({ error: 'Empty message' });
    if (r.status !== 'running' || r.input.direct || r.input.chat) return res.status(409).json({ error: 'This run has already finished' });
    r.inbox.push(text); r.save(); res.json({ ok: true });
  }));

  // More tool calls, for a run that is close to its limit or has just stopped at it.
  app.post('/api/agent/runs/:id/extend', wrap(async (req, res) => {
    const key = requireKey(req, res); if (!key) return;
    const r = await getRun(req, res); if (!r) return;
    if (r.keyId !== keyIdOf(key)) return res.status(401).json({ error: 'Use the Venice key this run started with to continue it.', code: 'key' });
    if (r.status !== 'running' && busy(r.keyId, key === sharedKey)) return res.status(429).json({ error: 'Too many runs are in progress. Wait for one to finish.' });
    const reopened = r.status !== 'running';
    if (!r.extend(key)) return res.status(409).json({ error: 'This run can’t be continued. Send a new message instead.' });
    res.json({ ok: true, maxSteps: r.maxSteps, reopened });
  }));

  // ── files ──
  app.put('/api/files/:id', express.raw({ type: () => true, limit: MAX_FILE }), wrap(async (req, res) => {
    if (!requireKey(req, res)) return;
    if (!ID.test(req.params.id)) return res.status(400).json({ error: 'Bad file id' });
    if (!uploadLimit(req.ip)) return res.status(429).json({ error: 'Too many uploads. Try again later.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'The file is empty' });
    let refs; try { refs = cleanFile({ handle: 'art_1', kind: 'artifact', id: req.params.id, refs: JSON.parse(req.query.refs || '{}') }).refs; } catch {}
    const mime = /^[\w.+-]+\/[\w.+-]+$/.test(req.query.mime || '') ? req.query.mime : 'application/octet-stream';
    res.json(await store.put(req.body, { id: req.params.id, mime, name: String(req.query.name || ''), refs }));
  }));

  // Everything here is untrusted (model output or uploads) on the app's own
  // origin, where the user's key is stored. The sandbox directive gives it an
  // opaque origin, so its scripts run but can't touch the app.
  app.get('/f/:id', wrap(async (req, res) => {
    const m = await store.stat(req.params.id);
    if (!m) return res.status(404).type('text/plain').send('This file is no longer available.');
    res.set({
      'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock',
      'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'private, max-age=86400, immutable', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer',
    });
    const type = /^(text\/|image\/svg)/.test(m.mime) ? `${m.mime}; charset=utf-8` : m.mime;
    if (/^text\/html|^image\/svg/.test(m.mime) && !('raw' in req.query)) {
      const html = (await fs.promises.readFile(store.filePath(m.id), 'utf8')).replace(/vgpt:\/\/([a-z]+_\d+)/g, (all, h) => (m.refs?.[h] ? `/f/${m.refs[h]}` : all));
      return res.set('Content-Type', type).send(html);
    }
    res.set('Content-Type', type);
    res.sendFile(store.filePath(m.id), { dotfiles: 'allow', cacheControl: false, headers: { 'Content-Type': type } });
  }));

  // ── shares ──
  app.post('/api/shares', wrap(async (req, res) => {
    if (!requireKey(req, res)) return;
    if (!shareLimit(req.ip)) return res.status(429).json({ error: 'Too many share links. Try again later.' });
    const b = req.body || {};
    const files = (Array.isArray(b.files) ? b.files : []).slice(0, 400).map(cleanFile).filter(Boolean);
    const ids = [...new Set(files.flatMap(f => [f.id, ...Object.values(f.refs)]))];
    const gone = await missing(ids);
    if (gone.length) return res.status(409).json({ error: 'Files need uploading again', missing: gone });
    const data = { kind: b.kind === 'chat' ? 'chat' : 'file', title: String(b.title || 'Untitled').slice(0, 160), records: files, files: ids };
    if (data.kind === 'chat') {
      data.turns = (Array.isArray(b.turns) ? b.turns : []).slice(0, 500).map(t => ({ role: t.role === 'user' ? 'user' : 'assistant', parts: (t.parts || []).slice(0, 400).map(p => (typeof p.text === 'string' ? { text: p.text.slice(0, 200_000) } : HANDLE.test(p.file) && ID.test(p.id) ? { file: p.file, id: p.id } : null)).filter(Boolean) }));
      if (!data.turns.length) return res.status(400).json({ error: 'There is nothing to share yet' });
    } else if (!files.length) return res.status(400).json({ error: 'There is nothing to share' });
    const { id, token } = await store.createShare(data);
    res.json({ id, token, path: `/s/${id}`, persistent: store.persistent });
  }));
  app.get('/api/shares/:id', wrap(async (req, res) => {
    const s = await store.getShare(req.params.id);
    if (!s) return res.status(404).json({ error: 'This link has been removed or has expired' });
    const { tokenHash, files, ...pub } = s;
    res.set('Cache-Control', 'no-store').json(pub);
  }));
  app.delete('/api/shares/:id', wrap(async (req, res) => {
    if (!await store.deleteShare(req.params.id, req.get('x-share-token'))) return res.status(404).json({ error: 'Link not found' });
    res.json({ ok: true });
  }));
  app.get('/s/:id', wrap(async (req, res) => {
    const s = await store.getShare(req.params.id);
    const html = page ? page('share.html') : await fs.promises.readFile(path.join(webRoot, 'share.html'), 'utf8');
    const img = s?.records?.find(f => f.kind === 'image');
    const base = `${req.protocol}://${req.get('host')}`;
    const meta = s ? `<title>${esc(s.title)} · vGPT</title><meta property="og:title" content="${esc(s.title)}"><meta property="og:site_name" content="vGPT">${img ? `<meta property="og:image" content="${esc(base)}/f/${img.id}"><meta name="twitter:card" content="summary_large_image">` : ''}` : '<title>Link not found · vGPT</title>';
    res.status(s ? 200 : 404).set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).type('html').send(html.replace('<!--meta-->', () => meta));
  }));

  // ── characters (direct chat) ──
  app.get('/api/characters', wrap(async (req, res) => {
    const key = requireKey(req, res); if (!key) return;
    const q = new URLSearchParams({ limit: '30' });
    if (req.query.search) q.set('search', String(req.query.search).slice(0, 200));
    res.json(await new Venice(key).json(`/characters?${q}`, undefined, { method: 'GET', timeoutMs: 20_000 }));
  }));

  return { store, runs, checkpoint };
};

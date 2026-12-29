// Aggregate counters only. No user text, generated content, or API keys in this store.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const profiles = new WeakMap();
const hash = s => createHash('sha256').update(s).digest('hex');
const month = () => new Date().toISOString().slice(0, 7);
const WEEK = 7 * 86400_000;
const defaults = { goal: 'speed', release: 'proven', beta: false, learn: true, discover: true, benchmark: false, budget: 10 };
const weights = {
  balanced: [30, 25, 15, 15, 10, 5],
  speed:    [20, 25, 20,  5, 25, 5],
  quality:  [42, 28, 15,  5,  5, 5],
  cost:     [18, 22, 15, 35,  5, 5],
};
function options(v = {}) {
  const o = { ...defaults };
  if (Object.hasOwn(weights, v.goal)) o.goal = v.goal;
  if (['proven','newest'].includes(v.release)) o.release = v.release;
  for (const k of ['learn','discover','beta','benchmark']) if (typeof v[k] === 'boolean') o[k] = v[k];
  if (Number.isFinite(v.budget)) o.budget = Math.max(0, Math.min(defaults.budget, Math.floor((v.budget + Number.EPSILON * Math.max(1, v.budget)) * 100) / 100));
  if (!o.budget) o.benchmark = false;
  return o;
}
const profile = models => profiles.get(models);
const signature = m => hash(JSON.stringify([m.created, m.type, m.model_spec])).slice(0, 16);
const fresh = () => ({ seen: {}, stats: {}, probes: {}, events: [], leaders: {}, settings: { ...defaults } });
function event(p, action, id, detail) {
  p.data.events.unshift({ at: Date.now(), action, id, detail });
  p.data.events.length = Math.min(100, p.data.events.length);
}
async function openProfile(id, dir, shared = false) {
  const file = dir && !shared ? path.join(dir, 'routing', id + '.json') : null;
  const p = { file, shared, data: fresh(), version: 0, writes: Promise.resolve(), cache: new Map() };
  if (file) {
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'));
      p.data = { ...fresh(), ...raw, settings: options(raw.settings) };
    } catch (e) { if (e.code !== 'ENOENT') p.readError = true; }
  }
  return p;
}
function save(p) {
  if (!p.file || p.readError) return Promise.reject(new Error('Storage unavailable'));
  clearTimeout(p.timer); p.timer = null;
  p.writes = p.writes.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(p.file), { recursive: true });
    await fs.writeFile(p.file + '.tmp', JSON.stringify(p.data), { mode: 0o600 });
    await fs.rename(p.file + '.tmp', p.file);
    p.writeError = false;
  });
  return p.writes;
}
function dirty(p) {
  if (!p.file || p.readError || p.timer) return;
  p.timer = setTimeout(() => save(p).catch(() => { p.writeError = true; }), 800);
  p.timer.unref();
}
function install(p, models) {
  const d = p.data, old = d.seen, first = !Object.keys(old).length;
  const next = Object.create(null), types = new Map();
  for (const m of models) {
    const key = m.id, sig = signature(m);
    const bucket = types.get(m.type) || [];
    bucket.push(m); types.set(m.type, bucket);
    const prior = Object.hasOwn(old, key) ? old[key] : null;
    // Baseline older releases without paying to test the whole catalog on first use.
    const created = m.created > 1e12 ? m.created : m.created * 1000;
    const candidate = prior ? prior.candidate || prior.sig !== sig : !first || created >= Date.now() - WEEK;
    next[key] = { candidate: !!candidate, sig, type: m.type, since: prior?.since || Date.now(), enabled: d.settings.discover || first || !!prior?.enabled };
    if (!first && !prior) event(p, 'Discovered', key, m.type);
    if (prior && prior.sig !== sig) {
      event(p, 'Updated', key, 'Catalog metadata changed');
      delete d.probes[key];
    }
  }
  if (first) event(p, 'Indexed', '', models.length + ' models');
  for (const id of Object.keys(old)) if (!next[id]) {
    event(p, 'Removed', id, 'No longer in this catalog');
    delete d.probes[id]; delete d.stats[id];
  }
  d.seen = next;
  p.models = models; p.at = Date.now(); p.types = types;
  p.cache.clear(); p.version++; profiles.set(models, p); dirty(p);
}
async function configure(p, body) {
  if (p.shared || !p.file || p.readError) throw new Error('A personal key and writable model store are required.');
  const next = options({ ...p.data.settings, ...body });
  const before = p.data.settings;
  if (p.scheduled && typeof body?.benchmark === 'boolean') {
    p.data.serverChecks = next.benchmark;
    next.benchmark = false; // Removing the server key must also stop automatic spending.
  }
  p.data.settings = next;
  if (next.discover) for (const row of Object.values(p.data.seen)) row.enabled = true;
  p.cache.clear(); p.version++;
  if (before.goal !== next.goal) event(p, 'Preference', '', next.goal);
  await save(p);
}
function stat(p, id) {
  const s = p.data.stats;
  if (!Object.hasOwn(s, id)) Object.defineProperty(s, id, { enumerable: true, configurable: true, value: { ok: 0, fail: 0, latency: 0, cost: 0, rating: 0 } });
  return s[id];
}
function observe(models, m, ok, ms, usd = 0, { policy, video } = {}) {
  const p = profile(models);
  if (!p || p.shared || !p.data.settings.learn || !m || !Object.hasOwn(p.data.seen, m.id)) return;
  const s = stat(p, m.id);
  s.cost += Number.isFinite(usd) ? Math.max(0, usd) : 0;
  if (video?.quote > 0 && usd > 0) {
    const { resolution, duration, audio, quote } = video;
    s.lastVideo = { resolution, duration, audio, quote };
  }
  if (policy) s.restricted = (s.restricted || 0) + 1;
  else if (ok) {
    s.latency = Math.round(s.ok ? 0.75 * s.latency + 0.25 * ms : ms);
    s.ok++;
  } else s.fail++;
  // Coalesce invalidation for long runs. Coarse counters are adequate for selection.
  if (!p.invalidate) p.invalidate = setTimeout(() => { p.cache.clear(); p.invalidate = null; }, 1500).unref();
  dirty(p);
}
function rate(p, id, rating) {
  if (p.shared || !p.data.settings.learn || !Object.hasOwn(p.data.seen, id) || ![-1,0,1].includes(rating)) return false;
  stat(p, id).rating = rating; p.cache.clear(); dirty(p); return true;
}
function price(m) {
  const a = m.model_spec?.pricing || {};
  if (m.type === 'text' && a.input?.usd != null && a.output?.usd != null) return (a.input.usd * 3 + a.output.usd) / 4;
  return a.generation?.usd ?? a.inpaint?.usd ?? a.per_second?.usd ?? a.per_audio_second?.usd ?? a.input?.usd ?? null;
}
function ranked(models, key, candidates, preference, trait) {
  const p = profile(models), o = p.data.settings;
  const rows = candidates.map(m => {
    const s = m.model_spec || {}, a = o.learn ? p.data.stats[m.id] : null;
    const probe = p.data.probes[m.id], n = a ? a.ok + a.fail : 0;
    const position = preference.findIndex(re => re.test(m.id));
    const fit = position >= 0 ? 1 - Math.min(.48, position * .08) : (s.traits || []).includes(trait) ? .74 : .56;
    const quality = probe?.result === 'passed' ? .83 : probe?.result === 'failed' ? .15 : (s.traits || []).includes('highest_quality') ? .83 : .65;
    const reliability = n < 3 && !a?.fail ? .8 : ((a?.ok || 0) + 4) / (n + 5);
    const latency = a?.ok >= 3 ? a.latency : null;
    return { m, a, n, fit, quality, reliability, latency, price: price(m), position };
  });
  const costs = rows.map(r => r.price).filter(Number.isFinite);
  const min = Math.min(...costs), max = Math.max(...costs);
  const newest = Math.max(...rows.map(r => r.m.created || 0));
  const target = rows[0]?.m.type === 'text' ? 1200 : 12000;
  const measured = rows.filter(r => r.latency != null).length;
  for (const r of rows) {
    const economy = Number.isFinite(r.price) && max > min ? 1 - Math.log1p((r.price-min)*1000) / Math.log1p((max-min)*1000) : .5;
    const speed = r.latency == null ? .5 : Math.min(measured < 2 ? .5 : 1, target / (target + r.latency));
    const factors = [r.quality, r.fit, r.reliability, economy, speed, ((r.a?.rating || 0)+1)/2];
    r.score = weights[o.goal].reduce((sum,w,i) => sum+w*factors[i],0);
    if (o.release === 'newest' && newest && r.m.created) r.score += 15 * Math.exp((r.m.created - newest) / (60 * 86400));
    if (o.release === 'proven' && r.n >= 5 && r.reliability >= .8) r.score += 3;
    if (r.m.model_spec?.beta) r.score -= 2;
  }
  rows.sort((a,b) => Number(!!a.m.model_spec?.deprecation)-Number(!!b.m.model_spec?.deprecation) || b.score-a.score || (b.m.created || 0)-(a.m.created || 0) || (b.m.id > a.m.id ? 1 : b.m.id === a.m.id ? 0 : -1));
  if (p.cache.size >= 128) p.cache.clear();
  p.cache.set(key, rows);
  return rows;
}
function choose(models, key, candidates, preference, trait, accept) {
  const p = profile(models);
  const rows = p.cache.get(key) || ranked(models, key, candidates(p.types, p.data.settings, p.data.seen), preference, trait);
  return (accept ? rows.find(r => accept(r.m)) : rows[0])?.m || null;
}
function explain(models, m, job, manual = false, track = true) {
  const p = profile(models);
  if (!p || !m) return '';
  if (manual) return 'Selected explicitly';
  const d = p.data, s = d.settings.learn && d.stats[m.id];
  const why = [d.settings.goal + ' priority', d.settings.release + ' releases', m.model_spec?.privacy];
  if (s?.ok >= 3) why.push(s.latency + ' ms recent latency');
  if (s?.fail || s?.ok) why.push(s.ok + '/' + (s.ok+s.fail) + ' successful');
  if (d.probes[m.id]?.result) why.push('probe ' + d.probes[m.id].result);
  if (s?.rating) why.push(s.rating > 0 ? 'preferred' : 'rated down');
  const detail = why.filter(Boolean).join(' · ');
  if (track && !p.shared && d.settings.learn && d.leaders[job] !== m.id) {
    const last = d.leaders[job];
    if (last) event(p,'Replaced',last,job + ' → ' + m.id);
    event(p,'Selected',m.id,job + ' · ' + detail);
    d.leaders[job] = m.id; dirty(p);
  }
  return detail;
}
function ledger(p) {
  if (p.data.ledger?.month !== month()) p.data.ledger = { month: month(), spent: 0 };
  return p.data.ledger;
}
function enabled(p) {
  return !!p.data.settings.budget && (p.scheduled ? p.data.serverChecks !== false : p.data.settings.benchmark);
}
function view(p) {
  return { settings: { ...p.data.settings, benchmark: enabled(p) }, shared: p.shared, storageError: !!(p.readError || p.writeError),
    at: p.at, count: p.models.length, events: p.data.events, stats: p.data.stats, probes: p.data.probes,
    paused: Object.keys(p.data.seen).filter(id=> !p.data.seen[id].enabled),
    scheduled: !!p.scheduled, nextCheck: p.data.lastCheck ? p.data.lastCheck + WEEK : null,
    ledger: ledger(p), weights: weights[p.data.settings.goal], running: !!p.probing };
}
module.exports = { WEEK, enabled, openProfile, profile, install, configure, observe, rate, choose, explain, price, view, options, save, event, ledger };

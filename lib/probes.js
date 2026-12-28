// One weekly batch per personal key. Keep the work off the chat request path.
const E = require('./evolution');
const { usable, caps, spec } = require('./router');
const { Venice } = require('./venice');
const tasks = [
  ['Return only the integer sum of 71 and 28.', s => s.trim() === '99'],
  ['Return JSON only, with one key named city and the value Paris.', s => {
    try { const j = JSON.parse(s); return j.city === 'Paris' && Object.keys(j).length === 1; } catch { return false; }
  }],
  ['Sort these letters alphabetically and return only the result in uppercase without spaces: C A D B', s => s.trim() === 'ABCD'],
];
function reserve(m) {
  const a = spec(m).pricing, input = a?.input?.usd, output = a?.output?.usd;
  if (![input,output].every(v => Number.isFinite(v) && v >= 0)) return Infinity;
  // Includes headroom for input framing. Rates are per million tokens.
  return Math.max(.0001, (input*1024 + output*96)/1e6);
}
async function probe(p, key, client = new Venice(key)) {
  const d = p.data, pref = d.settings, now = Date.now();
  if (!E.enabled(p) || p.shared || !p.file || p.readError || p.writeError ||
      p.probing || p.active || (d.lastCheck && now < d.lastCheck + E.WEEK)) return false;
  p.probing = true;
  try {
    // Claim the whole batch durably before issuing any paid request.
    d.lastCheck = now;
    await E.save(p);
    const snapshot = d.seen;
    const models = (p.types.get('text') || []).filter(m => {
      const row = d.seen[m.id];
      return row.candidate && row.enabled && usable(m,pref.beta) && !spec(m).deprecation &&
        caps(m).supportsFunctionCalling && spec(m).privacy === 'private' &&
        Number.isFinite(reserve(m)) && (d.probes[m.id]?.count || 0) < tasks.length;
    }).sort((a,b) => (b.created || 0)-(a.created || 0));
    let sent = 0, reason = '';
    batch: for (const m of models) {
      const id = m.id, sig = snapshot[id].sig, amount = reserve(m);
      const current = () => !p.active && pref === d.settings && d.seen[id]?.sig === sig;
      while ((d.probes[id]?.count || 0) < tasks.length) {
        if (!current()) { reason = 'Activity or settings changed'; break batch; }
        if (amount + E.ledger(p).spent > pref.budget) { reason = 'Monthly limit'; continue batch; }
        let available;
        try {
          const limits = await client.json('/api_keys/rate_limits', undefined, {method:'GET',timeoutMs:8000,retries:0});
          available = limits.data?.balances?.DIEM;
        } catch { /* No verified balance means no inference. */ }
        if (!Number.isFinite(available) || available < amount) {
          reason = 'DIEM balance unavailable or insufficient'; break batch;
        }
        const funds = E.ledger(p);
        if (!current() || funds.spent + amount > pref.budget) { reason = 'Conditions changed'; break batch; }
        const previous = d.probes[id] || {count:0, passed:0};
        const [prompt, check] = tasks[previous.count];
        funds.spent += amount;
        await E.save(p);
        if (!current() || funds !== E.ledger(p)) {
          funds.spent -= amount; reason = 'Conditions changed'; break batch;
        }
        sent++;
        const started = Date.now();
        let passed = false;
        try {
          const result = await client.json('/chat/completions', {
            model:id, messages:[{role:'user',content:prompt}], stream:false, max_completion_tokens:96,
            venice_parameters:{include_venice_system_prompt:false},
          }, {timeoutMs:12000,retries:0});
          const cost = result.cost;
          // Reserve on missing usage or ambiguous settlement. Stop on non-DIEM billing.
          if (Number.isFinite(cost?.diem) && cost.diem > 0 && !cost.usd) {
            funds.spent += cost.diem - amount;
          } else {
            if (Number.isFinite(cost?.usd) && cost.usd > 0) funds.spent += Math.max(0, cost.usd + (Number(cost.diem)||0) - amount);
            reason = 'DIEM settlement unconfirmed';
          }
          passed = check(String(result.choices?.[0]?.message?.content || ''));
        } catch { reason = 'Provider unavailable'; break batch; }
        if (d.seen[id]?.sig !== sig) { reason = 'Catalog changed'; break batch; }
        const count = previous.count+1, successes = previous.passed + Number(passed);
        const result = count < tasks.length ? 'testing' : successes >= 2 ? 'passed' : 'failed';
        d.probes[id] = { count, passed:successes, result, ms:Date.now()-started, at:Date.now() };
        E.event(p,'Benchmark',id,successes + '/' + count + ' checks passed');
        p.cache.clear();
        await E.save(p);
        if (reason && reason !== 'Monthly limit') break batch;
      }
    }
    E.event(p,'Weekly check','',sent+' synthetic requests'+(reason ? ' · '+reason : ''));
    await E.save(p);
    return sent > 0;
  } catch { p.writeError = true; return false; }
  finally { p.probing = false; }
}

// Only the dedicated deployment secret authorizes unattended checks.
// A restarted server reads lastCheck before spending. Never persist credentials.
function schedule(key, sharedKey, getCatalog, later = setTimeout) {
  if (!key || key === sharedKey) return;
  async function tick() {
    let delay = 15 * 60_000;
    try {
      const p = E.profile(await getCatalog(key, {wait:true}));
      if (p?.scheduled) {
        await probe(p, key);
        const remaining = (p.data.lastCheck || 0) + E.WEEK - Date.now();
        if (remaining > 0) delay = remaining;
      }
    } catch { console.warn('Weekly Venice catalog check unavailable. Retrying later.'); }
    later(tick, delay).unref();
  }
  later(tick, 30_000).unref();
}
module.exports = { probe, reserve, schedule };

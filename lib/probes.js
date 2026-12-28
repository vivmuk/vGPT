// Idle-only, opt-in synthetic checks. A single provider call per tick, no retries.
// Only personal keys can opt in. Reserve before sending, including on timeouts.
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
async function probe(p,key,privateOnly = true,client) {
  const d = p.data, pref = d.settings, now = Date.now();
  if (!pref.benchmark || !pref.budget || p.shared || !p.file || p.readError || p.writeError ||
      p.probing || p.active || (p.lastProbe && now-p.lastProbe < 240000)) return false;
  const funds = E.ledger(p);
  const models = (p.types.get('text') || []).filter(m => usable(m,pref.beta) &&
    d.seen[m.id].enabled && !spec(m).deprecation && caps(m).supportsFunctionCalling &&
    (!privateOnly || spec(m).privacy === 'private') && reserve(m) + funds.spent <= pref.budget &&
    (!d.probes[m.id] || d.probes[m.id].count < tasks.length));
  const m = models.sort((a,b) => (b.created || 0)-(a.created || 0))[0];
  if (!m) return false;
  p.probing = true;
  try {
    const amount = reserve(m), id = m.id, sig = d.seen[id].sig;
    const previous = d.probes[id] || {count:0, passed:0};
    const [prompt, check] = tasks[previous.count];
    funds.spent += amount;
    await E.save(p);
    if (p.active || pref !== d.settings || d.seen[id]?.sig !== sig) {
      funds.spent -= amount; await E.save(p); return false;
    }
    p.lastProbe = now;
    const started = Date.now();
    let passed = false, problem;
    try {
      const result = await (client || new Venice(key)).json('/chat/completions', {
        model:id, messages:[{role:'user',content:prompt}], stream:false, max_completion_tokens:96,
        venice_parameters:{include_venice_system_prompt:false},
      }, {timeoutMs:12000,retries:0});
      const cost = result.cost?.usd;
      if (Number.isFinite(cost) && cost >= 0) funds.spent += cost - amount;
      passed = check(String(result.choices?.[0]?.message?.content || ''));
    } catch (e) { problem = 'Provider error ' + (e.status || 'or timeout'); }
    if (d.seen[id]?.sig === sig) {
      const count = previous.count+1, successes = previous.passed + Number(passed);
      const result = problem ? 'inconclusive' : count < tasks.length ? 'testing' : successes >= 2 ? 'passed' : 'failed';
      d.probes[id] = { count, passed:successes, result, ms:Date.now()-started, at:Date.now() };
      E.event(p,'Benchmark',id,problem || successes + '/' + count + ' checks passed');
      p.cache.clear();
    }
    await E.save(p);
    return true;
  } catch (e) { p.writeError = true; return false; }
  finally { p.probing = false; }
}
module.exports = { probe, reserve };

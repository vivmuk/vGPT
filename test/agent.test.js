const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os'), fs = require('fs'), path = require('path');
const express = require('express');
const { startMock, PNG } = require('./mock-venice');

let mock, server, base, dir, runs;
const KEY = { 'x-venice-key': 'user-key', 'content-type': 'application/json' };

before(async () => {
  mock = await startMock();
  process.env.VENICE_API_BASE = mock.url;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgpt-')); process.env.DATA_DIR = dir;
  const app = express();
  app.use((q, s, n) => (q.path.startsWith('/api/files/') ? n() : express.json({ limit: '20mb' })(q, s, n)));
  const requireKey = (q, s) => q.get('x-venice-key') || 'shared-key';
  ({ runs } = require('../lib/routes')(app, { requireKey, sharedKey: 'shared-key', webRoot: path.join(__dirname, '..', 'public') }));
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close(); server.closeAllConnections(); mock.close();
  // A final event can reach the client before the asynchronous checkpoint finishes.
  for (const r of runs.values()) while (r.saving) await r.savedWrite;
  fs.rmSync(dir, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
});
beforeEach(() => { mock.calls.length = 0; mock.script.length = 0; mock.fail = {}; });

const post = async (p, b, headers = KEY) => { const r = await fetch(base + p, { method: 'POST', headers, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
async function events(id, { from = 0, on } = {}) {
  const r = await fetch(`${base}/api/agent/runs/${id}/events?from=${from}`);
  const out = []; let buf = '';
  for await (const c of r.body) {
    buf += Buffer.from(c).toString(); const parts = buf.split('\n\n'); buf = parts.pop();
    for (const p of parts) if (p.startsWith('data: ')) { const e = JSON.parse(p.slice(6)); out.push(e); await on?.(e); }
  }
  return out;
}
async function run(content, opts = {}, on) {
  const { settings, ...rest } = opts;
  const r = await post('/api/agent/runs', { messages: [{ role: 'user', content }], settings, ...rest });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ev = await events(r.body.id, { on: on && (e => on(e, r.body.id)) });
  return { id: r.body.id, ev, of: (t) => ev.filter(e => e.type === t), text: ev.filter(e => e.type === 'text').map(e => e.d).join(''), done: ev[ev.length - 1] };
}
const chats = () => mock.calls.filter(c => c.url === '/chat/completions' && c.body.tools?.length > 10);

test('searches, reads, writes an artifact, then answers', async () => {
  mock.script.push(
    { content: 'Looking.', reasoning: 'hmm', tools: [['update_plan', { steps: [{ title: 'Search', status: 'active' }] }], ['web_search', { query: 'alpha' }], ['generate_image', { prompt: 'a lagoon', aspect_ratio: '3:2' }]] },
    { tools: [['read_url', { url: 'https://example.com/a' }], ['create_artifact', { title: 'Page', type: 'html', content: '<img src="vgpt://img_1"><script>1</script>' }]] },
    { content: 'All done.' });
  const r = await run('research alpha and build me a page');
  assert.equal(r.done.status, 'done');
  assert.match(r.text, /All done\./);
  assert.deepEqual(r.of('step').map(e => e.used), [1, 2, 3, 4], 'the plan is free');
  assert.equal(r.of('plan').length, 1);
  const img = mock.calls.find(c => c.url === '/image/generate').body;
  assert.equal(img.model, 'qwen-image-3'); assert.equal(img.aspect_ratio, '16:9');
  // every call answered, reasoning handed back inside the loop
  const last = chats().at(-1).body.messages;
  const ids = last.flatMap(m => m.tool_calls || []).map(t => t.id);
  assert.deepEqual(last.filter(m => m.role === 'tool').map(m => m.tool_call_id), ids);
  assert.equal(last.find(m => m.tool_calls).reasoning_content, 'hmm');
  // artifact is served sandboxed with media resolved
  const art = r.of('tool_end').flatMap(e => e.files || []).find(f => f.kind === 'artifact');
  const f = await fetch(`${base}/f/${art.id}`);
  assert.match(f.headers.get('content-security-policy'), /^sandbox(?!.*same-origin)/);
  assert.match(await f.text(), new RegExp(`/f/${art.refs.img_1}`));
  assert.ok(r.done.cost > 0.05);
});

test('every call reports what went in, what came back, and what it cost', async () => {
  mock.script.push({ reasoning: 'Draw first.', tools: [['generate_image', { prompt: 'a kite' }], ['delegate', { tasks: [{ title: 'A', instructions: 'find a', specialist: 'research' }] }]] }, { content: 'Done' });
  const r = await run('draw a kite and look into it');
  const [img, team] = r.of('tool_start').map(s => [s, r.of('tool_end').find(e => e.id === s.id)]);
  assert.equal(img[0].args.prompt, 'a kite'); assert.match(img[1].out, /Created img_1/); assert.ok(img[1].cost >= 0.05);
  assert.equal(team[0].args.tasks[0].instructions, 'find a');
  const log = r.of('sub_log'); assert.deepEqual(log.map(e => e.kind), ['model', 'tool', 'model', 'answer']);
  assert.equal(log[1].name, 'web_search'); assert.match(log[1].out, /Alpha facts/);
  const m = r.of('model'); assert.equal(m.length, 2); assert.equal(m[0].in, 100); assert.ok(m[0].model && m[0].usd != null);
});

test('event log replays from any point', async () => {
  mock.script.push({ content: 'hello there friend' });
  const r = await run('hi');
  const again = await events(r.id, { from: 2 });
  assert.deepEqual(again, r.ev.slice(2));
  assert.equal(chats()[0].body.model, 'deepseek-v4-1-flash');
});

test('step budget is enforced and forces a final answer', async () => {
  const search = (i) => ({ tools: Array.from({ length: 5 }, (_, k) => ['web_search', { query: `q${i}-${k}` }]) });
  mock.script.push(...Array.from({ length: 5 }, (_, i) => search(i)));
  mock.script.push({ content: 'Wrapped up' });
  // the fifth batch is requested after the budget is gone, so it is never run
  mock.script.splice(4, 1);
  const r = await run('dig into this', { settings: { maxSteps: 20 } });
  assert.equal(r.done.steps, 20);
  assert.equal(r.of('limit')[0].why, 'steps');
  assert.equal(chats().at(-1).body.tool_choice, 'none');
  assert.match(r.text, /Wrapped up/);
});

test('failed tools and bad JSON are reported back, not fatal', async () => {
  mock.script.push({ tools: [['read_file', { file: 'doc_9' }], ['web_search', '{"query": "cut o'], ['nope', {}], ['constructor', {}]] }, { content: 'Recovered' });
  const r = await run('read the doc please');
  assert.equal(r.done.status, 'done');
  assert.equal(r.of('tool_end').filter(e => !e.ok).length, 4);
  for (const m of chats().at(-1).body.messages) for (const t of m.tool_calls || []) JSON.parse(t.function.arguments);
});

test('expensive video waits for approval; declining spends nothing', async () => {
  const call = { tools: [['generate_video', { prompt: 'waves', duration_seconds: 6 }]] };
  mock.script.push(call, { content: 'ok' });
  const no = await run('video of waves', {}, (e, id) => e.type === 'approval' && post(`/api/agent/runs/${id}/approve`, { approval: e.id, ok: false }));
  assert.equal(no.of('approval')[0].cost, 1.2);
  assert.ok(!mock.calls.some(c => c.url === '/video/queue'));
  assert.ok(no.done.cost < 0.1);
  mock.script.push(call, { content: 'ok' });
  const yes = await run('video of waves', {}, (e, id) => e.type === 'approval' && post(`/api/agent/runs/${id}/approve`, { approval: e.id, ok: true }));
  const q = mock.calls.find(c => c.url === '/video/queue').body;
  assert.equal(q.duration, '5s'); assert.equal(q.resolution, '720p');
  assert.equal(yes.of('tool_end')[0].files[0].kind, 'video');
});

test('parallel spending cannot exceed the budget', async () => {
  mock.script.push({ tools: [1, 2, 3].map(i => ['generate_video', { prompt: 'waves ' + i }]) }, { content: 'ok' });
  const r = await run('three videos', { settings: { budget: 2.5, approveOver: 99 } });
  assert.equal(mock.calls.filter(c => c.url === '/video/queue').length, 2);
  assert.ok(r.done.cost <= 2.5);
});

test('delegate runs specialists in parallel and counts their calls', async () => {
  mock.script.push({ tools: [['delegate', { tasks: [{ title: 'A', instructions: 'a', specialist: 'research' }, { title: 'B', instructions: 'b', specialist: 'code' }] }]] }, { content: 'Merged' });
  const r = await run('compare a and b');
  assert.equal(r.done.steps, 3);
  assert.match(chats().at(-1).body.messages.at(-1).content, /## A\nSub finding[\s\S]*## B\nSub finding/);
});

test('a swarm spreads over models and passes findings along', async () => {
  const tasks = ['A', 'B', 'C', 'D', 'E', 'F'].map(t => ({ title: t, instructions: `look into ${t}`, specialist: 'reasoning' }));
  mock.script.push({ tools: [['delegate', { tasks }]] }, { content: 'Agreed' });
  const r = await run('compare six things', { settings: { swarm: true, maxSteps: 50 } });
  assert.equal(r.done.status, 'done');
  assert.ok(new Set(r.of('sub').map(e => e.model)).size >= 2, 'different models');
  assert.equal(r.of('sub_log').filter(e => e.kind === 'share').length, 6);
  assert.equal(r.of('step').at(-1).used, 7, 'sharing is free');
  const heard = mock.calls.filter(c => c.url === '/chat/completions' && c.body.messages.some(m => /^\[Swarm\]/.test(m.content)));
  assert.equal(heard.length, 6); assert.ok(heard.every(c => { const own = c.body.messages[1].content.at(-1); return !c.body.messages.find(m => /^\[Swarm\]/.test(m.content)).content.includes(`- ${own}:`); }), 'nobody hears themselves');
  assert.match(chats()[0].body.messages[0].content, /Swarm mode/);
});

const looks = (n) => Array.from({ length: n }, (_, i) => ({ tools: [['web_search', { query: `q${i}-${Math.random()}` }]] }));
const extend = (id, headers) => post(`/api/agent/runs/${id}/extend`, {}, headers);
test('near the limit it offers more calls, and taking them keeps the run going', async () => {
  mock.script.push(...looks(22), { content: 'Finished properly' });
  let said; const r = await run('dig', { settings: { maxSteps: 20 } }, async (e, id) => { if (e.type === 'low' && !said) said = await extend(id); });
  assert.deepEqual(r.of('low').map(e => [e.left, e.add]), [[3, 20]]);
  assert.equal(said.body.maxSteps, 40); assert.equal(r.of('limit').length, 0); assert.equal(r.of('step').length, 22);
  assert.match(r.text, /Finished properly/); assert.equal(r.done.more, undefined);
  assert.ok(chats().at(-1).body.messages.some(m => /The user added 20 tool calls/.test(m.content)));
});
test('a run that stopped at the limit can be continued with everything it knew', async () => {
  mock.script.push(...looks(20), { content: 'So far.' });
  const r = await run('dig', { settings: { maxSteps: 20 } });
  assert.equal(r.of('limit').length, 1); assert.equal(r.done.more, 20);
  assert.equal((await extend(r.id, { ...KEY, 'x-venice-key': 'someone-else' })).status, 401);
  mock.calls.length = 0; mock.script.push(...looks(1), { content: 'The rest.' });
  assert.equal((await extend(r.id)).status, 200);
  const ev = await events(r.id, { from: r.done.n + 1 });
  assert.equal(ev[0].type, 'more'); assert.equal(ev.at(-1).status, 'done'); assert.equal(ev.filter(e => e.type === 'step').at(-1).used, 21);
  assert.equal(chats()[0].body.messages.filter(m => m.role === 'tool').length, 20); assert.notEqual(chats()[0].body.tool_choice, 'none');
  assert.equal((await extend(r.id)).status, 409, 'it finished, so there is nothing to continue');
});
test('calls can be added automatically, but never on the shared key', async () => {
  mock.script.push(...looks(23), { content: 'ok' });
  const r = await run('dig', { settings: { maxSteps: 20, whenOut: 'auto' } });
  assert.equal(r.of('step').length, 23); assert.equal(r.of('low').length, 0); assert.equal(r.of('more').length, 1);
  mock.script.push(...looks(20), { content: 'end' });
  const shared = await post('/api/agent/runs', { messages: [{ role: 'user', content: 'dig' }], settings: { maxSteps: 100, whenOut: 'auto' } }, { 'content-type': 'application/json' });
  const ev = await events(shared.body.id);
  assert.equal(ev.filter(e => e.type === 'step').length, 20); assert.equal(ev.filter(e => ['low', 'more'].includes(e.type)).length, 0); assert.equal(ev.at(-1).more, undefined);
});
test('agent options reach the run', async () => {
  mock.script.push({ tools: [['generate_image', { prompt: 'x', quality: 'best' }], ['web_search', { query: 'x' }]] }, { content: 'ok' });
  const r = await run('draw', { settings: { off: ['web', 'constructor'], quality: 'draft', instructions: 'Always answer in French.' } });
  const c = chats()[0].body; assert.ok(!c.tools.some(t => t.function.name === 'read_url')); assert.match(c.messages[0].content, /Always answer in French/);
  assert.equal(mock.calls.find(x => x.url === '/image/generate').body.model, 'z-image-turbo');
  assert.match(r.of('tool_end').find(e => !e.ok).error, /turned this tool off/);
});
test('steering reaches the model before its next step', async () => {
  mock.script.push({ tools: [['web_search', { query: 'x' }]], delay: 150 }, { content: 'Adjusted' });
  const r = await run('look up x', {}, (e, id) => e.type === 'route' && post(`/api/agent/runs/${id}/steer`, { text: 'make it blue' }));
  assert.equal(r.of('steered')[0].text, 'make it blue');
  assert.ok(chats().at(-1).body.messages.some(m => m.content === 'make it blue'));
});

test('stop ends the run; a dead model falls back; a bad key does not', async () => {
  mock.script.push({ content: 'never', delay: 3000 });
  const s = await run('slow one', {}, (e, id) => e.type === 'route' && post(`/api/agent/runs/${id}/stop`, {}));
  assert.equal(s.done.status, 'stopped');
  mock.script.push({ status: 404, error: 'model not found' }, { content: 'Second model' });
  const f = await run('another thing entirely');
  assert.equal(f.of('fallback').length, 1); assert.match(f.text, /Second model/);
  mock.script.push({ status: 401, error: 'Authentication failed' });
  const k = await run('one more thing');
  assert.equal(k.done.status, 'error'); assert.equal(k.done.error.code, 'key');
});

test('swept files are requested again, and edits version an artifact', async () => {
  const id = 'a'.repeat(32), file = { handle: 'art_1', kind: 'artifact', id, title: 'Doc', type: 'markdown', mime: 'text/markdown', version: 1 };
  const first = await post('/api/agent/runs', { messages: [{ role: 'user', content: 'edit it' }], files: [file] });
  assert.equal(first.status, 409); assert.deepEqual(first.body.missing, [id]);
  const up = await fetch(`${base}/api/files/${id}?mime=text/markdown&name=Doc`, { method: 'PUT', headers: { 'x-venice-key': 'k', 'content-type': 'application/json' }, body: '# Old $1 title' });
  assert.equal(up.status, 200);
  mock.script.push({ tools: [['edit_artifact', { artifact: 'art_1', edits: [{ find: 'Old', replace: "New $& $'" }] }]] }, { content: 'done' });
  const r = await run('edit it', { files: [file] });
  const f = r.of('tool_end')[0].files[0];
  assert.equal(f.version, 2);
  assert.equal(await (await fetch(`${base}/f/${f.id}`)).text(), "# New $& $' $1 title");
});

test('direct mode passes raw parameters to the chosen model', async () => {
  const r = await post('/api/agent/runs', { direct: { tool: 'generate_image', args: { prompt: 'x', model: 'z-image-turbo', params: { seed: 7, steps: 4 } } } });
  const ev = await events(r.body.id);
  assert.equal(ev.at(-1).status, 'done');
  const b = mock.calls.find(c => c.url === '/image/generate').body;
  assert.equal(b.model, 'z-image-turbo'); assert.equal(b.seed, 7); assert.equal(b.steps, 4); assert.equal(b.width, 1024);
});

test('shares hide the delete token, survive, and can be removed', async () => {
  const id = 'b'.repeat(32);
  await fetch(`${base}/api/files/${id}?mime=image/png`, { method: 'PUT', headers: { 'x-venice-key': 'k', 'content-type': 'application/octet-stream' }, body: PNG });
  const s = await post('/api/shares', { kind: 'file', title: '<b>"x"', files: [{ handle: 'img_1', kind: 'image', id, mime: 'image/png' }] });
  const pub = await (await fetch(`${base}/api/shares/${s.body.id}`)).json();
  assert.equal(pub.records[0].id, id); assert.equal(pub.tokenHash, undefined);
  const del = (t) => fetch(`${base}/api/shares/${s.body.id}`, { method: 'DELETE', headers: { 'x-share-token': t } });
  assert.equal((await del('wrong')).status, 404);
  assert.equal((await del(s.body.token)).status, 200);
  assert.equal((await fetch(`${base}/api/shares/${s.body.id}`)).status, 404);
});

test('runs on the shared key are capped', async () => {
  const H = { 'content-type': 'application/json' };
  const go = () => post('/api/agent/runs', { messages: [{ role: 'user', content: 'hi' }], settings: { maxSteps: 100, budget: 50 } }, H);
  const a = await go();
  assert.equal(a.body.maxSteps, 20); assert.equal(a.body.budget, 0.5);
  for (let i = 0; i < 4; i++) await go();
  assert.equal((await go()).body.code, 'FREE_LIMIT');
});

test('compaction shrinks old results and keeps the transcript valid', () => {
  const { compact } = require('../lib/agent');
  const ms = [{ role: 'system', content: 's' }, { role: 'user', content: 'go' }];
  for (let i = 0; i < 60; i++) ms.push({ role: 'assistant', content: '', tool_calls: [{ id: 'c' + i, function: { name: 'web_search', arguments: JSON.stringify({ content: 'x'.repeat(5000) }) } }] }, { role: 'tool', tool_call_id: 'c' + i, content: 'y'.repeat(20_000) });
  compact(ms, { model_spec: { availableContextTokens: 32_000 } });
  assert.equal(ms[0].content, 's'); assert.equal(ms[1].content, 'go');
  assert.ok(JSON.stringify(ms).length / 3.6 < 32_000 * 0.75);
  const calls = ms.flatMap(m => m.tool_calls || []);
  assert.deepEqual(calls.map(c => c.id), ms.filter(m => m.role === 'tool').map(m => m.tool_call_id));
  calls.forEach(c => JSON.parse(c.function.arguments));
  assert.equal(ms.at(-1).content.length, 20_000, 'the newest result is untouched');
});

test('lead refusal is attributed to chat, without media submission or rerouting',async()=>{
  const {mediaSummary,traceMarkdown}=await import('../public/js/report.js');
  const content="I'm not able to generate that image. I did not submit it.";
  mock.script.push({content});
  const r=await run('Create a Miami street portrait');
  assert.equal(chats().length,1);
  assert.equal(chats()[0].body.tool_choice,'auto');
  assert.equal(r.of('tool_start').length,0);
  assert.ok(!mock.calls.some(c=>/^\/(image|video)\//.test(c.url)));
  const [use]=r.of('model');
  assert.equal(use.dispatch.finish,'stop');
  assert.deepEqual(use.dispatch.returned,[]);
  assert.ok(use.dispatch.offered.includes('generate_image'));
  const t={role:'assistant',model:use.model,blocks:[{t:'reason',use},{t:'text',text:r.text}]};
  assert.match(mediaSummary(t),/declined in chat.*No image or video request was submitted/);
  assert.match(traceMarkdown({title:'Example',turns:[t]},[t]),/Media tools sent: .*generate_image.*Calls returned: none/);
  t.blocks[1].text='What style would you like?';
  assert.doesNotMatch(mediaSummary(t),/declined/);
  t.chatFiltered=true;
  assert.match(mediaSummary(t),/chat content filter/);
});

test('unparseable tool finish is not a successful text answer or a reason to retry',async()=>{
  mock.script.push({finish:'tool_calls',content:'Calling an image tool.'});
  const r=await run('Create a mountain photo');
  assert.equal(chats().length,1);
  assert.equal(r.of('tool_start').length,0);
  assert.match(r.done.error.message,/no usable function/);
});

test('normal image request records the returned function and executes it once',async()=>{
  mock.script.push({tools:[['generate_image',{prompt:'Miami skyline'}]]},{content:'Done'});
  const r=await run('Create a Miami skyline photograph');
  assert.deepEqual(r.of('model')[0].dispatch.returned,['generate_image']);
  assert.equal(mock.calls.filter(c=>c.url==='/image/generate').length,1);
});

// Runs must outlive the page that started them, and the process too.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os'), fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const { startMock } = require('./mock-venice');

const PORT = 4700 + Math.floor(Math.random() * 200), base = `http://127.0.0.1:${PORT}`, id = (c) => c.repeat(32);
const KEY = { 'x-venice-key': 'secret-user-key', 'content-type': 'application/json' };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let mock, dir, srv;

async function boot(env = {}) {
  srv = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT, VENICE_API_BASE: mock.url, DATA_DIR: dir, VENICE_API_KEY: '', ...env }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/agent/config'); return; } catch { await sleep(50); } }
  throw new Error('server did not start');
}
const down = (signal) => new Promise(r => { srv.once('exit', r); srv.kill(signal); });
const start = (runId, body, headers = KEY) => fetch(`${base}/api/agent/runs`, { method: 'POST', headers, body: JSON.stringify({ id: runId, ...body }) });
async function follow(runId, from = 0, headers = KEY) {
  const r = await fetch(`${base}/api/agent/runs/${runId}/events?from=${from}`, { headers });
  if (!r.ok) return { status: r.status, body: await r.json() };
  return (await r.text()).split('\n\n').filter(x => x.startsWith('data: ')).map(x => JSON.parse(x.slice(6)));
}
const until = async (fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await sleep(50); } throw new Error('timed out'); };
const snap = (runId) => { try { return fs.readFileSync(path.join(dir, 'runs', runId + '.json'), 'utf8'); } catch { return ''; } };
const images = () => mock.calls.filter(c => c.url === '/image/generate').length;
const ask = (content) => ({ messages: [{ role: 'user', content }], settings: {} });

before(async () => { mock = await startMock(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgpt-')); await boot(); });
after(async () => { await down('SIGKILL'); mock.close(); fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 100).unref(); });

test('a run finishes with nobody watching, and can be read afterwards', async () => {
  mock.script.push({ tools: [['web_search', { query: 'kites' }]], delay: 200 }, { content: 'Finished alone' });
  await start(id('1'), ask('look up kites'));
  await until(() => /"status":"done"/.test(snap(id('1'))));
  const ev = await follow(id('1'));
  assert.equal(ev.at(-1).status, 'done');
  assert.match(ev.filter(e => e.type === 'text').map(e => e.d).join(''), /Finished alone/);
});

test('sending the same run twice starts it once', async () => {
  mock.script.push({ content: 'Once' });
  const a = await start(id('2'), ask('hello')), b = await start(id('2'), ask('hello'));
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal((await start(id('2'), ask('hello'), { ...KEY, 'x-venice-key': 'someone-else' })).status, 409);
  const ev = await follow(id('2')); assert.equal(ev.filter(e => e.type === 'route').length, 1);
});

for (const [n, signal] of [['3', 'SIGTERM'], ['4', 'SIGKILL']]) test(`a ${signal} mid-run resumes without redoing finished work`, async () => {
  const had = images();
  mock.script.push({ reasoning: 'Draw it.', tools: [['generate_image', { prompt: 'a kite ' + n }]] }, { reasoning: 'x'.repeat(4000), content: 'never seen', pace: 50 });
  await start(id(n), ask('draw a kite and tell me about it'));
  await until(() => /"role":"tool"/.test(snap(id(n))) && images() === had + 1);
  await sleep(300); await down(signal);
  assert.ok(!snap(id(n)).includes('secret-user-key'), 'the key never reaches the disk');
  mock.script.length = 0; mock.script.push({ content: 'Here is your kite' });
  await boot();
  assert.equal((await follow(id(n), 0, { 'x-venice-key': 'wrong' })).status, 401);
  const ev = await follow(id(n), 5), last = mock.calls.filter(c => c.url === '/chat/completions').at(-1).body.messages;
  assert.ok(ev.some(e => e.type === 'resumed')); assert.equal(ev.at(-1).status, 'done');
  assert.equal(images(), had + 1, 'the image was not paid for twice');
  assert.match(last.at(-1).content, /Created img_1/);
  assert.ok(ev.at(-1).cost > 0.05, 'earlier spending still counts');
});

test('a tool cut off by a restart is reported to the model', async () => {
  mock.script.push({ tools: [['generate_music', { prompt: 'a song about kites' }]] });
  await start(id('5'), ask('sing about kites'));
  await until(() => mock.calls.some(c => c.url === '/audio/queue'));
  await down('SIGTERM'); mock.script.length = 0; mock.script.push({ content: 'It was interrupted' }); await boot();
  const ev = await follow(id('5'));
  assert.equal(ev.find(e => e.type === 'tool_end').ok, false);
  const last = mock.calls.filter(c => c.url === '/chat/completions').at(-1).body.messages;
  assert.match(last.at(-1).content, /restarted before this finished/);
});

test('a queued video survives a restart and is delivered without queuing twice', async () => {
  mock.script.push({ tools: [['generate_video', { prompt: 'waves in the sun', duration_seconds: 5 }]] }, { content: 'Here is your clip' });
  const rid = id('8');
  await start(rid, { ...ask('make a video of waves'), settings: { budget: 5, approveOver: 5 } });
  await until(() => mock.calls.some(c => c.url === '/video/queue'));
  await until(() => { const s = snap(rid); return s.includes('"jobs"') && s.includes('"queueId"'); });
  await down('SIGTERM');
  mock.script.length = 0; mock.script.push({ content: 'Here is your clip' });
  await boot();
  const ev = await follow(rid);
  assert.equal(ev.at(-1).status, 'done');
  assert.equal(ev.filter(e => e.type === 'tool_start').length, 1, 'the row is not started twice');
  const ended = ev.find(e => e.type === 'tool_end');
  assert.equal(ended.ok, true);
  assert.equal(ended.files?.[0]?.kind, 'video');
  assert.equal(mock.calls.filter(c => c.url === '/video/queue').length, 1, 'the paid job was not queued again');
  assert.ok(ev.some(e => e.type === 'tool_progress' && e.model === 'Wan 3'), 'the chosen video model is visible while running');
  assert.match(ev.filter(e => e.type === 'text').map(e => e.d).join(''), /Here is your clip/);
});

test('a direct video also survives a restart without queuing twice', async () => {
  const queues = () => mock.calls.filter(c => c.url === '/video/queue').length;
  const had = queues(), rid = id('a');
  await start(rid, { settings: { budget: 5, approveOver: 5 }, direct: { tool: 'generate_video', args: { prompt: 'direct waves', duration_seconds: 5 } } });
  await until(() => queues() === had + 1);
  await until(() => { const s = snap(rid); return s.includes('"jobs"') && s.includes('"queueId"'); });
  await down('SIGTERM');
  await boot();
  const ev = await follow(rid);
  assert.equal(ev.at(-1).status, 'done');
  assert.equal(ev.find(e => e.type === 'tool_end')?.ok, true);
  assert.equal(queues(), had + 1);
  assert.ok(ev.some(e => e.type === 'tool_end' && e.files?.[0]?.kind === 'video'));
});

test('a run that stopped at its limit can still be continued after a restart', async () => {
  mock.script.length = 0;
  for (let i = 0; i < 20; i++) mock.script.push({ tools: [['web_search', { query: `q${i}` }]] });
  mock.script.push({ content: 'So far' });
  await start(id('9'), { ...ask('dig'), settings: { maxSteps: 20 } });
  const end = (await follow(id('9'))).at(-1); assert.equal(end.more, 20);
  await until(() => /"more":20/.test(snap(id('9')))); assert.ok(!snap(id('9')).includes('secret-user-key'));
  await down('SIGKILL'); mock.script.push({ content: 'The rest' }); await boot();
  const r = await fetch(`${base}/api/agent/runs/${id('9')}/extend`, { method: 'POST', headers: KEY, body: '{}' });
  assert.deepEqual(await r.json(), { ok: true, maxSteps: 40, reopened: true });
  const ev = await follow(id('9'), end.n + 1); assert.match(ev.filter(e => e.type === 'text').map(e => e.d).join(''), /The rest/);
  const last = mock.calls.filter(c => c.url === '/chat/completions').at(-1).body.messages;
  assert.equal(last.filter(m => m.role === 'tool').length, 20); assert.match(last.at(-1).content, /added 20 tool calls/);
});

test('direct chats run on the server too', async () => {
  mock.script.push({ reasoning: 'hm', content: 'Direct answer', delay: 200 });
  const r = await start(id('6'), { chat: { model: 'kimi-k3', temperature: 0.3, messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(r.status, 200);
  await until(() => /"status":"done"/.test(snap(id('6'))));
  const ev = await follow(id('6'));
  assert.equal(ev.filter(e => e.type === 'text').map(e => e.d).join(''), 'Direct answer');
  assert.ok(ev.find(e => e.type === 'chat_end').metrics.tokens);
  assert.equal(mock.calls.at(-1).body.temperature, 0.3);
});

test('shared-key runs resume on their own, and deleting a run removes its copy', async () => {
  await down('SIGTERM'); await boot({ VENICE_API_KEY: 'house-key' });
  const H = { 'content-type': 'application/json' };
  mock.script.push({ content: 'z'.repeat(4000), pace: 40 });
  await start(id('7'), ask('hello there'), H); await until(() => snap(id('7')).includes('"messages"')); await sleep(200);
  await down('SIGTERM'); mock.script.length = 0; mock.script.push({ content: 'Back' }); await boot({ VENICE_API_KEY: 'house-key' });
  await until(() => /"status":"done"/.test(snap(id('7'))));
  await fetch(`${base}/api/agent/runs/${id('7')}`, { method: 'DELETE' });
  assert.equal(snap(id('7')), ''); assert.equal((await follow(id('7'))).status, 404);
});

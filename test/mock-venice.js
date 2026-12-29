// A stand-in for the Venice API. `script` is a queue of replies for the
// orchestrator; every request body is recorded so tests can assert on it.
const http = require('http');

const text = (id, extra = {}, caps = {}) => ({ id, type: 'text', created: 1, model_spec: { name: id.toUpperCase(), availableContextTokens: 200000, maxCompletionTokens: 16000, privacy: 'private', traits: [], capabilities: { supportsFunctionCalling: true, ...caps }, pricing: { input: { usd: 1 }, output: { usd: 2 } }, ...extra } });
const MODELS = [
  text('z-ai-glm-5-3'), text('deepseek-v4-1-flash', {}, { supportsVision: true }), text('z-ai-glm-5-3-flash', {}, { supportsVision: true }),
  text('kimi-k3', {}, { supportsVision: true }), text('grok-4-7', {}, { supportsVision: true, supportsXSearch: true }), text('qwen-3-8-27b', {}, { supportsVision: true, supportsVideoInput: true }),
  { id: 'qwen-image-3', type: 'image', model_spec: { name: 'Qwen Image 3', constraints: { aspectRatios: ['1:1', '16:9', '9:16'], defaultAspectRatio: '1:1', promptCharacterLimit: 5000 }, pricing: { generation: { usd: 0.05 } } } },
  { id: 'lustify-v8', type: 'image', model_spec: { name: 'Lustify v8', privacy: 'private', uncensored: true, traits: ['most_uncensored'], constraints: { widthHeightDivisor: 8, promptCharacterLimit: 1500, steps: { default: 20, max: 50 } }, pricing: { generation: { usd: 0.01 } } } },
  { id: 'z-image-turbo', type: 'image', model_spec: { name: 'Z Image', traits: ['default'], constraints: { widthHeightDivisor: 16, promptCharacterLimit: 1500, steps: { default: 8, max: 8 } }, pricing: { generation: { usd: 0.01 } } } },
  { id: 'nano-banana-2-edit', type: 'inpaint', model_spec: { name: 'Nano Edit', constraints: { aspectRatios: ['auto', '1:1'], combineImages: true, maxInputImages: 6, promptCharacterLimit: 9000 }, pricing: { inpaint: { usd: 0.1 } } } },
  { id: 'qwen-edit-uncensored', type: 'inpaint', model_spec: { name: 'Qwen Edit Uncensored', privacy: 'private', uncensored: true, constraints: { aspectRatios: ['auto', '1:1'], combineImages: true, singleImageAspectRatio: true, promptCharacterLimit: 1500 }, pricing: { inpaint: { usd: 0.04 } } } },
  { id: 'wan-3-0-text-to-video', type: 'video', model_spec: { name: 'Wan 3', constraints: { model_type: 'text-to-video', durations: ['5s', '10s'], aspect_ratios: ['16:9', '9:16'], resolutions: ['720p', '1080p'], audio_configurable: true } } },
  { id: 'wan-3-0-image-to-video', type: 'video', model_spec: { name: 'Wan 3 I2V', constraints: { model_type: 'image-to-video', durations: ['5s', '10s'], aspect_ratios: [], resolutions: ['720p'] } } },
  { id: 'elevenlabs-music', type: 'music', model_spec: { name: 'Eleven Music', supports_force_instrumental: true, min_duration: 10, max_duration: 300, default_duration: 60, min_prompt_length: 10 } },
  { id: 'tts-kokoro', type: 'tts', model_spec: { name: 'Kokoro', voices: ['af_sky', 'am_adam'], supported_formats: ['mp3'], default_format: 'mp3', pricing: { input: { usd: 3.5 } } } },
  { id: 'elevenlabs/scribe-v2', type: 'asr', model_spec: { name: 'Scribe', pricing: { per_audio_second: { usd: 0.0001 } } } },
];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function startMock({ delay = 0, png = PNG } = {}) {
  const calls = [], script = [], polls = {};
  const state = { calls, script, models: MODELS, fail: {} };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c)).on('end', async () => {
      const raw = Buffer.concat(chunks);
      let body; try { body = JSON.parse(raw.toString()); } catch { body = raw.toString('latin1'); }
      const url = req.url.split('?')[0];
      calls.push({ url, body, auth: req.headers.authorization });
      const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      const bin = (b, ct) => { res.writeHead(200, { 'content-type': ct }); res.end(b); };
      if (state.fail[url]?.length) return json(...state.fail[url].shift());
      if (url === '/models') return json({ data: state.models });
      if (url === '/image/styles') return json({ data: ['Anime', 'Cinematic'] });
      if (url === '/characters') return json({ data: [{ slug: 'alan-watts', name: 'Alan Watts', description: 'Philosopher' }] });
      if (url === '/augment/search') return json({ results: [{ title: 'Result one', url: 'https://example.com/a', content: 'Alpha facts', date: '2026-01-01' }] });
      if (url === '/augment/scrape') return json({ content: '# Page title\n\n' + 'Body text. '.repeat(3000) });
      if (url === '/augment/text-parser') return json({ text: 'Parsed document text' });
      if (url === '/image/generate') return json({ images: Array.from({ length: body.variants || 1 }, () => png.toString('base64')) });
      if (/^\/image\/(edit|multi-edit|upscale|background-remove)$/.test(url)) return bin(png, 'image/png');
      if (url === '/video/quote') return json({ quote: 1.2 });
      if (url === '/audio/quote') return json({ quote: 0.3 });
      if (/^\/(video|audio)\/queue$/.test(url)) return json({ queue_id: 'q' + calls.length });
      if (/^\/(video|audio)\/retrieve$/.test(url)) {
        polls[body.queue_id] = (polls[body.queue_id] || 0) + 1;
        if (polls[body.queue_id] < 2) return json({ status: 'PROCESSING', average_execution_time: 1000, execution_duration: 500 });
        return bin(Buffer.from('media'), url.startsWith('/video') ? 'video/mp4' : 'audio/mpeg');
      }
      if (url === '/audio/speech') return bin(Buffer.from('speech'), 'audio/mpeg');
      if (url === '/audio/transcriptions') return json({ text: 'Hello there', duration: 3 });
      if (url === '/chat/completions') {
        const sys = body.messages[0].content;
        if (typeof sys === 'string' && sys.startsWith('You route requests')) return sse(res, { content: '{"tier":"balanced","title":"Test request"}' });
        if (typeof sys === 'string' && sys.includes('specialist working for an orchestrator')) {
          if (state.team) return sse(res, await state.team(body));
          if (sys.includes('You are one of')) return sse(res, body.messages.some(m => m.role === 'tool') ? { content: 'Sub finding' } : { tools: [['share_finding', { finding: 'A useful fact' }], ['web_search', { query: 'sub ' + body.messages[1].content }]] });
          return sse(res, body.messages.some(m => m.role === 'tool') ? { content: 'Sub finding' } : { tools: [['web_search', { query: 'sub ' + body.messages[1].content }]] });
        }
        const next = script.shift() || { content: 'Default reply' };
        const r = typeof next === 'function' ? next(body) : next;
        if (r.status) return json({ error: r.error || 'failed' }, r.status);
        if (delay || r.delay) await new Promise(x => setTimeout(x, r.delay || delay));
        return sse(res, r);
      }
      json({ error: 'not mocked: ' + url }, 404);
    });
  });
  async function sse(res, { content = '', reasoning = '', tools = [], finish, pace = 0 }) {
    const beat = () => pace && new Promise(r => setTimeout(r, pace));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    for (const part of (pace ? reasoning.match(/[\s\S]{1,24}/g) : reasoning && [reasoning]) || []) { send({ choices: [{ delta: { reasoning_content: part } }] }); await beat(); }
    for (const part of content.match(/[\s\S]{1,12}/g) || []) { send({ choices: [{ delta: { content: part } }] }); await beat(); }
    tools.forEach(([n, a], i) => {
      const s = typeof a === 'string' ? a : JSON.stringify(a), mid = Math.floor(s.length / 2);
      send({ choices: [{ delta: { tool_calls: [{ index: i, id: `c${Math.random().toString(36).slice(2)}`, type: 'function', function: { name: n, arguments: s.slice(0, mid) } }] } }] });
      send({ choices: [{ delta: { tool_calls: [{ index: i, function: { arguments: s.slice(mid) } }] } }] });
    });
    send({ choices: [{ delta: {}, finish_reason: finish || (tools.length ? 'tool_calls' : 'stop') }] });
    send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 }, cost: { usd: 0.001 } });
    res.end('data: [DONE]\n\n');
  }
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(Object.assign(state, { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }))));
}
module.exports = { startMock, PNG };

if (require.main === module) startMock().then(m => console.log(m.url));

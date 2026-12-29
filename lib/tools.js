// Tool definitions and executors. Every executor takes (args, ctx) and returns
//   { text, files?, sources?, title? }
// `text` is what the orchestrator reads; the rest is for the interface.
// ctx: { venice, models, store, files: Map(handle → record), settings, spend(usd),
//        gate({label, cost}), progress(fraction, note), delegate(args), setPlan(steps) }
const { pickText, pickMedia, videoKind, referenceVideoSpec, spec, caps, cons, name, excluded, usable, adultIntent } = require('./router');

const str = (description, extra) => ({ type: 'string', description, ...extra });
const quality = { type: 'string', enum: ['draft', 'standard', 'best'], description: 'draft is cheap and quick, best costs the most. Default standard.' };
const modelArg = str('Exact Venice model id. Omit to let the router choose, unless the user named a model.');
const fn = (n, description, properties, required = []) => ({ type: 'function', function: { name: n, description, parameters: { type: 'object', properties, required } } });

const DEFS = [
  fn('update_plan', 'Record or update your plan as a short checklist the user can see. Use it for work with three or more steps, and keep statuses current. Free: does not use a tool call.', {
    steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, status: { type: 'string', enum: ['pending', 'active', 'done'] } }, required: ['title', 'status'] } },
  }, ['steps']),
  fn('web_search', 'Search the web. Returns titles, URLs, dates and excerpts. Follow up with read_url on the best results before relying on them.', {
    query: str('Up to 400 characters'), limit: { type: 'integer', minimum: 1, maximum: 20 },
  }, ['query']),
  fn('read_url', 'Fetch a web page as markdown. Does not work on X or Reddit.', {
    url: str('Absolute http(s) URL'), offset: { type: 'integer', description: 'Character offset for reading further into a long page' },
  }, ['url']),
  fn('x_search', 'Search X (Twitter) and summarise what people are posting about a topic.', { query: str('What to look for') }, ['query']),
  fn('delegate', 'Run up to 5 independent sub-tasks in parallel, each handled by its own specialist agent that can search the web, read pages and read files. Give each one complete instructions, since it cannot see this conversation. Use for parallel research, or to get a stronger specialist model on code, reasoning or writing.', {
    tasks: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object', properties: { title: { type: 'string' }, instructions: { type: 'string' }, specialist: { type: 'string', enum: ['research', 'code', 'reasoning', 'writing'] } }, required: ['title', 'instructions', 'specialist'] } },
  }, ['tasks']),
  fn('generate_image', 'Generate images from a description. Use the live Venice catalog and report provider errors accurately. Adult nudity requires the user to have enabled Adult content in Settings.', {
    prompt: str('Detailed visual description'), aspect_ratio: str('Such as 1:1, 16:9, 9:16, 4:5'), count: { type: 'integer', minimum: 1, maximum: 4 }, quality, model: modelArg,
    adult: { type: 'boolean', description: 'Set true for adult nudity or explicit sexual content when the user has enabled Adult content in Settings. The prompt is also checked automatically.' },
  }, ['prompt']),
  fn('edit_image', 'Edit an image or combine several with an instruction. The first image is the base. Adult edits require the user to have enabled Adult content in Settings.', {
    images: { type: 'array', items: { type: 'string' }, description: 'File handles such as img_1' }, prompt: str('The change to make'), aspect_ratio: { type: 'string' }, quality, model: modelArg,
    adult: { type: 'boolean', description: 'Set true for adult nudity or explicit sexual content when the user has enabled Adult content in Settings. The prompt and source files are also checked automatically.' },
  }, ['images', 'prompt']),
  fn('process_image', 'Upscale an image or remove its background.', {
    image: str('File handle'), operation: { type: 'string', enum: ['upscale', 'remove_background'] }, scale: { type: 'integer', enum: [2, 4] },
  }, ['image', 'operation']),
  fn('generate_video', 'Generate a short video from text, animate a first frame, transition between frames, or use compatible reference images. Takes minutes; the user may be asked to approve the price. Adult content requires the user to have enabled it in Settings.', {
    prompt: str('Scene, motion and camera'), image: str('Handle of the starting frame'), end_image: str('Handle of the last frame, for a transition between two images'), reference_images: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 9, description: 'Ordered image handles for a reference-to-video model; not first/last frames.' },
    duration_seconds: { type: 'number' }, aspect_ratio: { type: 'string' }, audio: { type: 'boolean' }, quality, model: modelArg,
    adult: { type: 'boolean', description: 'Set true for adult nudity or explicit sexual content when the user has enabled Adult content in Settings.' },
  }, ['prompt']),
  fn('generate_music', 'Generate a song, instrumental track or sound effect.', {
    prompt: str('Genre, mood, instruments, tempo (at least 10 characters)'), kind: { type: 'string', enum: ['music', 'sound_effect'] }, lyrics: str('Lyrics with [Verse] and [Chorus] markers'), instrumental: { type: 'boolean' }, duration_seconds: { type: 'number' }, quality, model: modelArg,
  }, ['prompt']),
  fn('text_to_speech', 'Turn text into spoken audio.', {
    text: str('Text to speak'), voice: str('Voice name. list_models with type tts shows the options.'), style: str('Delivery direction, on models that support it'), quality, model: modelArg,
  }, ['text']),
  fn('transcribe_audio', 'Transcribe speech from an audio or video file.', { file: str('File handle') }, ['file']),
  fn('analyze_media', 'Look at images or a video and answer a question about them. Use it to check generated work, or to understand a YouTube link.', {
    files: { type: 'array', items: { type: 'string' }, description: 'File handles' }, youtube_url: { type: 'string' }, question: { type: 'string' },
  }, ['question']),
  fn('read_file', 'Read the text of an attached document, or the source of an artifact.', { file: str('File handle'), offset: { type: 'integer' } }, ['file']),
  fn('create_artifact', 'Create a standalone deliverable that appears in the chat and can be shared: a web page, app, game, chart, document, SVG, code file or CSV. Use it for anything the user would keep or open, not for short answers. HTML must be one self-contained file (inline CSS and JS; CDN scripts allowed), responsive, and must not use localStorage. Embed generated media with URLs of the form vgpt://img_1.', {
    title: { type: 'string' }, type: { type: 'string', enum: ['html', 'markdown', 'svg', 'code', 'csv'] }, language: str('Language, for type code'), content: str('The complete content'),
  }, ['title', 'type', 'content']),
  fn('edit_artifact', 'Change an existing artifact by exact find and replace. Cheaper and safer than recreating it.', {
    artifact: str('Handle such as art_1'), edits: { type: 'array', items: { type: 'object', properties: { find: str('Exact text that occurs once'), replace: { type: 'string' } }, required: ['find', 'replace'] } },
  }, ['artifact', 'edits']),
  fn('list_models', 'List live Venice models for a job with prices, constraints and workflow compatibility. Use query or offset to narrow large catalogs.', { type: { type: 'string', enum: ['text', 'image', 'inpaint', 'video', 'music', 'tts', 'asr', 'embedding', 'decision', 'upscale'] }, query: str('Optional model ID or name substring'), offset: { type: 'integer', minimum: 0 } }, ['type']),
];
const TASKS = DEFS.find(d => d.function.name === 'delegate').function.parameters.properties.tasks;
const MAX_TEAM = 8;
const SWARM_DELEGATE = fn('delegate', `Send out a swarm of up to ${MAX_TEAM} agents at once. They run in parallel on different models, can search the web, read pages and read files, and share what they find with each other as they go. Give each one a distinct angle and complete instructions, since it cannot see this conversation. Call it again for another wave.`, { tasks: { ...TASKS, maxItems: MAX_TEAM } }, ['tasks']);
const SHARE = fn('share_finding', 'Tell the rest of the swarm something that changes their work: a key fact with its source, a dead end, or a contradiction. One or two sentences. Free.', { finding: str('What the others should know') }, ['finding']);
// Tool groups the user can switch off.
const GROUPS = { web: new Set(['web_search', 'read_url', 'x_search']), media: new Set(['generate_image', 'edit_image', 'process_image', 'generate_video', 'generate_music', 'text_to_speech']) };
const allowed = (tool, s) => !Object.keys(GROUPS).some(g => s.off?.includes(g) && GROUPS[g].has(tool));
const toolsFor = (s) => DEFS.filter(d => allowed(d.function.name, s)).map(d => (s.swarm && d.function.name === 'delegate' ? SWARM_DELEGATE : d));
const HAS_QUALITY = new Set(DEFS.filter(d => d.function.parameters.properties.quality).map(d => d.function.name));
const FREE = new Set(['update_plan']);
const SUBAGENT_TOOLS = new Set(['web_search', 'read_url', 'x_search', 'read_file']);

// ── helpers ───────────────────────────────────────────────────────────────────
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…[${s.length - n} more characters]` : s);
const page = (s, offset = 0, n = 14_000) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  const part = s.slice(from, from + n);
  const left = s.length - from - part.length;
  return part + (left > 0 ? `\n\n[${left} more characters; continue with offset ${from + n}]` : '');
};
const ratioValue = (r) => { const [w, h] = String(r).split(':').map(Number); return w && h ? w / h : null; };
function nearestRatio(want, options, fallback) {
  if (!options?.length) return undefined;
  if (options.includes(want)) return want;
  const v = ratioValue(want);
  const real = options.filter(ratioValue);
  if (v && real.length) return real.reduce((a, b) => (Math.abs(Math.log(ratioValue(b) / v)) < Math.abs(Math.log(ratioValue(a) / v)) ? b : a));
  return options.includes(fallback) ? fallback : options[0];
}
const nearestNumber = (want, options) => options.reduce((a, b) => (Math.abs(parseFloat(b) - want) < Math.abs(parseFloat(a) - want) ? b : a));
const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null));

const PREFIX = { image: 'img', video: 'vid', audio: 'aud', doc: 'doc', artifact: 'art' };
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/opus': 'opus', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'audio/flac': 'flac' };

function nextHandle(ctx, kind) {
  const p = PREFIX[kind];
  let n = 0;
  for (const h of ctx.files.keys()) { const m = h.match(/^([a-z]+)_(\d+)$/); if (m && m[1] === p) n = Math.max(n, +m[2]); }
  return `${p}_${n + 1}`;
}
async function saveFile(ctx, kind, buffer, mime, extra = {}) {
  const handle = nextHandle(ctx, kind);
  ctx.files.set(handle, { handle, kind, pending: true }); // reserve it: tools run in parallel
  try {
    const meta = await ctx.store.put(buffer, { mime, name: `${handle}.${EXT[mime] || 'bin'}` });
    const rec = { handle, kind, id: meta.id, mime, name: meta.name, size: meta.size, ...extra };
    ctx.files.set(handle, rec);
    return rec;
  } catch (e) { ctx.files.delete(handle); throw e; }
}
function getFile(ctx, handle, kinds) {
  const key = String(handle || '').replace(/^vgpt:\/\//, '').trim();
  const f = ctx.files.get(key);
  if (!f || f.pending) throw new Error(`No file called "${key}". Available: ${[...ctx.files.values()].filter(x => !x.pending).map(x => x.handle).join(', ') || 'none'}`);
  if (kinds && !kinds.includes(f.kind)) throw new Error(`${key} is ${f.kind === 'image' ? 'an' : 'a'} ${f.kind}, but this needs ${kinds.join(' or ')}`);
  return f;
}
async function bytes(ctx, f) {
  const b = await ctx.store.read(f.id);
  if (!b) throw new Error(`${f.handle} is no longer available on the server. Ask the user to attach it again.`);
  return b;
}
const dataUrl = async (ctx, f) => `data:${f.mime};base64,${(await bytes(ctx, f)).toString('base64')}`;

function resolveModel(ctx, id, type, pick) {
  const m = id ? ctx.models.find(x => x.id === id && x.type === type && !excluded(x) && !spec(x).offline) : pick();
  if (!m) throw new Error(id ? `Model ${id} is not available for ${type}; use list_models to see available IDs.` : `No compatible ${type} model is available with the current settings and Venice key.`);
  if (ctx.settings.privateOnly && spec(m).privacy !== 'private') throw new Error(`${name(m)} is not a private model. Change the model or the privacy setting.`);
  ctx.selected = m;
  return m;
}
function requireReferenceRights(ctx, files) {
  if (files.length && ctx.settings.referenceRights !== true) {
    throw new Error('Reference-media permission has not been confirmed. In Settings → Media & likeness, confirm you have the necessary rights and consent before using an image as a generation reference.');
  }
}
// Adult requests need the user's explicit 18+ attestation in Settings. The
// check happens before any paid provider request; the flag and file lineage
// catch prompts without obvious keywords.
function wantsAdult(args = {}, files = []) {
  return args.adult === true || adultIntent(args.prompt) || files.some(f => f?.adult === true);
}
function requireAdultConsent(ctx, adult) {
  if (!adult) return false;
  if (ctx.settings?.adultContent !== true) {
    throw new Error('Adult content is turned off, so nothing was sent to Venice. Ask the user to open Settings → Adult content, confirm they are 18 or older and consent to generating adult content, then ask again.');
  }
  ctx.adult = true;
  return true;
}
function allowsReferenceSubject(m, subject) {
  // Public Seedance basic variants do not accept person-bearing media, including first frames.
  return !/^seedance-2-(0|5).*\-basic$/.test(m.id) || subject === 'non-person';
}
function refCompatible(m, count, referenceSubject) {
  const ref = referenceVideoSpec(m);
  return !!ref && count <= ref.max &&
    allowsReferenceSubject(m, referenceSubject) && (!ref.nonPersonOnly || referenceSubject === 'non-person') &&
    (!ref.sceneOnly || referenceSubject === 'non-person');
}
function imagePrice(m, res, q) {
  const p = spec(m).pricing || {};
  return p.quality?.[res]?.[q]?.usd ?? p.quality?.['1K']?.[q]?.usd ?? p.resolutions?.[res]?.usd ?? p.generation?.usd ?? p.inpaint?.usd ?? 0;
}

// ── executors ─────────────────────────────────────────────────────────────────
const X = {};

X.update_plan = async ({ steps }, ctx) => {
  if (!Array.isArray(steps)) throw new Error('steps must be a list');
  ctx.setPlan(steps.slice(0, 20).map(s => ({ title: String(s.title || '').slice(0, 140), status: ['pending', 'active', 'done'].includes(s.status) ? s.status : 'pending' })));
  return { text: 'Plan updated.' };
};

X.web_search = async ({ query, limit = 8 }, ctx) => {
  const q = String(query || '').slice(0, 400);
  if (!q.trim()) throw new Error('query is empty');
  const run = (search_provider) => ctx.venice.json('/augment/search', { query: q, limit: Math.min(20, Math.max(1, Math.round(limit) || 8)), search_provider });
  let r;
  await ctx.gate({ label: 'Search the web', cost: 0.01 });
  try { r = await run('exa'); } catch (e) { if (e.status === 401 || e.status === 402) throw e; r = await run('brave'); }
  ctx.spend(0.01);
  const results = r.results || [];
  if (!results.length) return { text: 'No results. Try different wording.', sources: [] };
  return {
    text: results.map((x, i) => `[${i + 1}] ${x.title}\n${x.url}${x.date ? `\n${x.date}` : ''}\n${clip(x.content || '', 900)}`).join('\n\n'),
    sources: results.map(x => ({ title: x.title, url: x.url })),
  };
};

X.read_url = async ({ url, offset }, ctx) => {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('url must start with http:// or https://');
  let content = ctx.pages.get(url);
  if (!content) {
    await ctx.gate({ label: 'Read a web page', cost: 0.01 });
    const r = await ctx.venice.json('/augment/scrape', { url }, { timeoutMs: 60_000, retries: 1 });
    ctx.spend(0.01);
    content = r.content || '';
    ctx.pages.set(url, content);
  }
  if (!content.trim()) throw new Error('The page had no readable text');
  return { text: page(content, offset), sources: [{ title: (content.match(/^#\s+(.+)$/m) || [])[1] || url, url }] };
};

X.x_search = async ({ query }, ctx) => {
  const m = pickText(ctx.models, 'xsearch', { privateOnly: ctx.settings.privateOnly });
  if (!m) throw new Error('No model with X search is available. Use web_search instead.');
  const out = await ctx.chat(m, {
    model: m.id, max_completion_tokens: 2500,
    messages: [{ role: 'system', content: 'Search X and report what you find: main points, notable posts with their authors and links, and dates. Be concise and factual.' }, { role: 'user', content: String(query) }],
    venice_parameters: { enable_x_search: true, include_venice_system_prompt: false },
  });
  ctx.spendChat(out, m);
  return { text: out.content || 'Nothing found.', model: name(m) };
};

X.delegate = (args, ctx) => ctx.delegate(args);

X.generate_image = async (a, ctx) => {
  const adult = wantsAdult(a);
  requireAdultConsent(ctx, adult);
  const q = a.quality || 'standard';
  const m = resolveModel(ctx, a.model, 'image', () => pickMedia(ctx.models, 'image', { quality: q, privateOnly: ctx.settings.privateOnly, adult }));
  ctx.progress?.(null, null, { model: name(m), modelId: m.id });
  const c = cons(m);
  const count = Math.min(4, Math.max(1, Math.round(a.count) || 1));
  const safe = adult ? false : ctx.settings.safeMode !== false;
  const body = { model: m.id, prompt: clipPrompt(a.prompt, c.promptCharacterLimit), format: 'webp', safe_mode: safe };
  let res;
  if (c.aspectRatios?.length) {
    body.aspect_ratio = nearestRatio(a.aspect_ratio || c.defaultAspectRatio || '1:1', c.aspectRatios, c.defaultAspectRatio);
    if (c.resolutions?.length) {
      res = q === 'best' && c.resolutions.includes('2K') ? '2K' : (c.defaultResolution || c.resolutions[0]);
      body.resolution = res;
    }
  } else {
    const r = ratioValue(a.aspect_ratio) || 1, div = c.widthHeightDivisor || 8;
    const snap = (v) => Math.min(1280, Math.max(256, Math.round(v / div) * div));
    [body.width, body.height] = r >= 1 ? [snap(1280), snap(1280 / r)] : [snap(1280 * r), snap(1280)];
    if (r === 1) body.width = body.height = 1024;
  }
  if (c.qualities?.length) body.quality = q === 'best' ? c.qualities[c.qualities.length - 1] : q === 'draft' ? c.qualities[0] : (c.defaultQuality || c.qualities[0]);
  if (count > 1) body.variants = count;
  Object.assign(body, drop(a.params || {}), { model: m.id, safe_mode: safe });
  const price = imagePrice(m, body.resolution, body.quality) * (body.variants || 1);
  await ctx.gate({ label: `Generate ${body.variants > 1 ? `${body.variants} images` : 'an image'} with ${name(m)}`, cost: price, always: !price });
  ctx.mediaStage = 'generate';
  const r = await ctx.venice.request('/image/generate', { body, timeoutMs: 240_000, only429: true });
  if (r.headers.get('x-venice-is-content-violation') === 'true') { const e = new Error(`Venice blocked this image under ${name(m)}’s content policy.`); e.status = 422; e.contentPolicy = true; throw e; }
  ctx.mediaStage = 'response';
  const j = await r.json();
  if (!j.images?.length) throw new Error('Venice returned no image');
  ctx.spend(price);
  const files = [];
  for (const b64 of j.images) {
    files.push(await saveFile(ctx, 'image', Buffer.from(b64.replace(/^data:[^,]+,/, ''), 'base64'), `image/${body.format}`, { prompt: a.prompt, model: m.id, modelName: name(m), adult: adult || undefined }));
  }
  return { text: `Created ${files.map(f => f.handle).join(', ')} with ${name(m)}. The user can already see ${files.length > 1 ? 'them' : 'it'}.`, files, model: name(m) };
};
const clipPrompt = (p, limit) => {
  const s = String(p || '').trim();
  if (!s) throw new Error('prompt is empty');
  if (limit && s.length > limit) throw new Error(`prompt is ${s.length} characters; this model allows ${limit}`);
  return s;
};

X.edit_image = async (a, ctx) => {
  const list = [].concat(a.images || a.image || []);
  if (!list.length) throw new Error('images is empty');
  const files = list.map(h => getFile(ctx, h, ['image']));
  const adult = wantsAdult(a, files);
  requireAdultConsent(ctx, adult);
  requireReferenceRights(ctx, files);
  const q = a.quality || 'standard';
  const max = (m) => (cons(m).combineImages === false ? 1 : cons(m).maxInputImages || 3);
  const m = resolveModel(ctx, a.model, 'inpaint', () => pickMedia(ctx.models, 'inpaint', { quality: q, needs: x => max(x) >= files.length, privateOnly: ctx.settings.privateOnly, adult }));
  ctx.progress?.(null, null, { model: name(m), modelId: m.id });
  const c = cons(m);
  if (files.length > max(m)) throw new Error(`${name(m)} accepts at most ${max(m)} image(s)`);
  const extra = {};
  if (a.aspect_ratio && c.aspectRatios?.length && (files.length > 1 || c.singleImageAspectRatio !== false)) extra.aspect_ratio = nearestRatio(a.aspect_ratio, c.aspectRatios, 'auto');
  if (c.resolutions?.length && q === 'best' && c.resolutions.includes('2K')) extra.resolution = '2K';
  Object.assign(extra, drop(a.params || {}));
  const surcharge = spec(m).pricing?.inputImages;
  const basePrice = imagePrice(m, extra.resolution || c.defaultResolution, extra.quality || c.defaultQuality);
  const price = basePrice ? basePrice + Math.max(0, files.length - (surcharge?.included ?? files.length)) * (surcharge?.additional?.usd || 0) : 0;
  await ctx.gate({ label: `Edit an image with ${name(m)}`, cost: price, always: !price });
  const base = { ...extra, prompt: clipPrompt(a.prompt, c.promptCharacterLimit), safe_mode: adult ? false : ctx.settings.safeMode !== false };
  const urls = await Promise.all(files.map(f => dataUrl(ctx, f)));
  // Only multi-edit accepts a quality tier, even for a single image.
  ctx.mediaStage = 'edit';
  const out = files.length > 1 || extra.quality
    ? await ctx.venice.binary('/image/multi-edit', { ...base, modelId: m.id, images: urls })
    : await ctx.venice.binary('/image/edit', { ...base, model: m.id, image: urls[0] });
  if (out.headers?.get('x-venice-is-content-violation') === 'true') { const e = new Error(`Venice blocked this edit under ${name(m)}’s content policy.`); e.status = 422; e.contentPolicy = true; throw e; }
  ctx.spend(price);
  ctx.mediaStage = 'response';
  const f = await saveFile(ctx, 'image', out.buffer, out.mime || 'image/png', { prompt: a.prompt, model: m.id, modelName: name(m), adult: adult || undefined });
  return { text: `Created ${f.handle} with ${name(m)}. The user can already see it.`, files: [f], model: name(m) };
};

X.process_image = async (a, ctx) => {
  const src = getFile(ctx, a.image, ['image']);
  const b = await bytes(ctx, src);
  let out, price, label;
  if (a.operation === 'remove_background') {
    price = 0.03; label = 'Background removed';
    await ctx.gate({ label, cost: price });
    out = await ctx.venice.binary('/image/background-remove', { image: `data:${src.mime};base64,${b.toString('base64')}` });
  } else {
    const scale = [1, 2, 3, 4].includes(+a.scale) ? +a.scale : 2;
    price = scale > 2 ? 0.08 : 0.02; label = `Upscaled ${scale}×`;
    await ctx.gate({ label, cost: price });
    out = await ctx.venice.binary('/image/upscale', { image: b.toString('base64'), scale, ...drop(a.params || {}) });
  }
  ctx.spend(price);
  const f = await saveFile(ctx, 'image', out.buffer, out.mime || 'image/png', { prompt: label, modelName: label });
  return { text: `${label}: ${f.handle}. The user can already see it.`, files: [f] };
};

// Venice video skill: quote exactly the scalar settings that will be queued.
// No prompt, user file or consent data goes into price discovery.
const pixels = r => (/k$/i.test(r) ? parseFloat(r) * 540 : parseFloat(r)) || Infinity;
function videoOptions(m, a, direct) {
  const c = cons(m), durations = (c.durations || []).filter(d => /^\d/.test(d));
  const out = { model: m.id };
  if (durations.length) out.duration = nearestNumber(Number(a.duration_seconds) || 5, durations);
  if (c.aspect_ratios?.length) out.aspect_ratio = nearestRatio(a.aspect_ratio || '16:9', c.aspect_ratios);
  if (c.resolutions?.length) {
    const target = direct ? ({ draft:480, best:1080 }[a.quality] || 720) : 0;
    out.resolution = c.resolutions.reduce((x,y) => Math.abs(pixels(y)-target) < Math.abs(pixels(x)-target) ? y : x);
  }
  if (c.audio_configurable) out.audio = direct ? a.audio !== false : a.audio === true;
  if (direct) {
    const params = drop(a.params || {});
    for (const k of Object.keys(params)) if (['model','prompt','safe_mode'].includes(k) || /url|reference|elements|consents/.test(k)) delete params[k];
    Object.assign(out, params);
  }
  return out;
}
async function quoteVideo(ctx, options) {
  const { model, duration, aspect_ratio, resolution, audio, hdr } = options;
  const body = drop({ model, duration, aspect_ratio, resolution, audio, hdr });
  const key = JSON.stringify(body);
  // Only coalesce concurrent lookups within this run. Never reuse a stale price.
  let pending = ctx.videoQuotes?.get(key);
  if (!pending) {
    pending = ctx.venice.json('/video/quote', body, { retries: 0, timeoutMs: 5000 })
      .finally(() => ctx.videoQuotes?.delete(key));
    ctx.videoQuotes?.set(key, pending);
  }
  const r = await pending;
  const price = Number(r.quote);
  return Number.isFinite(price) && price > 0 ? price : 0;
}
async function chooseVideo(ctx, a, preferred, needs) {
  const auto = !ctx.direct && !a.model;
  const profile = require('./evolution').profile(ctx.models);
  const eligible = auto ? ctx.models.filter(m => m.type === 'video' && usable(m, profile?.data.settings.beta) &&
    (!profile || profile.data.seen[m.id]?.enabled) && (!ctx.settings.privateOnly || spec(m).privacy === 'private') &&
    videoKind(m) === videoKind(preferred) && (!needs || needs(m)) &&
    String(a.prompt || '').trim().length <= (cons(m).prompt_character_limit || 2500)) : [preferred];
  const withAudio = a.audio === true && auto ? eligible.filter(m => cons(m).audio_configurable || cons(m).audio === true) : [];
  const candidates = (withAudio.length ? withAudio : eligible).map(m => {
    const options = videoOptions(m, a, ctx.direct);
    const delta = a.duration_seconds ? Math.abs(parseFloat(options.duration) - a.duration_seconds) : 0;
    const aspect = a.aspect_ratio && a.aspect_ratio !== options.aspect_ratio ? 1 : 0;
    return { m, options, delta: Number.isFinite(delta) ? delta : Infinity, aspect };
  });
  if (!candidates.length) throw new Error('No compatible video model accepts this prompt length.');
  const closest = Math.min(...candidates.map(v => v.delta));
  const tier = candidates.filter(v => v.delta === closest);
  const fit = Math.min(...tier.map(v => v.aspect));
  const choices = tier.filter(v => v.aspect === fit);
  ctx.mediaStage = 'quote';
  let cursor = 0, fatal;
  const deadline = Date.now() + 5000;
  async function worker() {
    while (!fatal && cursor < choices.length && Date.now() < deadline) {
      const row = choices[cursor++];
      try { row.price = await quoteVideo(ctx, row.options); }
      catch (e) {
        if ([401,402,403,409,422].includes(e.status) || e.contentPolicy || /consent|content policy|moderation/i.test(e.message)) {
          fatal = e; ctx.selected = row.m;
        } else if ([400,404].includes(e.status)) row.error = e;
        else row.price = 0;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, choices.length) }, worker));
  if (fatal) throw fatal;
  const valid = choices.slice(0,cursor).filter(v => !v.error);
  if (!valid.length) { ctx.selected = choices[0].m; throw choices[0].error; }
  // Equal quotes prefer lower resolution, then the existing learned ranking.
  const selected = valid.sort((x,y) => (x.price || Infinity) - (y.price || Infinity) ||
    pixels(x.options.resolution) - pixels(y.options.resolution) ||
    Number(y.m === preferred) - Number(x.m === preferred))[0];
  const { m, options, price } = selected;
  const compared = valid.filter(v => v.price > 0).length;
  const why = [videoKind(m), options.duration, options.resolution, options.aspect_ratio,
    a.duration_seconds && parseFloat(options.duration) !== Number(a.duration_seconds) && 'requested ' + a.duration_seconds + 's',
    a.aspect_ratio && options.aspect_ratio !== a.aspect_ratio && 'requested ' + a.aspect_ratio,
    options.audio === false ? 'audio off' : options.audio ? 'audio on' : '',
    !price ? 'price unavailable' : !auto ? 'selected model' : compared === 1 ? 'one compatible quote' : 'lowest of ' + compared + ' compatible quotes'].filter(Boolean).join(' · ');
  ctx.videoDecision = { ...drop({ duration: options.duration, resolution: options.resolution, aspect_ratio: options.aspect_ratio, audio: options.audio }), quote: price || null, compared, candidates: choices.length, why };
  ctx.selected = m;
  return selected;
}

async function resumeVideo(a, ctx, job) {
  const m = ctx.models.find(x => x.id === job.model && x.type === 'video' && usable(x)) || { id: job.model, model_spec: { name: job.modelName || job.model } };
  ctx.selected = m; ctx.videoDecision = job.decision; ctx.adult = job.adult === true || undefined; ctx.mediaStage = 'queued';
  ctx.progress?.(null, 'Resuming', { model: job.modelName || name(m), modelId: job.model });
  if (job.done && job.file) {
    if (!ctx.files.has(job.file.handle)) ctx.files.set(job.file.handle, job.file);
    ctx.mediaStage = 'response';
    return { text: job.text || `Created ${job.file.handle} with ${job.modelName || name(m)}. The user can already see it.`, files: [job.file], model: job.modelName || name(m) };
  }
  const out = await ctx.venice.pollJob('video', { model: job.model, queueId: job.queueId, downloadUrl: job.downloadUrl }, p => ctx.progress?.(p));
  const f = await saveFile(ctx, 'video', out.buffer, out.mime?.startsWith('video/') ? out.mime : 'video/mp4', { prompt: a.prompt || job.args?.prompt, model: job.model, modelName: job.modelName || name(m), adult: job.adult || undefined });
  await ctx.venice.json('/video/complete', { model: job.model, queue_id: job.queueId }, { retries: 0, timeoutMs: 10000 }).catch(() => {});
  const meta = [job.duration, job.resolution].filter(Boolean).join(', ');
  const text = `Created ${f.handle}${meta ? ` (${meta})` : ''} with ${job.modelName || name(m)}. The user can already see it.`;
  await ctx.jobUpdate?.({ done: true, file: f, text, model: job.model, modelName: job.modelName || name(m) });
  return { text, files: [f], model: job.modelName || name(m) };
}

X.generate_video = async (a, ctx) => {
  if (ctx.resumeJob) return resumeVideo(a, ctx, ctx.resumeJob);
  const start = a.image && getFile(ctx, a.image, ['image']);
  const end = a.end_image && getFile(ctx, a.end_image, ['image']);
  const refs = Array.isArray(a.reference_images) ? a.reference_images.map(h => getFile(ctx, h, ['image'])) : [];
  if (end && !start) throw new Error('end_image needs image as well');
  if (refs.length && (start || end)) throw new Error('Choose reference images or first/last frames, not both.');
  const adult = wantsAdult(a, [start, end, ...refs].filter(Boolean));
  requireAdultConsent(ctx, adult);
  requireReferenceRights(ctx, [start, end, ...refs].filter(Boolean));
  const q = a.quality || 'standard';
  const needs = refs.length ? x => refCompatible(x, refs.length, ctx.settings.referenceSubject) : start ? x => allowsReferenceSubject(x, ctx.settings.referenceSubject) : undefined;
  let m = resolveModel(ctx, a.model, 'video', () => pickMedia(ctx.models, 'video', {
    quality: q, fromImage: !!start, transition: !!end, reference: !!refs.length, privateOnly: ctx.settings.privateOnly,
    needs,
  }));
  const kind = videoKind(m);
  if (!start && ['image-to-video', 'transition'].includes(kind)) throw new Error(`${name(m)} needs a starting image.`);
  if (kind === 'transition' && !end) throw new Error(`${name(m)} needs both start and end frames.`);
  if (start && !allowsReferenceSubject(m, ctx.settings.referenceSubject)) throw new Error(`${name(m)} does not support person-bearing or unclassified reference media under its public API policy.`);
  if (start && !['image-to-video', 'transition'].includes(kind)) throw new Error(`${name(m)} does not accept a first frame in this workflow.`);
  if (refs.length && (kind !== 'reference' || !refCompatible(m, refs.length, ctx.settings.referenceSubject))) throw new Error(`${name(m)} does not support these references with the current settings. Check its reference schema, count, and person-bearing media policy.`);
  if (kind === 'reference' && !refs.length) throw new Error(`${name(m)} requires reference images.`);
  if (kind === 'special') throw new Error(`${name(m)} has a specialized input schema; use Classic Studio for this workflow.`);
  clipPrompt(a.prompt);
  const decision = await chooseVideo(ctx, a, m, needs);
  m = decision.m;
  ctx.progress?.(null, null, { model: name(m), modelId: m.id });
  const ref = referenceVideoSpec(m), price = decision.price;
  const body = { ...decision.options, prompt: clipPrompt(a.prompt, cons(m).prompt_character_limit || 2500) };
  ctx.mediaStage = 'beforeQueue';
  await ctx.gate({ label: `Generate a ${body.duration || ''} video with ${name(m)}`.replace('  ', ' '), cost: price, always: !price });

  if (start) body.image_url = await dataUrl(ctx, start);
  if (end) body.end_image_url = await dataUrl(ctx, end);
  if (refs.length) body[ref.field] = await Promise.all(refs.map(f => dataUrl(ctx, f)));
  await ctx.beforeQueue?.();
  let queued;
  ctx.mediaStage = 'queue';
  try { queued = await ctx.venice.json('/video/queue', body, { only429: true, timeoutMs: 180_000 }); } catch (e) {
    if (e.status === 409 && /consent/i.test(e.message)) { const err = new Error('Venice requires its own consent step for this model. Follow the provider’s consent flow; vGPT cannot attest on your behalf.'); err.status = 409; err.contentPolicy = true; throw err; }
    throw e;
  }
  ctx.spend(price);
  ctx.mediaStage = 'queued';
  const jobArgs = drop({ prompt: a.prompt, image: a.image, end_image: a.end_image, reference_images: a.reference_images, duration_seconds: a.duration_seconds, aspect_ratio: a.aspect_ratio, audio: a.audio, quality: a.quality, model: a.model, adult: a.adult });
  await ctx.jobQueued?.({
    tool: 'generate_video', model: m.id, modelName: name(m), queueId: queued.queue_id, downloadUrl: queued.download_url,
    price, adult: adult || undefined, decision: ctx.videoDecision, args: jobArgs, duration: body.duration, resolution: body.resolution, startedAt: Date.now(),
  });
  const out = await ctx.venice.pollJob('video', { model: m.id, queueId: queued.queue_id, downloadUrl: queued.download_url }, p => ctx.progress?.(p));
  const f = await saveFile(ctx, 'video', out.buffer, out.mime?.startsWith('video/') ? out.mime : 'video/mp4', { prompt: a.prompt, model: m.id, modelName: name(m), adult: adult || undefined });
  // Clean up the provider copy only after saving the local file.
  await ctx.venice.json('/video/complete', { model: m.id, queue_id: queued.queue_id }, { retries: 0, timeoutMs: 10000 }).catch(() => {});
  const text = `Created ${f.handle} (${[body.duration, body.resolution].filter(Boolean).join(', ')}) with ${name(m)}. The user can already see it.`;
  await ctx.jobUpdate?.({ done: true, file: f, text, model: m.id, modelName: name(m) });
  return { text, files: [f], model: name(m) };
};

X.generate_music = async (a, ctx) => {
  const sfx = a.kind === 'sound_effect';
  const q = a.quality || 'standard';
  const m = resolveModel(ctx, a.model, 'music', () => pickMedia(ctx.models, sfx ? 'sfx' : 'music', {
    quality: q, privateOnly: ctx.settings.privateOnly,
    needs: x => (!a.lyrics || spec(x).supports_lyrics) && (!!a.lyrics || !spec(x).lyrics_required) && (!a.instrumental || spec(x).supports_force_instrumental || !spec(x).supports_lyrics),
  }));
  const s = spec(m);
  const body = { model: m.id, prompt: clipPrompt(a.prompt, s.prompt_character_limit) };
  if (s.min_prompt_length && body.prompt.length < s.min_prompt_length) throw new Error(`prompt must be at least ${s.min_prompt_length} characters`);
  if (a.instrumental && s.supports_force_instrumental) body.force_instrumental = true;
  if (!body.force_instrumental && s.supports_lyrics) {
    if (a.lyrics) body.lyrics_prompt = String(a.lyrics).slice(0, s.lyrics_character_limit || 4096);
    else if (s.supports_lyrics_optimizer) body.lyrics_optimizer = true;
    else if (s.lyrics_required) throw new Error(`${name(m)} needs lyrics`);
    else if (/^minimax/.test(m.id) && s.supports_force_instrumental) body.force_instrumental = true; // it rejects a bare prompt
  }
  const want = Number(a.duration_seconds) || s.default_duration || (sfx ? 5 : 60);
  if (s.duration_options?.length) body.duration_seconds = Number(nearestNumber(want, s.duration_options));
  else if (s.min_duration && s.max_duration) body.duration_seconds = Math.round(Math.min(s.max_duration, Math.max(s.min_duration, want)));
  Object.assign(body, drop(a.params || {}));

  let price = 0;
  try {
    price = Number((await ctx.venice.json('/audio/quote', drop({ model: m.id, duration_seconds: body.duration_seconds, character_count: s.pricing?.per_thousand_characters ? body.prompt.length : undefined }))).quote) || 0;
  } catch (e) { if ([401, 402].includes(e.status)) throw e; }
  await ctx.gate({ label: `Generate ${sfx ? 'a sound effect' : 'music'} with ${name(m)}`, cost: price, always: !price });
  await ctx.beforeQueue?.();
  const job = await ctx.venice.json('/audio/queue', body, { only429: true, timeoutMs: 180_000 });
  ctx.spend(price);
  const out = await ctx.venice.pollJob('audio', { model: m.id, queueId: job.queue_id }, p => ctx.progress(p));
  const f = await saveFile(ctx, 'audio', out.buffer, out.mime?.startsWith('audio/') ? out.mime : 'audio/mpeg', { prompt: a.prompt, model: m.id, modelName: name(m) });
  return { text: `Created ${f.handle} with ${name(m)}. The user can already play it.`, files: [f], model: name(m) };
};

function splitSpeech(text, max = 3800) {
  const out = []; let cur = '';
  for (const bit of text.match(/[^.!?\n]+[.!?\n]*\s*|[.!?\n]+\s*/g) || [text]) {
    for (let i = 0; i < bit.length; i += max) {
      const s = bit.slice(i, i + max);
      if (cur.length + s.length > max) { if (cur.trim()) out.push(cur); cur = ''; }
      cur += s;
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}
X.text_to_speech = async (a, ctx) => {
  const text = String(a.text || '').trim();
  if (!text) throw new Error('text is empty');
  const m = resolveModel(ctx, a.model, 'tts', () => pickMedia(ctx.models, 'tts', {
    quality: a.quality || 'standard', privateOnly: ctx.settings.privateOnly,
    needs: a.voice ? (x => (spec(x).voices || []).includes(a.voice) || spec(x).supports_custom_voice_id) : undefined,
  }));
  const s = spec(m);
  const formats = s.supported_formats || ['mp3'];
  const body = { model: m.id, response_format: formats.includes('mp3') ? 'mp3' : (s.default_format || formats[0]) };
  if (a.voice && ((s.voices || []).includes(a.voice) || s.supports_custom_voice_id || /^vv_/.test(a.voice))) body.voice = a.voice;
  if (a.style && /qwen3|gemini/.test(m.id)) body.prompt = String(a.style).slice(0, 500);
  Object.assign(body, drop(a.params || {}));
  const parts = splitSpeech(text);
  if (parts.length > 1 && body.response_format !== 'mp3') throw new Error(`${name(m)} takes up to 4,000 characters at a time. Shorten the text or use a model with mp3 output.`);
  if (text.length > 40_000) throw new Error('text is limited to 40,000 characters');
  const price = ((s.pricing?.input?.usd || 0) * text.length) / 1e6;
  await ctx.gate({ label: `Narrate ${text.length.toLocaleString('en')} characters with ${name(m)}`, cost: price, always: !price });
  const bufs = []; let mime = 'audio/mpeg';
  for (let i = 0; i < parts.length; i++) {
    const out = await ctx.venice.binary('/audio/speech', { ...body, input: parts[i] });
    bufs.push(out.buffer); mime = out.mime || mime;
    ctx.spend(((s.pricing?.input?.usd || 0) * parts[i].length) / 1e6);
    if (parts.length > 1) ctx.progress((i + 1) / parts.length);
  }
  const f = await saveFile(ctx, 'audio', Buffer.concat(bufs), mime, { prompt: clip(text, 160), model: m.id, modelName: name(m) });
  return { text: `Created ${f.handle} with ${name(m)}${body.voice ? `, voice ${body.voice}` : ''}. The user can already play it.`, files: [f], model: name(m) };
};

X.transcribe_audio = async (a, ctx) => {
  const f = getFile(ctx, a.file, ['audio', 'video']);
  const m = resolveModel(ctx, a.model, 'asr', () => pickMedia(ctx.models, 'asr', { privateOnly: ctx.settings.privateOnly }));
  const buf = await bytes(ctx, f);
  if (buf.length > 25 * 1024 * 1024) throw new Error('Transcription accepts files up to 25 MB');
  const form = new FormData();
  form.append('file', new Blob([buf], { type: f.mime }), f.name || 'audio.mp3');
  form.append('model', m.id); form.append('response_format', 'json');
  for (const [k, v] of Object.entries(drop(a.params || {}))) form.append(k, String(v));
  await ctx.gate({ label: 'Transcribe audio with ' + name(m), always: true });
  const r = await (await ctx.venice.request('/audio/transcriptions', { form, timeoutMs: 300_000, only429: true })).json();
  ctx.spend((spec(m).pricing?.per_audio_second?.usd || 0) * (r.duration || 0));
  if (!r.text) throw new Error('No speech was found');
  return { text: clip(r.text, 60_000), model: name(m) };
};

X.analyze_media = async (a, ctx) => {
  const files = (a.files || []).map(h => getFile(ctx, h, ['image', 'video']));
  if (!files.length && !a.youtube_url) throw new Error('Give at least one file handle, or a youtube_url');
  const video = !!a.youtube_url || files.some(f => f.kind === 'video');
  const m = pickText(ctx.models, 'vision', { needVision: true, needVideo: video, privateOnly: ctx.settings.privateOnly });
  if (!m) throw new Error('No model that can see this kind of media is available');
  const content = [{ type: 'text', text: String(a.question) }];
  for (const f of files.slice(0, 6)) {
    const url = await dataUrl(ctx, f);
    if (url.length > 33e6) throw new Error(`${f.handle} is too large to analyse`);
    content.push(f.kind === 'video' ? { type: 'video_url', video_url: { url } } : { type: 'image_url', image_url: { url } });
  }
  if (a.youtube_url) content.push({ type: 'video_url', video_url: { url: a.youtube_url } });
  const quick = (caps(m).reasoningEffortOptions || []).includes('low') ? { reasoning_effort: 'low' } : {};
  const out = await ctx.chat(m, { model: m.id, ...quick, max_completion_tokens: 3000, messages: [{ role: 'user', content }], venice_parameters: { include_venice_system_prompt: false } });
  ctx.spendChat(out, m);
  return { text: out.content || 'The model gave no answer.', model: name(m) };
};

const TEXTUAL = /^(text\/|application\/(json|xml|javascript|x-yaml|yaml|csv))|svg/;
async function fileText(ctx, f) {
  if (ctx.pages.has(f.id)) return ctx.pages.get(f.id);
  const buf = await bytes(ctx, f);
  let text;
  if (f.kind === 'artifact' || TEXTUAL.test(f.mime || '')) text = buf.toString('utf8');
  else {
    const form = new FormData();
    form.append('file', new Blob([buf], { type: f.mime || 'application/octet-stream' }), f.name || 'document');
    form.append('response_format', 'json');
    await ctx.gate({ label: 'Extract document text', cost: 0.01 });
    text = (await (await ctx.venice.request('/augment/text-parser', { form, timeoutMs: 180_000 })).json()).text || '';
    ctx.spend(0.01);
  }
  ctx.pages.set(f.id, text);
  return text;
}
X.read_file = async ({ file, offset }, ctx) => {
  const f = getFile(ctx, file, ['doc', 'artifact']);
  const text = await fileText(ctx, f);
  if (!text.trim()) throw new Error('No text could be read from this file');
  return { text: page(text, offset, 24_000) };
};

const ART = { html: ['text/html', 'html'], markdown: ['text/markdown', 'md'], svg: ['image/svg+xml', 'svg'], code: ['text/plain', 'txt'], csv: ['text/csv', 'csv'] };
async function writeArtifact(ctx, handle, { title, type, language, content, version }) {
  const [mime] = ART[type];
  // Pin embedded media to concrete file ids so the artifact renders on its own.
  const refs = {}, missing = [];
  for (const [, h] of content.matchAll(/vgpt:\/\/([a-z]+_\d+)/g)) {
    const f = ctx.files.get(h);
    if (f?.id) refs[h] = f.id; else if (!missing.includes(h)) missing.push(h);
  }
  const meta = await ctx.store.put(Buffer.from(content, 'utf8'), { mime, name: title, refs });
  ctx.pages.set(meta.id, content);
  const rec = { handle, kind: 'artifact', id: meta.id, mime, name: title, title, type, language, size: meta.size, version, refs };
  ctx.files.set(handle, rec);
  return { rec, missing };
}
X.create_artifact = async (a, ctx) => {
  const type = ART[a.type] ? a.type : 'markdown';
  if (!String(a.content || '').trim()) throw new Error('content is empty');
  const handle = nextHandle(ctx, 'artifact');
  ctx.files.set(handle, { handle, kind: 'artifact', pending: true });
  try {
    const { rec, missing } = await writeArtifact(ctx, handle, { title: String(a.title || 'Untitled').slice(0, 120), type, language: a.language, content: String(a.content), version: 1 });
    return { text: `Created ${handle}. The user can already see it, so don't repeat its content.${missing.length ? ` These media handles don't exist: ${missing.join(', ')}.` : ''}`, files: [rec] };
  } catch (e) { ctx.files.delete(handle); throw e; }
};
X.edit_artifact = async ({ artifact, edits }, ctx) => {
  const f = getFile(ctx, artifact, ['artifact']);
  let text = await fileText(ctx, f);
  if (!Array.isArray(edits) || !edits.length) throw new Error('edits is empty');
  edits.forEach((e, i) => {
    const n = e.find ? text.split(e.find).length - 1 : 0;
    if (n !== 1) throw new Error(`Edit ${i + 1}: the find text occurs ${n} times; it must occur exactly once. Nothing was changed. Use read_file to see the current source.`);
    text = text.replace(e.find, () => e.replace ?? '');
  });
  const { rec, missing } = await writeArtifact(ctx, f.handle, { ...f, content: text, version: (f.version || 1) + 1 });
  return { text: `Updated ${f.handle} to version ${rec.version}. The user can already see it.${missing.length ? ` These media handles don't exist: ${missing.join(', ')}.` : ''}`, files: [rec] };
};

X.list_models = async ({ type, query, offset }, ctx) => {
  const q = String(query || '').toLowerCase();
  const rows = ctx.models.filter(m => m.type === type && !excluded(m) && !spec(m).offline && (!ctx.settings.privateOnly || spec(m).privacy === 'private') && (!q || `${m.id} ${name(m)}`.toLowerCase().includes(q))).map(m => {
    const s = spec(m), c = cons(m), p = s.pricing || {};
    const bits = [];
    if (type === 'text') bits.push(`$${p.input?.usd}/$${p.output?.usd} per 1M`, `${Math.round((s.availableContextTokens || 0) / 1000)}k ctx`, caps(m).supportsVision && 'vision');
    if (type === 'image' || type === 'inpaint') bits.push(`$${imagePrice(m, c.defaultResolution, c.defaultQuality)}`, (c.resolutions || []).join('/'), (c.aspectRatios || []).join('/'), type === 'inpaint' && `up to ${c.combineImages === false ? 1 : c.maxInputImages || 3} image(s)`);
    if (type === 'video') { const ref = referenceVideoSpec(m); bits.push(videoKind(m), (c.durations || []).join('/'), (c.resolutions || []).join('/'), ref && `reference inputs: ${ref.field}, max ${ref.max}${ref.nonPersonOnly || ref.sceneOnly ? ', non-person scenes only in vGPT' : ''}`, c.audio_configurable && 'configurable audio', c.supportsHdr && 'HDR'); }
    if (type === 'music') bits.push(s.supports_lyrics && 'lyrics', s.max_duration && `${s.max_duration}s max`);
    if (type === 'tts') bits.push(`voices: ${(s.voices || []).slice(0, 30).join(', ')}`);
    bits.push(s.privacy, s.uncensored && 'uncensored / adult-capable (provider restrictions still apply)', s.deprecation && 'retiring');
    return `${m.id} — ${name(m)}; ${bits.filter(Boolean).join('; ')}`;
  });
  return { text: page(rows.join('\n') || 'None available.', offset, 14_000) };
};

module.exports = { DEFS, GROUPS, SHARE, MAX_TEAM, HAS_QUALITY, allowed, toolsFor, FREE, SUBAGENT_TOOLS, execute: X, dataUrl, getFile, nearestRatio, splitSpeech, clip, PREFIX };

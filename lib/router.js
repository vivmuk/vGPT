// Two-level router.
//  1. routeRequest  — sizes up the user's message once per turn and picks the
//                     orchestrator tier (fast / balanced / max).
//  2. pickModel     — chooses a concrete Venice model for each job from the live
//                     catalog, so new releases are picked up and retired ids are
//                     never called.
//
// Preferences are ordered patterns, most wanted first. Anything unmatched falls
// back to Venice's own traits, then to price, so an unfamiliar catalog still works.

const E = require('./evolution');
function chatCost(out, m) {
  const cost = out.cost || {}, u = out.usage || {}, p = m?.model_spec?.pricing || {};
  const charged = [cost.usd,cost.diem].reduce((sum,v)=>sum+(Number.isFinite(+v) && +v > 0 ? +v : 0),0);
  if (charged > 0) return charged;
  const cached = Math.min(u.prompt_tokens || 0, u.prompt_tokens_details?.cached_tokens || 0);
  return (((u.prompt_tokens || 0) - cached) * (p.input?.usd || 0) +
    cached * (p.cache_input?.usd ?? p.input?.usd ?? 0) +
    (u.completion_tokens || 0) * (p.output?.usd || 0)) / 1e6;
}
const TEXT_PREFS = {
  router:   [/^z-ai-glm-5-3-flash$/, /^deepseek-v4-1-flash/, /^deepseek-v4-flash/, /flash(?!.*(uncensored|heretic))/, /mini|small|nano/],
  fast:     [/^deepseek-v4-1-flash/, /^z-ai-glm-5-3-flash$/, /^deepseek-v4-flash/, /flash/],
  balanced: [/^z-ai-glm-5-3$/, /^deepseek-v4-pro/, /^zai-org-glm-5-2$/, /^grok-4-7$/],
  max:      [/^kimi-k3$/, /^grok-4-7$/, /^claude-opus-5-5$/, /^claude-opus/, /^openai-gpt-6/],
  vision:   [/^z-ai-glm-5-3-flash$/, /^qwen-3-8-27b$/, /^kimi-k3$/, /-vl-/],
  code:     [/^deepseek-v4-pro/, /^z-ai-glm-5-3$/, /^kimi-k3$/, /coder|codex/],
  reasoning:[/^kimi-k3$/, /^deepseek-v4-pro/, /^grok-4-7$/],
  writing:  [/^kimi-k3$/, /^claude-sonnet-5/, /^z-ai-glm-5-3$/],
  research: [/^deepseek-v4-1-flash/, /^z-ai-glm-5-3-flash$/, /^deepseek-v4-flash/, /flash/],
  xsearch:  [/^grok-4-7$/, /^grok-4-3$/, /^grok/],
};
const TEXT_TRAIT = {
  balanced: 'function_calling_default', max: 'default_reasoning', vision: 'default_vision',
  code: 'default_code', reasoning: 'default_reasoning', writing: 'default', fast: 'function_calling_default', research: 'function_calling_default',
};

const MEDIA_PREFS = {
  image: {
    draft: [/^z-image-turbo$/, /flux.*(schnell|klein)/, /turbo/],
    standard: [/^qwen-image-3$/, /^nano-banana-2$/, /^seedream-v5-lite/, /^seedream/, /^flux-2/],
    best: [/^nano-banana-pro$/, /^gpt-image-2-5-sunburst$/, /^gpt-image-2/, /^seedream-v5-pro$/, /^qwen-image-3-pro$/],
  },
  inpaint: {
    draft: [/^firered-image-edit$/, /^qwen-image-3-edit$/],
    standard: [/^nano-banana-2-edit$/, /^qwen-image-3-edit$/, /^seedream-v5-lite-edit$/, /^firered/],
    best: [/^nano-banana-pro-edit$/, /^gpt-image-2.*edit$/, /^seedream-v5-pro-edit$/, /^qwen-image-3-pro-edit$/],
  },
  video: {
    draft: [/grok-imagine.*lite/, /ltx.*fast/, /wan-2.*fast/, /fast|lite|turbo|mini/, /^wan/],
    standard: [/^wan-3-\d-(text|image)/, /^wan-3/, /^wan-2-7/, /^wan-2.6/, /^kling-v?3/, /^seedance-2-0-fast/, /^wan/],
    best: [/^seedance-2-5(?!.*(flash|lite))/, /^seedance-2-5/, /^veo/, /^kling-(o3|v3)-(pro|4k)/, /^seedance-2-0/, /^kling/],
  },
  music: {
    draft: [/^ace-step/, /^stable-audio/, /^minimax-music/],
    standard: [/^elevenlabs-music-v2/, /^elevenlabs-music/, /^minimax-music-v26/, /^minimax-music/],
    best: [/^elevenlabs-music-v2/, /^lyria-3-pro/, /^elevenlabs-music/],
  },
  sfx: { any: [/^elevenlabs-sound-effects/, /sound-effects/, /mmaudio.*text/] },
  tts: {
    draft: [/^tts-kokoro$/],
    standard: [/^tts-xai/, /^tts-gemini/, /^tts-kokoro$/],
    best: [/^tts-elevenlabs/, /^tts-gemini/, /^tts-minimax/, /^tts-xai/],
  },
  asr: { any: [/scribe/, /xai/, /whisper-large/, /parakeet/] },
};

// Adult requests are routed only to models Venice labels uncensored. The order
// puts the most-uncensored checkpoint first for stills and the dedicated
// uncensored editor first for edits; provider policy can still reject a job.
const ADULT_IMAGE = [
  /^lustify-v8$/, /^lustify-v7$/, /^lustify-sdxl$/, /^chroma$/,
  /^qwen-image-3-pro$/, /^qwen-image-3$/, /^qwen-image-2-1-pro$/, /^qwen-image-2-1-turbo$/,
  /^seedream-v5-5$/, /^seedream-v5-pro$/, /^seedream-v5-lite$/, /^seedream-v4$/,
  /^hunyuan-image-v3$/, /^krea-2-turbo$/, /^wai-Illustrious$/,
];
const ADULT_PREFS = {
  image: { draft: ADULT_IMAGE, standard: ADULT_IMAGE, best: ADULT_IMAGE },
  inpaint: { any: [/^qwen-edit-uncensored$/, /^seedream-v5-5-edit$/, /^qwen-image-3-pro-edit$/, /^qwen-image-3-edit$/, /^qwen-image-2-1-pro-edit$/, /^qwen-image-2-1-turbo-edit$/, /^seedream-v5-pro-edit$/, /^seedream-v5-lite-edit$/, /^seedream-v4-edit$/] },
};

// A cheap, local read of explicit adult intent. The tool's own `adult: true`
// flag and saved-file lineage are the authoritative signals; this catches the
// common words so a request cannot fall through to a blurry default route.
const ADULT_RE = /\b(?:nude|nudity|naked|topless|bottomless|erotic|porn(?:o|ographic)?|nsfw|explicit(?:ly)?|genitals?|pubic|nipples?|boobs?|tits?|sexual(?:ized)?|sex|intercourse|fetish|bdsm|masturbat(?:e|es|ed|ing|ion)|orgasm|full[- ]frontal|undressed)\b|\b(?:no|without)\s+clothes\b|\badult\s+(?:content|imagery|media|image|images|photo|photos|video|videos)\b/i;
const adultIntent = (...parts) => parts.some(p => ADULT_RE.test(String(p || '')));

const spec = (m) => m?.model_spec || {};
const caps = (m) => spec(m).capabilities || {};
const cons = (m) => spec(m).constraints || {};
const name = (m) => spec(m).name || m?.id || '';
const inPrice = (m) => spec(m).pricing?.input?.usd ?? 1e6;

// A hard exclusion, even for beta, explicit selection and fallback. "Uncensored"
// alone is a separate label and doesn't establish how the model was trained.
const ablationLabel = /abliterat|heretic/i;
function excluded(m) {
  const s = spec(m);
  return m?.abliterated === true || s.abliterated === true || s.isAbliterated === true ||
    ablationLabel.test(m?.id) || ablationLabel.test(m?.name) || ablationLabel.test(s.name) ||
    [s.traits, s.tags, m?.tags].some(tags => Array.isArray(tags) && tags.some(t => ablationLabel.test(t)));
}

// An encrypted-inference id works, but Venice lists tool calling as unsupported there.
function usable(m, beta = false) {
  const s = spec(m);
  return !excluded(m) && !s.offline && (beta || !s.beta) && !/^e2ee-/.test(m.id) && !s.voice_changer;
}

function firstMatch(list, prefs) {
  for (const re of prefs || []) {
    const hits = list.filter(m => re.test(m.id));
    // Newest wins inside a family; dated ids sort correctly by release time.
    if (hits.length) return hits.sort((a, b) => (b.created || 0) - (a.created || 0) || b.id.localeCompare(a.id))[0];
  }
  return null;
}

function pickText(models, role, { needTools = false, needVision = false, needVideo = false, privateOnly = false, exclude = [] } = {}) {
  if (E.profile(models)) {
    const key = ['text',role,+needTools,+needVision,+needVideo,+privateOnly].join('/');
    return E.choose(models, key, (types,o,seen) => {
      const list = (types.get('text') || []).filter(m => usable(m,o.beta) && seen[m.id].enabled &&
        (!needTools || caps(m).supportsFunctionCalling) && (!needVision || caps(m).supportsVision) &&
        (!needVideo || caps(m).supportsVideoInput) && (role !== 'xsearch' || caps(m).supportsXSearch) &&
        (!privateOnly || spec(m).privacy === 'private'));
      const fresh = list.filter(m => !spec(m).deprecation);
      const pool = fresh.length ? fresh : list;
      const plain = pool.filter(m => !/uncensored|unrestricted|abliterated|heretic|ultrafast/.test(m.id));
      return plain.length ? plain : pool;
    }, TEXT_PREFS[role] || [], TEXT_TRAIT[role], exclude.length ? m => !exclude.includes(m.id) : null);
  }
  let list = models.filter(m => m.type === 'text' && usable(m) && !exclude.includes(m.id));
  if (needTools) list = list.filter(m => caps(m).supportsFunctionCalling);
  if (needVision) list = list.filter(m => caps(m).supportsVision);
  if (needVideo) list = list.filter(m => caps(m).supportsVideoInput);
  if (role === 'xsearch') list = list.filter(m => caps(m).supportsXSearch);
  if (privateOnly) list = list.filter(m => spec(m).privacy === 'private');
  const fresh = list.filter(m => !spec(m).deprecation);
  if (fresh.length) list = fresh;
  // Prefer standard variants among eligible models.
  const plain = list.filter(m => !/uncensored|unrestricted|abliterated|heretic|ultrafast/.test(m.id));
  if (plain.length) list = plain;
  if (!list.length) return null;
  const pref = firstMatch(list, TEXT_PREFS[role]);
  if (pref) return pref;
  const byTrait = list.find(m => (spec(m).traits || []).includes(TEXT_TRAIT[role]));
  if (byTrait) return byTrait;
  const sorted = [...list].sort((a, b) => inPrice(a) - inPrice(b));
  return role === 'max' || role === 'reasoning' ? sorted[Math.floor(sorted.length * 0.8)] : sorted[Math.floor(sorted.length * 0.2)];
}

// A swarm learns more when its members don't all think alike, so spread each
// role over the different models it would accept.
function pickTeam(models, role, n, opts = {}) {
  const team = [], first = pickText(models, role, opts);
  if (!first) return Array(n).fill(null);
  for (let m = first; m && team.length < n && (E.profile(models) || m === first || TEXT_PREFS[role].some(re => re.test(m.id)));) { team.push(m); m = pickText(models, role, { ...opts, exclude: [...(opts.exclude || []), ...team.map(x => x.id)] }); }
  return Array.from({ length: n }, (_, i) => team[i % team.length]);
}

// What a video model takes as input is only partly declared, so the id fills the gaps.
function videoKind(m) {
  const id = m.id, declared = cons(m).model_type;
  if (/reference-to-video|r2v/.test(id) || declared === 'reference-to-video') return 'reference';
  if (/transition|first-last/.test(id) || declared === 'transition') return 'transition';
  if (/multi-angle|motion-control|upscale|video-to-video|lipsync|avatar/.test(id) || declared === 'video') return 'special';
  if (/image-to-video|i2v/.test(id) || declared === 'image-to-video') return 'image-to-video';
  return declared || 'text-to-video';
}

// Venice documents different API schemas for reference workflows. An unknown
// reference model is not silently treated as image-to-video.
function referenceVideoSpec(m) {
  if (/^grok-imagine.*reference-to-video/.test(m.id)) return { field: 'reference_image_urls', max: 7 };
  if (/^seedance-2-(0|5).*reference-to-video.*-basic$/.test(m.id)) return { field: 'reference_image_urls', max: 9, nonPersonOnly: true };
  if (/^kling-o3.*reference-to-video/.test(m.id)) return { field: 'scene_image_urls', max: 4, sceneOnly: true };
  return null;
}

function pickMedia(models, kind, { quality = 'standard', fromImage = false, transition = false, reference = false, needs, privateOnly = false, adult = false } = {}) {
  const type = kind === 'sfx' ? 'music' : kind;
  const adultRouting = adult && (kind === 'image' || kind === 'inpaint');
  const prefs = (adultRouting ? ADULT_PREFS[kind] : MEDIA_PREFS[kind]) || {};
  if (E.profile(models)) {
    const want = reference ? 'reference' : transition ? 'transition' : fromImage ? 'image-to-video' : 'text-to-video';
    const key = [kind, quality, want, +privateOnly, +adultRouting].join('/');
    return E.choose(models, key, (types,o,seen) => {
      const list = (types.get(type) || []).filter(m => usable(m,o.beta) && seen[m.id].enabled &&
        (!privateOnly || spec(m).privacy === 'private') && (type !== 'video' || videoKind(m) === want) &&
        (kind !== 'sfx' || /sound-effects|text-to-audio|sfx/.test(m.id)) &&
        (kind !== 'music' || !/sound-effects|text-to-audio|tts|seed-audio|speech/.test(m.id)));
      if (adultRouting) { const capable = list.filter(m => spec(m).uncensored === true); if (capable.length) return capable; }
      return list;
    }, prefs[quality] || prefs.any || [], quality === 'best' ? 'highest_quality' : 'default', needs);
  }
  let list = models.filter(m => m.type === type && usable(m));
  if (type === 'video') {
    const want = reference ? 'reference' : transition ? 'transition' : fromImage ? 'image-to-video' : 'text-to-video';
    list = list.filter(m => videoKind(m) === want);
  }
  if (kind === 'sfx') list = list.filter(m => /sound-effects|text-to-audio|sfx/.test(m.id));
  if (kind === 'music') list = list.filter(m => !/sound-effects|text-to-audio|tts|seed-audio|speech/.test(m.id));
  if (needs) list = list.filter(needs);
  if (privateOnly) list = list.filter(m => spec(m).privacy === 'private');
  if (adultRouting) { const capable = list.filter(m => spec(m).uncensored === true); if (capable.length) list = capable; }
  const fresh = list.filter(m => !spec(m).deprecation);
  if (fresh.length) list = fresh;
  if (!list.length) return null;
  return firstMatch(list, prefs[quality] || prefs.any)
    || list.find(m => (spec(m).traits || []).includes(quality === 'best' ? 'highest_quality' : 'default'))
    || firstMatch(list, prefs.standard) || list[0];
}

const TRIVIAL = /^(hi|hey|hello|yo|thanks|thank you|ok|okay|cool|great|nice|good (morning|afternoon|evening|night))\b[\s!.?]*$/i;

// Cheap checks settle the obvious cases without spending a model call.
function heuristicRoute(text, { files = 0, hasHistory = false } = {}) {
  const t = text.trim();
  if (TRIVIAL.test(t)) return { tier: 'fast', effort: 'quick', source: 'rule' };
  if (/\b(deep(ly)? research|comprehensive|exhaustive|in[- ]depth|step[- ]by[- ]step plan|entire (campaign|course|report)|end[- ]to[- ]end)\b/i.test(t)) {
    return { tier: 'max', effort: 'deep', source: 'rule' };
  }
  if (t.length < 160 && !files && !hasHistory && /^(draw|paint|generate|create|make)\b.*\b(image|picture|photo|illustration|logo|sticker|wallpaper)\b/i.test(t)) {
    return { tier: 'fast', effort: 'quick', source: 'rule' };
  }
  return null;
}

const ROUTER_PROMPT = `You route requests inside an AI workspace that can search the web, read pages, write documents, build web apps, and generate images, video, music and speech.
Judge how much orchestration the latest request needs. Reply with JSON only:
{"tier":"fast|balanced|max","title":"3-6 word title for the request"}
fast: greetings, simple questions, rewriting, a single image/audio/video, small edits.
balanced: needs research, several tools, a document, or a normal app or page.
max: hard reasoning, large multi-part deliverables, deep research, complex software.
Prefer the lower tier when unsure.`;

async function routeRequest(venice, models, { text, files, hasHistory, privateOnly = false }) {
  const rule = heuristicRoute(text, { files, hasHistory });
  if (rule) return rule;
  // The speed preset avoids an extra paid classifier round-trip. Keep deep and
  // greeting rules above, and prefer balanced for ambiguous follow-ups.
  const preset = E.profile(models)?.data.settings.goal;
  if (preset === 'speed') {
    const simple = !files && !hasHistory && text.length < 220 &&
      /^(translate|summarize|summarise|rewrite|rephrase|proofread|define|what is|how do i|draw|paint|generate|make a (?:video|picture|logo))\b/i.test(text.trim());
    const complex = text.length > 2400 || /\b(architecture|debug|multi-step|systematic review|benchmark|reason carefully)\b/i.test(text);
    return { tier: complex ? 'max' : simple ? 'fast' : 'balanced', source: 'local' };
  }
  const model = pickText(models, 'router', { privateOnly });
  if (!model) return { tier: 'balanced', source: 'default' };
  try {
    const body = {
      model: model.id, max_completion_tokens: 400, temperature: 0,
      messages: [{ role: 'system', content: ROUTER_PROMPT }, { role: 'user', content: `${files ? `[${files} file(s) attached]\n` : ''}${hasHistory ? '[follow-up in an ongoing chat]\n' : ''}${text.slice(0, 4000)}` }],
      venice_parameters: { include_venice_system_prompt: false, disable_thinking: true },
    };
    let timeout;
    const out = await Promise.race([
      venice.chatOnce(body, null, null, 8000),
      new Promise((_, rej) => { timeout = setTimeout(() => rej(new Error('router timeout')), 8000); }),
    ]).finally(() => clearTimeout(timeout));
    const j = JSON.parse((out.content.match(/\{[\s\S]*\}/) || ['{}'])[0]);
    return {
      tier: ['fast', 'balanced', 'max'].includes(j.tier) ? j.tier : 'balanced',
      title: typeof j.title === 'string' ? j.title.slice(0, 60) : undefined,
      source: 'model', routerModel: name(model), cost: chatCost(out, model),
    };
  } catch { return { tier: 'balanced', source: 'default' }; }
}

module.exports = { pickText, pickTeam, pickMedia, routeRequest, heuristicRoute, videoKind, referenceVideoSpec, spec, caps, cons, name, usable, excluded, chatCost, adultIntent };

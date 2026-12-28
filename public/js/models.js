// Everything Direct mode needs to know about a model: how to describe it, and
// which Venice parameters it accepts. Fields come from the live catalog, so a
// parameter is only offered (and only sent) when the chosen model supports it.
import { catalog, settings } from './data.js';

export const TYPES = [
  { k: 'text', label: 'Chat', icon: 'compose' }, { k: 'image', label: 'Image', icon: 'image', tool: 'generate_image' },
  { k: 'inpaint', label: 'Edit image', icon: 'bolt', tool: 'edit_image' }, { k: 'video', label: 'Video', icon: 'video', tool: 'generate_video' },
  { k: 'music', label: 'Music', icon: 'audio', tool: 'generate_music' }, { k: 'tts', label: 'Speech', icon: 'mic', tool: 'text_to_speech' },
  { k: 'asr', label: 'Transcribe', icon: 'doc', tool: 'transcribe_audio' },
];
export const typeInfo = (k) => TYPES.find(t => t.k === k) || TYPES[0];
export const spec = (m) => m?.model_spec || {};
export const caps = (m) => spec(m).capabilities || {};
export const modelName = (m) => spec(m).name || m?.id || 'No model';
export const byType = (t) => catalog.models.filter(m => m.type === t && !spec(m).offline);
export const find = (id) => catalog.models.find(m => m.id === id);
export const videoKind = (m) => { const id = m?.id || '', c = spec(m).constraints || {}; return /reference-to-video|r2v/.test(id) || c.model_type === 'reference-to-video' ? 'reference' : /transition|first-last/.test(id) || c.model_type === 'transition' ? 'transition' : /multi-angle|motion-control|upscale|video-to-video|lipsync|avatar/.test(id) || c.model_type === 'video' ? 'special' : /image-to-video|i2v/.test(id) || c.model_type === 'image-to-video' ? 'image-to-video' : c.model_type || 'text-to-video'; };
export const referenceSupported = (m) => /^grok-imagine.*reference-to-video|^seedance-2-(0|5).*reference-to-video.*-basic$|^kling-o3.*reference-to-video/.test(m?.id || '');

export function current(type = settings.direct.type) {
  const saved = find(settings.direct.models[type]);
  if (saved?.type === type) return saved;
  const l = byType(type);
  return l.find(m => (spec(m).traits || []).includes('default')) || l[0];
}
export function price(m) {
  const p = spec(m).pricing; if (!p) return m?.type === 'video' ? 'quoted per clip' : '';
  const d = (n) => Number.isFinite(n) ? `$${n < 0.01 ? n.toPrecision(1) : +n.toFixed(3)}` : '—';
  if (m.type === 'text') return p.input ? `${d(p.input.usd)} in · ${d(p.output?.usd)} out /1M` : '';
  if (p.generation) return `${d(p.generation.usd)} each`;
  if (p.inpaint) return `${d(p.inpaint.usd)} each`;
  const r = p.resolutions && Object.values(p.resolutions)[0]; if (r?.usd != null) return `from ${d(r.usd)}`;
  const q = p.quality && Object.values(Object.values(p.quality)[0] || {})[0]; if (q?.usd != null) return `from ${d(q.usd)}`;
  if (m.type === 'tts' && p.input) return `${d(p.input.usd)} /1M characters`;
  if (p.per_audio_second) return `$${p.per_audio_second.usd} /s`;
  if (p.per_second) return `${d(p.per_second.usd)} /s`;
  return '';
}
export function badges(m) {
  const c = caps(m), s = spec(m), k = s.constraints || {}, out = [];
  if (s.privacy) out.push(s.privacy);
  if (s.availableContextTokens) out.push(`${s.availableContextTokens >= 1e6 ? `${+(s.availableContextTokens / 1e6).toFixed(1)}M` : `${Math.round(s.availableContextTokens / 1000)}K`} context`);
  if (c.supportsVision) out.push('vision'); if (c.supportsVideoInput) out.push('video input'); if (c.supportsAudioInput) out.push('audio input');
  if (c.supportsReasoning) out.push('reasoning'); if (c.supportsFunctionCalling) out.push('tools'); if (c.supportsXSearch) out.push('X search');
  if (s.uncensored) out.push('uncensored (provider label)'); if (m.type === 'video') out.push(videoKind(m).replace(/-/g, ' ')); else if (k.model_type) out.push(k.model_type.replace(/-/g, ' '));
  if (s.supports_lyrics) out.push('lyrics'); if (s.voices?.length) out.push(`${s.voices.length} voices`);
  if (s.deprecation) out.push('retiring');
  return out;
}

const sel = (k, label, options, to = 'param', extra) => options?.length && { k, label, kind: 'select', options, to, ...extra };
const num = (k, label, min, max, step, to = 'param', extra) => ({ k, label, kind: 'number', min, max, step, to, ...extra });
const bool = (k, label, to = 'param', extra) => ({ k, label, kind: 'bool', to, ...extra });
const text = (k, label, to = 'param', extra) => ({ k, label, kind: 'text', to, ...extra });

// `to` says where a value goes: body, vp (venice_parameters), param (raw media
// parameter) or arg (a tool argument the server interprets).
export function fields(m) {
  if (!m) return [];
  const s = spec(m), c = s.constraints || {}, cap = caps(m);
  const list = {
    text: () => [
      text('system', 'System prompt', 'system', { long: true }),
      sel('enable_web_search', 'Web search', ['auto', 'on'], 'vp', { empty: 'off' }),
      bool('enable_web_scraping', 'Read links in my message', 'vp'),
      cap.supportsXSearch && bool('enable_x_search', 'Search X', 'vp'),
      cap.supportsReasoningEffort && sel('reasoning_effort', 'Reasoning effort', cap.reasoningEffortOptions || ['low', 'medium', 'high'], 'body', { empty: cap.defaultReasoningEffort ? `default (${cap.defaultReasoningEffort})` : 'default' }),
      cap.supportsReasoning && bool('disable_thinking', 'Turn off thinking', 'vp'),
      num('temperature', 'Temperature', 0, 2, 0.05, 'body', { empty: c.temperature?.default }), num('top_p', 'Top P', 0, 1, 0.05, 'body', { empty: c.top_p?.default }),
      num('top_k', 'Top K', 0, 1000, 1, 'body'), num('min_p', 'Min P', 0, 1, 0.01, 'body'),
      num('max_completion_tokens', 'Max output tokens', 1, s.maxCompletionTokens || 128000, 1, 'body', { empty: s.maxCompletionTokens }),
      num('frequency_penalty', 'Frequency penalty', -2, 2, 0.1, 'body'), num('presence_penalty', 'Presence penalty', -2, 2, 0.1, 'body'), num('repetition_penalty', 'Repetition penalty', 0, 2, 0.05, 'body'),
      num('seed', 'Seed', 1, 2147483647, 1, 'body'), text('stop', 'Stop sequence', 'body'),
      cap.supportsResponseSchema && text('json_schema', 'JSON schema for the reply', 'schema', { long: true, mono: true }),
      { k: 'character_slug', label: 'Venice character', kind: 'character', to: 'vp' },
      bool('no_venice_prompt', 'Leave out Venice’s system prompt', 'novp'),
    ],
    image: () => [
      sel('aspect_ratio', 'Aspect ratio', c.aspectRatios, 'param', { empty: c.defaultAspectRatio }),
      !c.aspectRatios && num('width', 'Width', 256, 1280, c.widthHeightDivisor || 8), !c.aspectRatios && num('height', 'Height', 256, 1280, c.widthHeightDivisor || 8),
      sel('resolution', 'Resolution', c.resolutions, 'param', { empty: c.defaultResolution }), sel('quality', 'Quality', c.qualities, 'param', { empty: c.defaultQuality }),
      num('variants', 'Images', 1, 4, 1), sel('style_preset', 'Style', catalog.styles),
      text('negative_prompt', 'Leave out', 'param', { hint: 'Only some models use this' }),
      c.steps?.max > 1 && num('steps', 'Steps', 1, c.steps.max, 1, 'param', { empty: c.steps.default }), c.steps && num('cfg_scale', 'Prompt strength', 0.5, 20, 0.5),
      num('seed', 'Seed', -999999999, 999999999, 1), sel('format', 'Format', ['png', 'jpeg'], 'param', { empty: 'webp' }),
      bool('enhance_prompt', 'Improve my prompt', 'param', { hint: 'Adds about $0.04' }), s.supportsWebSearch && bool('enable_web_search', 'Use web search'), bool('hide_watermark', 'Hide watermark'),
    ],
    inpaint: () => [
      sel('aspect_ratio', 'Aspect ratio', c.aspectRatios), sel('resolution', 'Resolution', c.resolutions, 'param', { empty: c.defaultResolution }),
      sel('quality', 'Quality', c.qualities, 'param', { empty: c.defaultQuality }), sel('output_format', 'Format', ['png', 'jpeg', 'webp']), bool('enhance_prompt', 'Improve my prompt', 'param', { hint: 'Adds about $0.04' }),
    ],
    video: () => [
      sel('duration', 'Length', (c.durations || []).filter(d => /^\d/.test(d))), sel('aspect_ratio', 'Aspect ratio', c.aspect_ratios), sel('resolution', 'Resolution', c.resolutions),
      c.audio_configurable && sel('audio', 'Sound', ['off'], 'param', { empty: 'on', map: () => false }), c.supportsHdr && bool('hdr', 'HDR (supported resolutions only)'), /^seedance-2-(0|5)/.test(m.id) && sel('bitrate_mode', 'Bitrate', ['standard', 'high']), text('negative_prompt', 'Leave out', 'param', { hint: 'Only some models use this' }),
    ],
    music: () => [
      s.supports_lyrics && text('lyrics', 'Lyrics', 'arg', { long: true, hint: s.lyrics_required ? 'Required by this model' : '' }), s.supports_force_instrumental && bool('instrumental', 'Instrumental only', 'arg'),
      s.duration_options?.length ? sel('duration_seconds', 'Seconds', s.duration_options, 'arg') : s.max_duration && num('duration_seconds', 'Seconds', s.min_duration, s.max_duration, 1, 'arg', { empty: s.default_duration }),
      sel('voice', 'Voice', s.voices, 'param', { empty: s.default_voice }), s.supports_speed && num('speed', 'Speed', s.min_speed || 0.25, s.max_speed || 4, 0.05),
      s.supports_loop && bool('loop', 'Seamless loop'), s.supports_language_code && text('language_code', 'Language code'),
    ],
    tts: () => [
      sel('voice', 'Voice', s.voices, 'arg'), sel('response_format', 'Format', s.supported_formats, 'param', { empty: s.default_format }), num('speed', 'Speed', 0.25, 4, 0.05),
      /qwen3|gemini/.test(m.id) && text('style', 'Delivery', 'arg', { hint: 'For example: warm and unhurried' }), text('language', 'Language'),
      /qwen3|orpheus|chatterbox|gemini/.test(m.id) && num('temperature', 'Temperature', 0, 2, 0.05), /qwen3/.test(m.id) && num('top_p', 'Top P', 0, 1, 0.05),
    ],
    asr: () => [text('language', 'Language', 'param', { hint: 'Two-letter code, such as en' })],
  }[m.type];
  return list ? list().filter(Boolean) : [];
}

export const params = (type) => (settings.direct.params[type] ||= {});
// Values the current model can take, dropping ones left over from another model.
export function active(m) {
  const p = params(m.type), out = [];
  for (const f of fields(m)) {
    let v = p[f.k];
    if (v === undefined || v === '' || v === false || v === null) continue;
    if (f.kind === 'select' && !f.options.map(String).includes(String(v))) continue;
    if (f.kind === 'number') { v = Number(v); if (!Number.isFinite(v)) continue; v = Math.min(f.max, Math.max(f.min, v)); }
    out.push([f, f.map ? f.map(v) : v]);
  }
  return out;
}
export function mediaArgs(m, prompt, handles) {
  const args = { model: m.id, params: {} };
  for (const [f, v] of active(m)) (f.to === 'arg' ? args : args.params)[f.k] = v;
  const img = handles.filter(h => h.startsWith('img_'));
  if (m.type === 'inpaint') args.images = img;
  if (m.type === 'video') { if (videoKind(m) === 'reference') args.reference_images = img; else { if (img[0]) args.image = img[0]; if (img[1]) args.end_image = img[1]; } }
  if (m.type === 'asr') args.file = handles.find(h => /^(aud|vid)_/.test(h));
  if (m.type === 'tts') args.text = prompt; else args.prompt = prompt;
  if (m.type === 'music' && /sound-effects|text-to-audio/.test(m.id)) args.kind = 'sound_effect';
  return args;
}
export function chatBody(m, messages) {
  const body = { model: m.id, venice_parameters: { include_search_results_in_stream: true }, stream: true };
  let sys = '';
  for (const [f, v] of active(m)) {
    if (f.to === 'system') sys = v;
    else if (f.to === 'vp') body.venice_parameters[f.k] = v;
    else if (f.to === 'novp') body.venice_parameters.include_venice_system_prompt = false;
    else if (f.to === 'schema') {
      let schema; try { schema = JSON.parse(v); } catch { throw new Error('The JSON schema in your chat settings isn’t valid JSON.'); }
      body.response_format = { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema } };
    } else body[f.k] = v;
  }
  if (body.venice_parameters.enable_web_search) body.venice_parameters.enable_web_citations = true;
  body.messages = sys ? [{ role: 'system', content: sys }, ...messages] : messages;
  return body;
}

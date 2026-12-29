// What a finished answer took: every model that worked on it, how fast each one
// wrote, and the reasoning behind it as a file to keep.
import { el, button, copy, download, dialog, usd, secs, fill } from './util.js';

const num = (n) => Math.round(n).toLocaleString();
const dot = (parts) => parts.filter(Boolean).join(' · ');
const LIST = (b) => (b.subs || []).filter(Boolean);

const isVisualCall = b => b.t === 'tool' && ['generate_image','edit_image','generate_video'].includes(b.name);

// Report the recorded boundary. Free-form assistant prose isn't evidence of a
// provider rejection. Older turns may only have tool_start and tool_end.
export function mediaSummary(t) {
  const calls = t.blocks.filter(isVisualCall);
  const lead = t.model || t.routing?.id || 'The chat model';
  if (!calls.length) {
    if (t.chatFiltered) return lead + ' reported a chat content filter. No image or video tool call was recorded.';
    if (t.routing?.mediaEnabled === false) return 'Image and video tools were disabled in Settings for this run.';
    if (t.limit) return 'The run reached its ' + (t.limit === 'budget' ? 'spending' : 'tool call') + ' limit. No image or video tool call was recorded.';
    if (t.mode === 'direct' && t.type === 'text') return 'Direct chat uses a text model. No image or video tool was called.';
    return lead + ' · No image or video tool call was recorded.';
  }
  return [...new Set(calls.map(b => {
    const label = JOBS[b.name] + (b.modelId || b.model ? ' · ' + (b.modelId || b.model) : '');
    const { stage, policy, http } = b.media || {};
    const suffix = http ? ' (HTTP ' + http + ')' : '';
    if (b.status === 'done') return label + ' · Completed';
    if (b.status === 'stopped') return label + ' · Interrupted. Submission status unknown.';
    if (stage === 'local') return label + ' · Stopped in vGPT before submission.';
    if (stage === 'beforeQueue') return label + ' · Stopped before the video was queued.';
    if (stage === 'quote') return label + (policy ? ' · Venice declined the quote under its policy.' : ' · Video quote failed.') + ' No video queued.' + suffix;
    if (policy) return label + ' · Venice reported a policy or consent restriction.' + suffix;
    if (stage === 'queued') return label + ' · Video queued. Completion failed.';
    if (stage === 'response') return label + ' · Venice responded. No usable output was saved.';
    if (http) return label + ' · Venice returned an error' + suffix;
    if (stage) return label + ' · Submission attempted. Receipt unconfirmed.';
    return label + ' · Tool failed. Submission status unknown.';
  }))].join(' ');
}

// Keep the footer quiet on ordinary chat. This only controls visibility.
export function showMediaNote(t, reply, question) {
  if (t.blocks.some(isVisualCall)) {
    return t.blocks.some(b => b.status === 'failed' && isVisualCall(b));
  }
  return t.chatFiltered || /\b(?:create|make|draw|render|generate|edit|animate|produce|paint)\b.{0,70}\b(?:image|photo|portrait|picture|video|clip|illustration|animation)s?\b/i.test((question || '').slice(0,500))
    || /\b(?:image|video|portrait|photo|picture|illustration|animation)s?\b/i.test(reply) && /\b(?:decline|cannot|can['’]t|won['’]t|off the table|not able|unable|refuse)\b/i.test(reply);
}

/** Everything is derived from the saved steps, so it works for older chats too. */
export function tally(t) {
  const models = new Map(), tools = new Map();
  const at = (name, job) => { let m = models.get(name); if (!m) models.set(name, m = { model: name, jobs: new Set(), calls: 0, in: 0, cached: 0, out: 0, think: 0, gen: 0, timed: 0, usd: 0 }); m.jobs.add(job); m.calls++; return m; };
  const said = (u, job) => {
    if (!u?.model) return;
    const m = at(u.model, job); m.in += u.in || 0; m.cached += u.cached || 0; m.out += u.out || 0; m.think += u.think || 0; m.usd += u.usd || 0;
    // Speed counts from the first token, so time spent waiting in a queue isn't held against the model.
    const wrote = u.ms - (u.first || 0); if (u.out && u.ms) { m.gen += wrote >= 100 ? wrote : u.ms; m.timed += u.out; }
  };
  const used = (name, model, cost) => { tools.set(name, (tools.get(name) || 0) + 1); if (model) at(model, name).usd += cost || 0; };
  if (t.router) at(t.router.model, 'Router').usd += t.router.usd || 0;
  const lead = t.mode === 'direct' ? 'Chat' : 'Lead';
  for (const u of t.loose || []) said(u, lead);
  for (const b of t.blocks) {
    if (b.t === 'reason') said(b.use, lead);
    if (b.t !== 'tool') continue;
    used(b.name, b.model, b.cost);
    for (const s of LIST(b)) for (const e of s.log || []) { if (e.kind === 'model') said(e.use, 'Agent'); else if (e.kind === 'tool') used(e.name, e.model, e.cost); }
  }
  const list = [...models.values()], sum = (k) => list.reduce((n, m) => n + m[k], 0), gen = sum('gen');
  for (const m of list) m.tps = m.gen ? m.timed / (m.gen / 1000) : null;
  return { models: list, tools, in: sum('in'), cached: sum('cached'), out: sum('out'), think: sum('think'), calls: [...tools.values()].reduce((a, b) => a + b, 0), tps: gen ? sum('timed') / (gen / 1000) : null };
}
export const speed = (n) => (n == null ? '' : `${n < 10 ? n.toFixed(1) : num(n)} tokens/sec`);

const facts = (t, r) => [
  ['Speed', speed(r.tps)], ['Time', t.ms && secs(t.ms)], ['First token', t.metrics?.ttft && `${(t.metrics.ttft / 1000).toFixed(1)}s`],
  ['Read', r.in && `${num(r.in)} tokens${r.cached ? `, ${num(r.cached)} from cache` : ''}`], ['Wrote', r.out && `${num(r.out)} tokens${r.think ? `, ${num(r.think)} of them reasoning` : ''}`],
  ['Media', mediaSummary(t)],
  ['Tool calls', r.calls ? [...r.tools].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ') : 'None'], ['Cost', t.cost != null && usd(t.cost)],
].filter(x => x[1]);
const JOBS = { generate_image: 'Images', edit_image: 'Image edits', process_image: 'Image processing', generate_video: 'Video', generate_music: 'Music', text_to_speech: 'Speech', transcribe_audio: 'Transcription', analyze_media: 'Looking at media', x_search: 'X search' };
const jobs = (m) => [...m.jobs].map(j => JOBS[j] || j).join(', ');
const line = (m) => dot([jobs(m), `${m.calls} ${m.calls === 1 ? 'call' : 'calls'}`, m.out && `${num(m.out)} tokens written`, speed(m.tps)]);

const asText = (t, r) => [...facts(t, r).map(([k, v]) => `${k}: ${v}`), '', 'Models', ...r.models.map(m => `- ${m.model}: ${line(m)}${m.usd ? `, ${usd(m.usd)}` : ''}`)].join('\n');

// ── traces ──
const fence = (s, lang = '') => { const f = '`'.repeat(Math.max(3, ...[...String(s).matchAll(/`+/g)].map(m => m[0].length + 1))); return `${f}${lang}\n${s}\n${f}`; };
const spent = (u) => (u ? dot([u.model, u.think && `${num(u.think)} reasoning tokens`, u.out != null && `${num(u.out)} tokens written`, u.ms != null && secs(u.ms), u.usd != null && usd(u.usd)]) : '');
function steps(blocks, h) {
  const out = []; let n = 0;
  const thought = (text, use) => out.push(`${h} ${++n}. Thought`, spent(use) && `_${spent(use)}_`, text?.trim() || '_This model keeps its reasoning private._');
  const tool = (b) => out.push(`${h} ${++n}. Tool: ${b.name}${b.status === 'failed' || b.ok === false ? ' (failed)' : ''}`, dot([b.model, b.ms != null && secs(b.ms), b.cost && usd(b.cost)]), fence(JSON.stringify(b.args || {}, null, 2), 'json'), b.error && `Error: ${b.error}`, (b.out || b.text) && `Result:\n\n${fence(b.out || b.text)}`);
  for (const b of blocks) {
    const k = b.t || b.kind;
    if (k === 'reason' || k === 'model') thought(b.text, b.use);
    else if (k === 'tool') { tool(b); for (const s of LIST(b)) out.push(`${h}# Agent: ${s.title}${s.model ? ` (${s.model})` : ''}`, ...steps(s.log || [], `${h}##`)); }
    else if (k === 'share') out.push(`${h} Told the swarm`, b.text);
    else if (k === 'answer') out.push(`${h} Reported back`, b.text);
    else if (k === 'text' && b.text.trim()) out.push(`${h} Reply`, b.text);
    else if (k === 'plan') out.push(`${h} Plan`, b.steps.map(s => `- [${s.status === 'done' ? 'x' : ' '}] ${s.title}`).join('\n'));
    else if (k === 'steer') out.push(`${h} You added`, b.text);
    else if (k === 'note') out.push(`_${b.text}_`);
  }
  return out.filter(Boolean);
}
const asker = (chat, t) => chat.turns.slice(0, chat.turns.indexOf(t)).findLast(x => x.role === 'user');
export function traceMarkdown(chat, turns) {
  const out = [`# ${chat.title}`];
  for (const t of turns) {
    const q = asker(chat, t)?.text;
    if (q) out.push('## Request', q);
    out.push('## Work', ...steps(t.blocks, '###'), '## Report', asText(t, tally(t)));
  }
  return out.join('\n\n') + '\n';
}
const traceJson = (chat, turns) => JSON.stringify({ title: chat.title, exported: new Date().toISOString(), answers: turns.map((t) => {
  const r = tally(t);
  return { request: asker(chat, t)?.text, status: t.status, ms: t.ms, cost: t.cost, report: { ...r, tools: Object.fromEntries(r.tools), models: r.models.map(m => ({ ...m, jobs: [...m.jobs] })) },
    steps: t.blocks.map(({ v, recs, approval, ...b }) => b) };
}) }, null, 2);
const answers = (chat) => chat.turns.filter(t => t.role === 'assistant' && t.status !== 'running');
export function saveTrace(chat, turns, kind = 'md') {
  const name = (chat.title || 'vgpt').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 50) || 'vgpt';
  download(new Blob([kind === 'md' ? traceMarkdown(chat, turns) : traceJson(chat, turns)], { type: kind === 'md' ? 'text/markdown' : 'application/json' }), `${name}-reasoning.${kind}`);
}

export function openReport(t, chat) {
  const r = tally(t), all = answers(chat); let whole = false;
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'What to download' });
  const pick = () => fill(seg, [['This answer', false], ['Whole chat', true]].map(([l, w]) => el('button', { type: 'button', 'aria-pressed': String(whole === w), onclick: () => { whole = w; pick(); }, text: l }))); pick();
  const get = (k) => () => saveTrace(chat, whole ? all : [t], k);
  const routes = [t.routing, ...t.blocks.filter(b => b.t === 'tool' && b.why).map(b => ({ id:b.modelId, why:b.why }))].filter(r => r?.why);
  dialog('Run report', el('div', { class: 'report' },
    routes.length > 0 && el('section', {}, el('h3', { text: 'Why these models' }),
      el('ul', { class: 'used' }, routes.map(r => el('li', {}, el('b', { text: r.id }),
        el('small', { text: [r.source === 'local' && 'Local routing', r.why].filter(Boolean).join(' · ') }))))),
    el('dl', { class: 'usage' }, facts(t, r).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])),
    r.models.length > 0 && el('section', {}, el('h3', { text: r.models.length === 1 ? 'Model used' : `${r.models.length} models used` }),
      el('ul', { class: 'used' }, r.models.map(m => el('li', {}, el('b', { text: m.model }), el('span', { class: 'mp', text: m.usd ? usd(m.usd) : '' }), el('small', { text: line(m) }))))),
    el('div', { class: 'row' }, button('Copy report', 'copy', () => copy(asText(t, r), 'Report copied'))),
    el('section', {}, el('h3', { text: 'Reasoning traces' }), el('p', { class: 'hint', text: 'Every thought, tool call and result, in order. Some models keep their reasoning private, and the file says where.' }), all.length > 1 && seg,
      el('div', { class: 'row' }, button('Markdown', 'download', get('md')), button('JSON', 'download', get('json'))))));
}

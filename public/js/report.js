// What a finished answer took: every model that worked on it, how fast each one
// wrote, and the reasoning behind it as a file to keep.
import { el, button, copy, download, dialog, usd, secs, fill } from './util.js';

import { md } from './md.js';

const num = (n) => Math.round(n).toLocaleString();
const dot = (parts) => parts.filter(Boolean).join(' · ');
const LIST = (b) => (b.subs || []).filter(Boolean);

const isVisualCall = b => b.t === 'tool' && ['generate_image','edit_image','generate_video'].includes(b.name);

function dispatchText(d) {
  if (!d) return '';
  return dot(['Tool choice ' + d.choice, 'Media tools sent: ' + (d.offered.join(', ') || 'none'),
    'Finish: ' + d.finish, 'Calls returned: ' + (d.returned.join(', ') || 'none')]);
}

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
    const d = t.blocks.findLast(b => b.t === 'reason' && b.use?.dispatch)?.use.dispatch;
    if (d?.finish === 'tool_calls' && !d.returned.length) return lead + ' signaled a tool call, but no usable function was received. No media submission recorded.';
    if (d?.finish === 'length' && !d.returned.length) return lead + ' reached its output limit. No image or video call was recorded.';
    if (d?.choice === 'auto' && d.offered.length && !d.returned.length && d.finish === 'stop') {
      const reply = t.blocks.filter(b => b.t === 'text').map(b => b.text).join(' ');
      const declined = /\bI(?:['’]m not able to| am unable to| can(?:not|['’]t)| won['’]t)\s+(?:generate|create|make|produce|render|submit)\b/i.test(reply);
      if (declined) return lead + ' declined in chat. Media tools were available. No image or video request was submitted.';
      return lead + ' returned text only. Media tools were available. No image or video tool call was recorded.';
    }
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
    if (policy || /content policy|content violation/i.test(b.error || '')) return label + ' · Venice reported a policy or consent restriction.' + suffix;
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
    used(b.name, b.model || b.modelId, b.cost);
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
  ['Tool calls', r.calls ? [...r.tools].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ') : 'None'], ['Cost (USD equivalent)', t.cost ? usd(t.cost) : r.models.length ? 'No cost recorded' : '—'],
].filter(x => x[1]);
const JOBS = { generate_image: 'Images', edit_image: 'Image edits', process_image: 'Image processing', generate_video: 'Video', generate_music: 'Music', text_to_speech: 'Speech', transcribe_audio: 'Transcription', analyze_media: 'Looking at media', x_search: 'X search' };
const jobs = (m) => [...m.jobs].map(j => JOBS[j] || j).join(', ');
const line = (m) => dot([jobs(m), `${m.calls} ${m.calls === 1 ? 'call' : 'calls'}`, m.out && `${num(m.out)} tokens written`, speed(m.tps)]);

const asText = (t, r) => [...facts(t, r).map(([k, v]) => `${k}: ${v}`), '', 'Models', ...r.models.map(m => `- ${m.model}: ${line(m)}${m.usd ? `, ${usd(m.usd)}` : ''}`)].join('\n');

// ── traces ──
const fence = (s, lang = '') => { const f = '`'.repeat(Math.max(3, ...[...String(s).matchAll(/`+/g)].map(m => m[0].length + 1))); return `${f}${lang}\n${s}\n${f}`; };
const spent = (u) => (u ? dot([u.model, u.think && `${num(u.think)} reasoning tokens`, u.out != null && `${num(u.out)} tokens written`, u.ms != null && secs(u.ms), u.usd > 0 && usd(u.usd)]) : '');
function steps(blocks, h) {
  const out = []; let n = 0;
  const thought = (text, use) => out.push(`${h} ${++n}. Thought`, spent(use) && `_${spent(use)}_`, dispatchText(use?.dispatch), text?.trim() || '_This model keeps its reasoning private._');
  const tool = (b) => out.push(`${h} ${++n}. Tool: ${b.name}${b.status === 'failed' || b.ok === false ? ' (failed)' : ''}`, dot([b.model || b.modelId, b.media?.video?.why, b.ms != null && secs(b.ms), b.cost && usd(b.cost)]), fence(JSON.stringify(b.args || {}, null, 2), 'json'), b.error && `Error: ${b.error}`, (b.out || b.text) && `Result:\n\n${fence(b.out || b.text)}`);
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
  return { request: asker(chat, t)?.text, status: t.status, ms: t.ms, cost: t.cost, report: { ...r, media: mediaSummary(t), tools: Object.fromEntries(r.tools), models: r.models.map(m => ({ ...m, jobs: [...m.jobs] })) },
    steps: t.blocks.map(({ v, recs, approval, ...b }) => b) };
}) }, null, 2);
const answers = (chat) => chat.turns.filter(t => t.role === 'assistant' && t.status !== 'running');
export function saveTrace(chat, turns, kind = 'md') {
  const name = (chat.title || 'vgpt').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 50) || 'vgpt';
  download(new Blob([kind === 'md' ? traceMarkdown(chat, turns) : traceJson(chat, turns)], { type: kind === 'md' ? 'text/markdown' : 'application/json' }), `${name}-reasoning.${kind}`);
}

const channel = job => /^(generate_image|edit_image|process_image)$/.test(job) ? 'Image'
  : job === 'generate_video' ? 'Video' : /^(generate_music|text_to_speech|transcribe_audio)$/.test(job) ? 'Audio'
  : /^(Lead|Chat|Agent|Router|x_search|analyze_media)$/.test(job) ? 'Text' : 'Tool';
const badge = kind => el('span', { class: 'trace-badge', 'data-kind': kind, text: kind });
const duration = ms => ms == null ? '' : ms < 1000 ? ms + ' ms' : ms < 60000 ? (ms/1000).toFixed(1) + 's' : secs(ms);
const time = at => at ? new Date(at).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', second:'2-digit'}) : '';
const inputs = b => [b.args?.image, b.args?.end_image, ...[].concat(b.args?.images || [], b.args?.reference_images || [])].filter(Boolean);
const labelFor = b => b.model || b.modelId || JOBS[b.name] || b.name;
const field = (title, value) => value && el('div', { class: 'trace-field' }, el('strong', { text: title }), el('pre', { text: value }));

// Follow file handles even when the source or an unsuccessful edit lives in an earlier answer.
export function sourceTrail(chat, turn, call) {
  const handles = inputs(call), trail = [];
  if (!handles.length) return '';
  for (const t of chat.turns) {
    for (const b of t.blocks || []) {
      if (b === call) break;
      if (b.t !== 'tool') continue;
      for (const h of handles) {
        if (b.files?.includes(h)) trail.push(h + ' from ' + labelFor(b));
        if (b.name === 'edit_image' && inputs(b).includes(h) && b.status === 'failed') trail.push(labelFor(b) + ' edit failed · ' + h + ' unchanged');
      }
    }
    if (t === turn) break;
  }
  return trail.join(' → ');
}

function timeline(t, chat) {
  const list = el('ol', { class: 'trace-list' });
  function add(b, role) {
    const k = b.t || b.kind, tool = k === 'tool', model = k === 'reason' || k === 'model', u = b.use || {};
    const kind = tool ? channel(b.name) : model ? 'Text' : 'Note';
    const failed = b.status === 'failed' || b.ok === false;
    const label = tool ? labelFor(b) : model ? u.model || t.model || 'Model' :
      ({ text:'Reply', plan:'Plan', steer:'Added request', note:'Run note', share:'Shared with team', answer:'Agent reply' })[k] || k;
    const price = tool ? b.cost : u.usd;
    const flow = tool && dot([inputs(b).join(' + '), (b.files || []).join(' + ')]).replace(' · ', ' → ');
    const summary = el('summary', {},
      el('div', { class: 'trace-title' }, badge(kind), el('b', { text: label }), price > 0 && el('span', { text: usd(price) })),
      el('small', { text: dot([time(b.at || u.at), role, tool && b.name, model && (b.text ? 'Reasoning' : 'Model call'), duration(b.ms ?? u.ms), u.out && num(u.out) + ' tokens', b.status || (failed ? 'failed' : ''), flow]) }),
      b.why && el('small', { text: b.why }),
      tool && b.name === 'generate_video' && el('small', { class: 'trace-source', text: sourceTrail(chat, t, b) }),
      b.error && el('small', { class: 'trace-error', text: b.error }));
    const details = el('details', { open: failed }, summary);
    const show = () => {
      if (!details.open || details.childElementCount > 1) return;
      const panel = el('div', { class: 'trace-detail' });
      if (tool) {
        const decision = b.decision;
        fill(panel, field('Model ID', b.modelId), field('Arguments', JSON.stringify(b.args || {}, null, 2)),
          field('Video settings and quote', b.media?.video && JSON.stringify(b.media.video,null,2)),
          field('Approval', decision && dot([decision.ok ? 'Approved' : 'Declined', usd(decision.limit ?? decision.cost)])),
          field('Submission', dot([b.media?.stage, b.media?.http && 'HTTP ' + b.media.http, b.media?.adult && 'adult content'])),
          field('Result', b.out || b.text));
      } else {
        const body = k === 'plan' ? b.steps.map(s => s.status + ' · ' + s.title).join('\n\n') : b.text;
        fill(panel, model && field('Tool dispatch', dispatchText(u.dispatch)), model && field('Usage', dot([u.modelId, u.in && num(u.in) + ' input', u.cached && num(u.cached) + ' cached', u.think && num(u.think) + ' reasoning tokens', u.first && duration(u.first) + ' to first token', u.billing && 'Cost ' + u.billing])),
          body ? el('div', { class:'prose small', html:md(body) }) : el('p', { class:'hint', text:'No reasoning text was returned for this call.' }));
      }
      details.append(panel);
    };
    details.addEventListener('toggle', show); show();
    list.append(el('li', { 'data-kind':kind, class:failed ? 'trace-failed' : '' }, details));
    for (const s of LIST(b)) for (const item of s.log || []) add(item, s.title || 'Agent');
  }
  if (t.router) add({ t:'reason', use:t.router }, 'Router');
  for (const b of t.blocks) add(b, b.t === 'reason' ? (t.mode === 'direct' ? 'Chat' : 'Lead') : '');
  for (const use of t.loose || []) add({ t:'reason', use }, 'Recorded separately');
  return list;
}
function chatSummary(turns) {
  const totals = new Map();
  let cost = 0, calls = 0, failed = 0, missing = false;
  for (const t of turns) {
    const r = tally(t);
    cost += t.cost || 0; calls += r.calls;
    failed += t.blocks.filter(b => b.t === 'tool' && b.status === 'failed').length;
    for (const m of r.models) {
      const row = totals.get(m.model) || { calls:0, usd:0, jobs:new Set() };
      row.calls += m.calls; row.usd += m.usd;
      for (const job of m.jobs) row.jobs.add(channel(job));
      if (!m.usd && row.jobs.has('Text')) missing = true;
      totals.set(m.model,row);
    }
  }
  return el('section',{class:'trace-summary'},el('h3',{text:'Whole chat summary'}),
    el('p',{text:dot([turns.length + ' answers',calls + ' tool calls',failed && failed + ' failed',cost ? usd(cost) + ' recorded' : 'Cost unavailable'])}),
    el('ul',{class:'used'},[...totals].map(([model,row])=>el('li',{},
      el('div',{class:'trace-title'},[...row.jobs].map(badge),el('b',{text:model}), '×' + row.calls),
      el('span',{text:row.usd ? usd(row.usd) : '—'})))),
    missing && el('small',{text:'Some text costs were unavailable. The recorded total may be incomplete.'}));
}
function summary(t, r) {
  return el('section', { class: 'trace-summary' }, el('h3', { text: 'Run summary' }),
    el('ul', { class: 'used' }, r.models.map(m => el('li', {},
      el('div', { class: 'trace-title' }, [...new Set([...m.jobs].map(channel))].map(badge), el('b', { text:m.model })),
      el('span', { class: 'mp', text:m.usd ? usd(m.usd) : '—' }), el('small', { text:line(m) })))),
    el('dl', { class:'usage' }, facts(t,r).flatMap(([k,v]) => [el('dt',{text:k}),el('dd',{text:v})])),
    el('div',{class:'row'},button('Copy report','copy',()=>copy(asText(t,r),'Report copied'))));
}

export function openReport(t, chat) {
  const all = answers(chat);
  let whole = false;
  const seg = el('div', { class:'seg', role:'group', 'aria-label':'Report scope' });
  const content = el('div', { class:'report' });
  const scope = () => whole ? all : [t];
  function render() {
    fill(seg, [['This answer',false],['Whole chat',true]].map(([label,value]) =>
      el('button', { type:'button', 'aria-pressed':String(whole === value), text:label, onclick:()=>{ whole = value; render(); } })));
    fill(content, scope().map(turn => {
      const r = tally(turn), q = asker(chat,turn)?.text;
      const box = el('section', { class:'trace-answer' },
        q && el('h3', { text:q }), turn.routing?.why && el('p', { class:'hint', text:dot([turn.model,turn.routing.why]) }),
        timeline(turn,chat),summary(turn,r));
      return box;
    }), whole && chatSummary(all));
  }
  render();
  const get = k => () => saveTrace(chat,scope(),k);
  dialog('Run report', el('div', { class:'report' }, all.length > 1 && seg,
    el('div', {}, el('h3', { text:'Reasoning traces' }),
      el('p',{class:'hint',text:'Open any step for the recorded reasoning, tool inputs and results. A dash means no cost was recorded.'}),
      el('div',{class:'row'},button('Markdown','download',get('md')),button('JSON','download',get('json')))),
    content), { wide:true });
}

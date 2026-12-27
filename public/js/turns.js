// Renders turns. Each block keeps its DOM node and is only redrawn when it
// changes, so streaming never reloads a playing video or a running artifact.
import { el, icon, button, iconButton, esc, host, usd, secs, copy, fill } from './util.js';
import { md } from './md.js';
import { fileCard } from './cards.js';
import { typeInfo } from './models.js';

const q = (s, n = 70) => `“${String(s || '').length > n ? String(s).slice(0, n).trim() + '…' : s || ''}”`;
const TOOLS = {
  web_search: ['search', 'Searching the web', 'Searched the web', a => q(a.query)], read_url: ['globe', 'Reading', 'Read', a => host(a.url || '')],
  x_search: ['search', 'Searching X', 'Searched X', a => q(a.query)], delegate: ['people', 'Specialists working', 'Specialists finished', a => (a.tasks || []).map(t => t.title).join(', ')],
  generate_image: ['image', 'Creating image', 'Created image', a => q(a.prompt)], edit_image: ['image', 'Editing image', 'Edited image', a => q(a.prompt)],
  process_image: ['image', 'Processing image', 'Processed image', a => (a.operation === 'upscale' ? 'Upscale' : 'Remove background')], generate_video: ['video', 'Rendering video', 'Rendered video', a => q(a.prompt)],
  generate_music: ['audio', 'Composing', 'Composed', a => q(a.prompt)], text_to_speech: ['audio', 'Recording narration', 'Recorded narration', a => q(a.text)],
  transcribe_audio: ['doc', 'Transcribing', 'Transcribed', a => a.file], analyze_media: ['eye', 'Looking closely', 'Looked closely', a => q(a.question)],
  read_file: ['doc', 'Reading file', 'Read file', a => a.file], create_artifact: ['artifact', 'Building', 'Built', a => a.title], edit_artifact: ['artifact', 'Revising', 'Revised', a => `${a.edits || ''} ${a.edits === 1 ? 'change' : 'changes'}`],
  list_models: ['list', 'Checking models', 'Checked models', a => a.type],
};
const FAMILY = { generate_image: 'make', edit_image: 'make', process_image: 'make', generate_video: 'make', generate_music: 'make', text_to_speech: 'make', create_artifact: 'build', edit_artifact: 'build', delegate: 'build' };
const family = (b) => FAMILY[b.name] || 'find';
// One stroke per tool call. Height is how long it took, colour is the kind of work.
const trace = (tools) => tools.map(b => el('i', { class: `${family(b)} ${b.status}`, style: `height:${b.status === 'running' ? 20 : Math.round(5 + Math.min(15, Math.log2(1 + (b.ms || 0) / 400) * 2.6))}px` }));
// The sentence the model is on right now, so waiting shows real progress.
const thought = (blocks) => { const b = blocks.at(-1); if (b?.t !== 'reason') return ''; const s = b.text.replace(/[*#`]/g, '').split(/(?<=[.!?:])\s+|\n+/).map(x => x.trim()).filter(x => /^\p{Lu}[^{}<>=;|]{18,}$/u.test(x)); return (s.length > 1 ? s.at(-2) : s[0] || '').slice(0, 160); };
const text = (t) => t.blocks.filter(b => b.t === 'text').map(b => b.text).join('\n\n').trim();
export { text as turnText };

function toolRow(b, ctx) {
  const [ic, doing, did, detail] = TOOLS[b.name] || ['bolt', b.name, b.name, () => ''];
  const run = b.status === 'running';
  const title = run ? doing : b.status === 'failed' ? `Couldn’t finish: ${doing.toLowerCase()}` : b.status === 'stopped' ? `${doing} (stopped)` : did;
  const more = [];
  if (b.subs) more.push(el('ul', { class: 'subs' }, b.subs.filter(Boolean).map(s => el('li', { class: s.status }, el('b', { text: s.title }), el('span', { text: s.status === 'done' ? 'Done' : s.text || '' })))));
  if (b.sources?.length) more.push(el('ul', { class: 'sources' }, b.sources.map(s => el('li', {}, el('a', { href: /^https?:/.test(s.url) ? s.url : '#', target: '_blank', rel: 'noopener noreferrer', text: s.title || s.url }), el('small', { text: host(s.url) })))));
  if (b.text) more.push(el('div', { class: 'prose small', html: md(b.text) }));
  if (b.error) more.push(el('p', { class: 'why', text: b.error }));
  if (b.args?.prompt && !b.error) more.push(el('p', { class: 'why', text: b.args.prompt }));
  const line = [el('span', { class: `node ${family(b)}`, html: icon(ic, 16) }), el('span', { class: 'what' }, el('b', { text: title }), ' ', el('span', { text: detail(b.args || {}) })),
    el('span', { class: 'meta', text: run ? (b.f != null ? `${Math.round(b.f * 100)}%` : '') : [b.model, b.ms > 1500 && secs(b.ms)].filter(Boolean).join(' · ') })];
  const row = more.length ? el('details', { class: `tool ${b.status}`, open: (run && b.subs) || ctx.openRows.has(b) }, el('summary', {}, line), more) : el('div', { class: `tool ${b.status}` }, el('div', { class: 'line' }, line));
  if (more.length) row.addEventListener('toggle', () => (row.open ? ctx.openRows.add(b) : ctx.openRows.delete(b)));
  if (run && b.f != null) row.append(el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(b.f * 100)}%` })));
  return row;
}

function approvalCard(b, turn, ctx) {
  const a = b.approval;
  const answer = (ok) => (e) => { e.currentTarget.parentElement.querySelectorAll('button').forEach(x => { x.disabled = true; }); ctx.approve(turn, a.id, ok); };
  return el('div', { class: 'approval', role: 'group', 'aria-label': 'Approve cost' },
    el('div', {}, el('b', { text: a.label }), el('p', { text: a.cost == null ? 'Venice didn’t return a price for this.' : `This costs ${usd(a.cost)}.` })),
    el('div', { class: 'row' }, button('Skip it', null, answer(false)), button(a.cost == null ? 'Go ahead' : `Spend ${usd(a.cost)}`, null, answer(true), 'btn primary')));
}

const planNode = (b) => el('ol', { class: 'plan', 'aria-label': 'Plan' }, b.steps.map(s => el('li', { class: s.status }, el('span', { class: 'tick', html: s.status === 'done' ? icon('check', 12) : '' }), s.title)));

// Groups consecutive work into one collapsible trail; anything made stays visible beneath it.
function group(ctx, turn) {
  const label = el('span', { class: 'gl' }), marks = el('span', { class: 'trace', 'aria-hidden': 'true' }), rows = el('div', { class: 'rows' }), outs = el('div', { class: 'outs' }), asks = el('div', {});
  const det = el('details', { class: 'trail', open: true }, el('summary', {}, marks, label, el('span', { class: 'chev', html: icon('down', 15) })), rows);
  let auto = true; det.querySelector('summary').addEventListener('click', () => { auto = false; });
  const node = el('div', { class: 'group' }, det, asks, outs), cache = new Map(), made = new Map(), waiting = new Map();
  return {
    node,
    sync(blocks, live) {
      let i = 0;
      for (const b of blocks) {
        const c = cache.get(b);
        if (!c || c.v !== b.v || c.s !== b.status) {
          let n;
          if (b.t === 'tool') n = toolRow(b, ctx);
          else if (b.t === 'reason') {
            const body = c?.body || el('div', { class: 'think' }); body.textContent = b.text;
            n = c?.n || el('details', { class: 'tool reason' }, el('summary', {}, el('span', { class: 'node', html: icon('bolt', 15) }), el('span', { class: 'what' }, el('b', { text: 'Thinking' }))), body);
            cache.set(b, { n, v: b.v, body }); if (!c) rows.append(n); i++; continue;
          } else n = el('p', { class: 'note', text: b.text });
          if (c) c.n.replaceWith(n); else rows.append(n);
          cache.set(b, { n, v: b.v, s: b.status });
        }
        if (b.approval && !waiting.has(b)) { const n = approvalCard(b, turn, ctx); waiting.set(b, n); asks.append(n); }
        if (!b.approval && waiting.has(b)) { waiting.get(b).remove(); waiting.delete(b); }
        for (const f of b.recs || []) {
          const old = f.kind === 'artifact' && ctx.chat.files[f.handle]?.id !== f.id, m = made.get(f.id);
          if (m && m.old === old) continue;
          const n = ctx.card(f, old); m ? m.n.replaceWith(n) : outs.append(n); made.set(f.id, { n, old });
        }
        i++;
      }
      const tools = blocks.filter(b => b.t === 'tool'), busy = tools.filter(b => b.status === 'running');
      const names = busy.length === 1 ? `${TOOLS[busy[0].name]?.[1] || 'Working'} ${TOOLS[busy[0].name]?.[3](busy[0].args || {}) || ''}` : busy.length ? `Running ${busy.length} tools` : '';
      marks.replaceChildren(...trace(tools)); marks.hidden = !tools.length;
      label.textContent = live ? names || thought(blocks) || (tools.length ? 'Working' : 'Thinking') : tools.length ? `${tools.length} tool ${tools.length === 1 ? 'call' : 'calls'}${tools.some(t => t.status === 'failed') ? `, ${tools.filter(t => t.status === 'failed').length} failed` : ''}` : 'Thought it through';
      det.classList.toggle('live', live);
      if (auto) det.open = live && tools.length > 0;
      outs.classList.toggle('multi', [...made.values()].length > 1 && [...outs.children].every(n => n.classList.contains('image')));
    },
  };
}

export function userTurn(t, ctx) {
  const files = (t.files || []).map(h => ctx.chat.files[h]).filter(Boolean);
  return el('div', { class: 'turn user' }, files.length > 0 && el('div', { class: 'sent' }, files.map(f => ctx.thumb(f))), t.text && el('p', { class: `ask${t.text.length > 180 ? ' long' : t.text.length > 70 ? ' mid' : ''}`, text: t.text }));
}

export function assistantTurn(t, ctx) {
  const head = el('div', { class: 'who' }), body = el('div', { class: 'body' }), foot = el('div', { class: 'foot' }), err = el('div', {});
  const node = el('div', { class: 'turn assistant' }, head, body, err, foot);
  const parts = []; let footKey = '';
  const cite = (h) => (t.sources?.length ? h.replace(/\^(\d+(?:,\s*\d+)*)\^/g, (_, l) => l.split(',').map(n => { const s = t.sources[n - 1]; return s && /^https?:/.test(s.url) ? `<a class="cite" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title || '')}">${+n}</a>` : ''; }).join('')) : h);
  function sync() {
    const live = t.status === 'running';
    head.textContent = [t.model, t.type && t.type !== 'text' && typeInfo(t.type).label].filter(Boolean).join(' · ') || (live ? 'Choosing a model' : 'vGPT');
    const segs = [];
    for (const b of t.blocks) {
      if (b.t === 'text' && !b.text.trim()) continue;
      const kind = b.t === 'text' ? 'text' : b.t === 'plan' ? 'plan' : b.t === 'steer' ? 'steer' : 'work', l = segs.at(-1);
      if (kind === 'work' && l?.kind === 'work') l.blocks.push(b); else segs.push({ kind, blocks: [b] });
    }
    segs.forEach((s, i) => {
      let p = parts[i]; const isLast = live && i === segs.length - 1, b = s.blocks[0];
      if (!p || p.kind !== s.kind || p.first !== b) {
        const g = s.kind === 'work' ? group(ctx, t) : null;
        const n = g ? g.node : el('div', { class: s.kind === 'text' ? 'prose' : s.kind });
        if (p) p.n.replaceWith(n); else body.append(n);
        p = parts[i] = { kind: s.kind, first: b, n, g };
      }
      if (p.g) p.g.sync(s.blocks, isLast);
      else if (s.kind === 'text') { p.n.classList.toggle('typing', isLast); if (p.v !== b.v || p.src !== t.sources) { p.v = b.v; p.src = t.sources; p.n.innerHTML = cite(md(b.text, h => ctx.serverUrl(h))); } }
      else if (p.v !== b.v || !p.n.childNodes.length) { p.v = b.v; p.n.replaceChildren(s.kind === 'plan' ? planNode(b) : el('p', { class: 'ask mid', text: b.text })); }
    });
    while (parts.length > segs.length) parts.pop().n.remove();
    let w = node.querySelector(':scope > .waiting');
    if (live && !segs.length) { if (!w) head.after(el('div', { class: 'waiting', role: 'status' }, el('i'), el('i'), el('i'))); } else w?.remove();
    node.classList.toggle('live', live);

    const key = [t.status, t.error?.message, t.cost, ctx.isLast(t)].join('|');
    if (key === footKey) return; footKey = key;
    err.replaceChildren(...(t.error ? [el('div', { class: 'error', role: 'alert' }, el('p', { text: t.error.message }), ['key', 'credits', 'FREE_LIMIT', 'NO_API_KEY'].includes(t.error.code) && button('Open settings', 'key', ctx.settings))] : t.status === 'stopped' ? [el('p', { class: 'note', text: 'Stopped.' })] : []));
    if (live) return fill(foot);
    const m = t.metrics || {}, said = text(t);
    fill(foot,
      said && iconButton('Copy reply', 'copy', () => copy(said)),
      ctx.isLast(t) && iconButton('Try again', 'retry', () => ctx.retry(t)),
      ctx.isLast(t) && t.mode === 'direct' && button('Try another model', 'split', () => ctx.compare(t), 'btn quiet'),
      el('span', { class: 'stats', text: [t.steps ? `${t.steps} tool ${t.steps === 1 ? 'call' : 'calls'}` : '', t.ms ? secs(t.ms) : '', m.ttft ? `first token ${(m.ttft / 1000).toFixed(1)}s` : '', m.tps ? `${m.tps.toFixed(0)} tok/s` : '', m.tokens ? `${m.tokens.toLocaleString()} tokens` : '', t.cost != null ? usd(t.cost) : ''].filter(Boolean).join(' · ') }));
  }
  sync();
  return { node, sync };
}

// Renders turns. Every row keeps its DOM node and only what changed is touched,
// and details are built when opened, so a long run costs a phone almost nothing.
import { el, icon, button, iconButton, esc, host, usd, secs, copy, fill } from './util.js';
import { md } from './md.js';
import { typeInfo } from './models.js';

const q = (s, n = 90) => (s ? `“${String(s).length > n ? String(s).slice(0, n).trim() + '…' : s}”` : '');
const count = (v) => (Array.isArray(v) ? v.length : +v || 0);
const TOOLS = {
  web_search: ['Searching the web', 'Searched the web', a => q(a.query)], read_url: ['Reading', 'Read', a => host(a.url || '')],
  x_search: ['Searching X', 'Searched X', a => q(a.query)], delegate: ['Specialists working', 'Specialists finished', a => (Array.isArray(a.tasks) ? a.tasks : []).map(t => t.title).join(', ')],
  generate_image: ['Creating image', 'Created image', a => q(a.prompt)], edit_image: ['Editing image', 'Edited image', a => q(a.prompt)],
  process_image: ['Processing image', 'Processed image', a => (a.operation === 'upscale' ? 'Upscale' : 'Remove background')], generate_video: ['Rendering video', 'Rendered video', a => q(a.prompt)],
  generate_music: ['Composing', 'Composed', a => q(a.prompt)], text_to_speech: ['Recording narration', 'Recorded narration', a => q(a.text)],
  transcribe_audio: ['Transcribing', 'Transcribed', a => a.file], analyze_media: ['Looking closely', 'Looked closely', a => q(a.question)],
  read_file: ['Reading file', 'Read file', a => a.file], create_artifact: ['Building', 'Built', a => a.title], edit_artifact: ['Revising', 'Revised', a => `${count(a.edits) || ''} ${count(a.edits) === 1 ? 'change' : 'changes'}`],
  list_models: ['Checking models', 'Checked models', a => a.type],
};
const FAMILY = { generate_image: 'make', edit_image: 'make', process_image: 'make', generate_video: 'make', generate_music: 'make', text_to_speech: 'make', create_artifact: 'build', edit_artifact: 'build', delegate: 'build' };
const num = (n) => Number(n).toLocaleString();
const dot = (parts) => parts.filter(Boolean).join(' · ');
const took = (ms) => (ms == null ? '' : ms < 950 ? `${(ms / 1000).toFixed(1)}s` : secs(ms));
const text = (t) => t.blocks.filter(b => b.t === 'text').map(b => b.text).join('\n\n').trim();
export { text as turnText };

// ── markdown that grows ──
// Finished paragraphs are written once. Only the one still being typed is redrawn.
const LISTY = /^(\s|[-*+]\s|\d{1,9}[.)]\s|\||>)/;
function boundary(s, from) {
  for (let i = s.length; (i = s.lastIndexOf('\n\n', i - 1)) > from;) {
    const next = s.slice(i + 2, i + 14);
    if (!next.trim() || LISTY.test(next)) continue;
    if (((s.slice(from, i).match(/^\s*(```|~~~)/gm) || []).length) % 2 === 0) return i + 2;
  }
  return from;
}
export function growing(node, render) {
  let done = 0, tail = [], seen = '';
  const add = (src) => { const t = document.createElement('template'); t.innerHTML = render(src); const kids = [...t.content.childNodes]; node.append(t.content); return kids; };
  return (s, fresh) => {
    if (s === seen && !fresh) return;
    if (fresh || !s.startsWith(seen.slice(0, done)) || s.includes('<think>')) { node.replaceChildren(); done = 0; tail = []; }
    seen = s; tail.forEach(n => n.remove());
    const b = s.includes('<think>') ? done : boundary(s, done);
    if (b > done) { add(s.slice(done, b)); done = b; }
    tail = add(s.slice(done));
  };
}

// ── one line of work, with everything behind it one tap away ──
function row(cls, ctx, key) {
  const title = el('b'), detail = el('span', { class: 'dt' }), meta = el('span', { class: 'meta' }), sub = el('small'), body = el('div', { class: 'more' }), bar = el('i');
  const node = el('details', { class: `tool ${cls}` }, el('summary', {}, el('span', { class: 'node' }), el('span', { class: 'what' }, el('span', { class: 'line1' }, title, ' ', detail), sub), meta, el('span', { class: 'chev', html: icon('down', 14) })), body);
  let draw = () => {}, stale = true;
  const paint = () => { if (node.open && stale) { stale = false; draw(body); } };
  node.addEventListener('toggle', () => { node.open ? ctx.openRows.add(key) : ctx.openRows.delete(key); paint(); });
  if (ctx.openRows.has(key)) node.open = true;
  const put = (n, s) => { if (n.textContent !== s) n.textContent = s; };
  return { node, set(o) {
    node.className = `tool ${cls} ${o.status || ''}`; put(title, o.title); put(detail, o.detail || ''); put(meta, o.meta || ''); put(sub, o.sub || '');
    if (o.f != null) { if (!bar.isConnected) node.firstChild.after(el('div', { class: 'bar' }, bar)); bar.style.transform = `scaleX(${o.f})`; } else bar.parentElement?.remove();
    draw = o.body; stale = true; paint();
  } };
}
const part = (label, ...kids) => el('section', { class: 'part' }, el('h6', { text: label }), kids);
const raw = (s, cls = '') => el('pre', { class: `raw ${cls}`, tabindex: '0', text: s });
function inputs(a) {
  const list = Object.entries(a || {}).filter(([, v]) => v != null && v !== '');
  if (!list.length) return el('p', { class: 'note', text: 'Nothing was passed in.' });
  return el('dl', { class: 'args' }, list.map(([k, v]) => { const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2); return [el('dt', { text: k }), el('dd', { class: s.length > 400 || typeof v === 'object' ? 'raw' : '', text: s })]; }).flat());
}
const links = (list) => el('ul', { class: 'sources' }, list.map(s => el('li', {}, el('a', { href: /^https?:/.test(s.url) ? s.url : '#', target: '_blank', rel: 'noopener noreferrer', text: s.title || s.url }), el('small', { text: host(s.url) }))));
const usage = (u) => el('dl', { class: 'usage' }, [
  ['Model', u.model], ['Read', u.in != null && `${num(u.in)} tokens${u.cached ? `, ${num(u.cached)} from cache` : ''}`],
  ['Wrote', u.out != null && `${num(u.out)} tokens${u.think ? `, ${num(u.think)} of them reasoning` : ''}`], ['Took', took(u.ms)], ['Cost', u.usd != null && usd(u.usd)],
].filter(x => x[1]).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));

// The sentence the model is on now, read from the end so long thoughts stay cheap.
const thought = (s) => { const l = s.slice(-600).replace(/[*#`]/g, '').split(/(?<=[.!?:])\s+|\n+/).map(x => x.trim()).filter(x => /^\p{Lu}[^{}<>=;|]{18,}$/u.test(x)); return (l.length > 1 ? l.at(-2) : l[0] || '').slice(0, 160); };
function thinkRow(b, ctx) {
  const r = row('reason', ctx, b); let write, box, foot;
  return { node: r.node, sync(live) {
    const u = b.use;
    r.set({ status: live ? 'running' : '', title: live ? 'Thinking' : b.text ? 'Thought' : 'Chose the next step', detail: live ? thought(b.text) : '', meta: u ? took(u.ms) : '',
      sub: u ? dot([u.model, u.think ? `${num(u.think)} reasoning tokens` : u.out != null && `${num(u.out)} tokens`]) : '',
      body(n) {
        if (!box) { box = el('div', { class: 'prose small think' }); write = growing(box, s => md(s)); n.append(box, foot = el('div')); }
        if (b.text) write(b.text); else if (!live) box.replaceChildren(el('p', { class: 'note', text: 'This model keeps its reasoning private.' }));
        fill(foot, u && usage(u));
      } });
  } };
}
function toolRow(b, ctx) {
  const T = TOOLS[b.name] || [b.name, b.name, () => ''], r = row(FAMILY[b.name] || 'find', ctx, b), kids = []; let drawn;
  return { node: r.node, sync() {
    const run = b.status === 'running', now = run && b.subs?.filter(Boolean).filter(s => s.status === 'running').map(s => s.text).filter(Boolean).at(-1);
    r.set({ status: b.status, title: run ? T[0] : b.status === 'failed' ? `Couldn’t finish: ${T[0].toLowerCase()}` : b.status === 'stopped' ? `${T[0]} (stopped)` : T[1],
      detail: now || T[2](b.args || {}), meta: run ? (b.f != null ? `${Math.round(b.f * 100)}%` : '') : took(b.ms), f: run ? b.f : null,
      sub: dot([b.name, b.model, b.cost && usd(b.cost)]),
      body(n) {
        const subs = (b.subs || []).filter(Boolean);
        const sig = `${b.status}${subs.map(s => s.status + (s.log || []).length)}`; if (sig === drawn) return; drawn = sig;
        // Specialists keep their own rows, so an open one stays open while they work.
        subs.forEach((s, i) => {
          const k = kids[i] ||= { box: el('section', { class: 'part spec' }), head: el('h6'), rows: [] };
          if (!k.rows.length && !k.box.childNodes.length) k.box.append(k.head);
          k.head.textContent = `${s.title}${s.status === 'done' ? '' : s.status === 'failed' ? ': failed' : ': working'}`;
          (s.log || []).forEach((e, j) => { if (k.rows[j]) return; const x = e.kind === 'model' ? thinkRow({ text: e.text, use: e.use }, ctx) : toolRow({ name: e.name, args: e.args, status: e.ok ? 'done' : 'failed', ms: e.ms, cost: e.cost, out: e.out }, ctx); x.sync(false); k.rows[j] = x; k.box.append(x.node); });
        });
        fill(n, b.error && el('p', { class: 'why', text: b.error }), subs.length ? kids.map(k => k.box) : '', part('What it was asked', inputs(b.args)),
          b.sources?.length && part('Sources', links(b.sources)), b.text ? part('What came back', el('div', { class: 'prose small', html: md(b.text) })) : b.out ? part('What came back', raw(b.out)) : '');
      } });
  } };
}
const noteRow = (b) => ({ node: el('p', { class: 'note', text: b.text }), sync() {} });

function approvalCard(b, turn, ctx) {
  const a = b.approval;
  const answer = (ok) => (e) => { e.currentTarget.parentElement.querySelectorAll('button').forEach(x => { x.disabled = true; }); ctx.approve(turn, a.id, ok); };
  return el('div', { class: 'approval', role: 'group', 'aria-label': 'Approve cost' },
    el('div', {}, el('b', { text: a.label }), el('p', { text: a.cost == null ? 'Venice didn’t return a price for this.' : `This costs ${usd(a.cost)}.` })),
    el('div', { class: 'row' }, button('Skip it', null, answer(false)), button(a.cost == null ? 'Go ahead' : `Spend ${usd(a.cost)}`, null, answer(true), 'btn primary')));
}
const planNode = (b) => el('ol', { class: 'plan', 'aria-label': 'Plan' }, b.steps.map(s => el('li', { class: s.status }, el('span', { class: 'tick' }), s.title)));

const LONG = 12; // a finished run with more rows than this folds to one line
function group(ctx, turn) {
  const rows = el('div', { class: 'rows' }), outs = el('div', { class: 'outs' }), asks = el('div'), all = button('', 'down', () => { folded = false; asked = true; fold(); }, 'btn quiet unfold');
  const node = el('div', { class: 'group' }, all, rows, asks, outs), cache = new Map(), made = new Map(), waiting = new Map();
  let folded = false, asked = false; const fold = () => { rows.hidden = folded; all.hidden = !folded; }; fold();
  rows.addEventListener('toggle', () => { asked = true; }, true);
  return { node, sync(blocks, live) {
    blocks.forEach((b, i) => {
      const now = live && b.t === 'reason' && !b.use && i === blocks.length - 1, key = `${b.v || 0}${b.status || ''}${now}`;
      let c = cache.get(b);
      if (!c) { c = { r: b.t === 'tool' ? toolRow(b, ctx) : b.t === 'reason' ? thinkRow(b, ctx) : noteRow(b) }; cache.set(b, c); rows.append(c.r.node); }
      if (c.key !== key) { c.key = key; c.r.sync(now); }
      if (b.approval && !waiting.has(b)) { const n = approvalCard(b, turn, ctx); waiting.set(b, n); asks.append(n); }
      if (!b.approval && waiting.has(b)) { waiting.get(b).remove(); waiting.delete(b); }
      for (const f of b.recs || []) {
        const old = f.kind === 'artifact' && ctx.chat.files[f.handle]?.id !== f.id, m = made.get(f.id);
        if (m && m.old === old) continue;
        const n = ctx.card(f, old); m ? m.n.replaceWith(n) : outs.append(n); made.set(f.id, { n, old });
      }
    });
    for (const [b, c] of cache) if (!blocks.includes(b)) { c.r.node.remove(); cache.delete(b); } // withdrawn after a restart
    const over = turn.status !== 'running' && blocks.length > LONG && !asked;
    if (over !== folded) { folded = over; if (over) all.lastChild.textContent = `Show all ${blocks.length} steps`; fold(); }
    outs.classList.toggle('multi', made.size > 1 && [...outs.children].every(n => n.classList.contains('image')));
  } };
}

export function userTurn(t, ctx) {
  const files = (t.files || []).map(h => ctx.chat.files[h]).filter(Boolean);
  return el('div', { class: 'turn user' }, files.length > 0 && el('div', { class: 'sent' }, files.map(f => ctx.thumb(f))), t.text && el('p', { class: `ask${t.text.length > 180 ? ' long' : t.text.length > 70 ? ' mid' : ''}`, text: t.text }));
}

export function assistantTurn(t, ctx) {
  const head = el('div', { class: 'who' }), body = el('div', { class: 'body' }), foot = el('div', { class: 'foot' }), err = el('div'), wait = el('div', { class: 'waiting', role: 'status' }, el('i'), 'Starting');
  const node = el('div', { class: 'turn assistant' }, head, wait, body, err, foot);
  const parts = []; let footKey = '';
  const cite = (h) => (t.sources?.length ? h.replace(/\^(\d+(?:,\s*\d+)*)\^/g, (_, l) => l.split(',').map(n => { const s = t.sources[n - 1]; return s && /^https?:/.test(s.url) ? `<a class="cite" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title || '')}">${+n}</a>` : ''; }).join('')) : h);
  function sync() {
    const live = t.status === 'running', who = dot([t.model, t.type && t.type !== 'text' && typeInfo(t.type).label]) || (live ? 'Choosing a model' : 'vGPT');
    if (head.textContent !== who) head.textContent = who;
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
        p = parts[i] = { kind: s.kind, first: b, n, g, write: s.kind === 'text' && growing(n, x => cite(md(x, h => ctx.serverUrl(h)))) };
      }
      if (p.g) p.g.sync(s.blocks, isLast);
      else if (s.kind === 'text') { if (p.v !== b.v || p.src !== t.sources) { p.write(b.text, p.v && p.src !== t.sources); p.v = b.v; p.src = t.sources; } }
      else if (p.v !== b.v || !p.n.childNodes.length) { p.v = b.v; p.n.replaceChildren(s.kind === 'plan' ? planNode(b) : el('p', { class: 'ask mid', text: b.text })); }
    });
    while (parts.length > segs.length) parts.pop().n.remove();
    wait.hidden = !live || segs.length > 0;
    node.classList.toggle('live', live);

    const key = [t.status, t.error?.message, t.cost, ctx.isLast(t)].join('|');
    if (live ? footKey === 'live' : key === footKey) return; footKey = live ? 'live' : key;
    err.replaceChildren(...(t.error ? [el('div', { class: 'error', role: 'alert' }, el('p', { text: t.error.message }), ['key', 'credits', 'FREE_LIMIT', 'NO_API_KEY'].includes(t.error.code) && button('Open settings', 'key', ctx.settings))] : t.status === 'stopped' ? [el('p', { class: 'note', text: 'Stopped.' })] : []));
    if (live) return fill(foot);
    const m = t.metrics || {}, said = text(t), tok = (t.tin || 0) + (t.tout || 0) || m.tokens;
    fill(foot,
      said && iconButton('Copy reply', 'copy', () => copy(said)),
      ctx.isLast(t) && iconButton('Try again', 'retry', () => ctx.retry(t)),
      ctx.isLast(t) && t.mode === 'direct' && button('Try another model', 'split', () => ctx.compare(t), 'btn quiet'),
      el('span', { class: 'stats', text: dot([t.steps && `${t.steps} tool ${t.steps === 1 ? 'call' : 'calls'}`, t.ms && secs(t.ms), m.ttft && `first token ${(m.ttft / 1000).toFixed(1)}s`, m.tps && `${m.tps.toFixed(0)} tok/s`, tok && `${num(tok)} tokens`, t.cost != null && usd(t.cost)]) }));
  }
  sync();
  return { node, sync };
}

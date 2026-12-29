import { $, el, icon, button, iconButton, toast, copy, download, dialog, confirmBox, usd, amount, newId, fill } from './util.js';
import { settings, saveSettings, account, setAccount, api, getJson, postJson, db, keepFile, blobOf, urlOf, ensureServed, withFiles, catalog, loadCatalog } from './data.js';
import * as M from './models.js';
import * as R from './run.js';
import { userTurn, assistantTurn, turnText } from './turns.js';
import { orbit, HUES } from './stage.js';
import { fileCard, artifactBody, mediaBody, fileName, kindLabel } from './cards.js';

const REF = 'https://venice.ai/chat?ref=yN8qqI', FREE = 5;
const chats = new Map();          // every chat, loaded once
let chat, views = new Map(), draft = [], ctx, panel = null, recorder = null, from = 0, pinned = true;
const isMobile = () => matchMedia('(max-width: 899px)').matches;
const tap = matchMedia('(pointer: coarse)');

// ── chats ────────────────────────────────────────────────────────────────────
const blank = () => ({ id: newId(), title: 'New chat', at: Date.now(), turns: [], files: {} });
const saving = new Map();
const store = (c) => { clearTimeout(saving.get(c.id)); saving.delete(c.id); if (chats.has(c.id)) return db.put('chats', c).catch(e => { console.error(e); toast('This browser is out of storage, so the chat isn’t being saved.', 'err'); }); };
// While a run streams, one write every few seconds is plenty: the server has the full log.
function save(c, soon) { c.at ||= Date.now(); if (!soon) return store(c); if (!saving.has(c.id)) saving.set(c.id, setTimeout(store, 3000, c)); }
document.addEventListener('visibilitychange', () => { if (document.hidden) for (const id of [...saving.keys()]) store(chats.get(id)); });
const running = (c = chat) => c.turns.find(t => t.status === 'running');

function openChat(c) {
  chat = c; pinned = true; $('#latest').hidden = true; views = new Map(); draft = []; closePanel(); from = Math.max(0, c.turns.length - 6); $('#turns').replaceChildren();
  try { sessionStorage.setItem('chat', c.id); } catch {}
  ctx = {
    get chat() { return c; }, openRows: new Set(), card: (f, old) => cardFor(f, old), thumb,
    serverUrl: (h) => (c.files[h] ? `/f/${c.files[h].id}` : null),
    approve: (t, id, ok) => R.approve(t, id, ok).catch(e => toast(e.message, 'err')),
    isLast: (t) => c.turns.at(-1) === t, settings: () => openSettings(),
    retry: (t) => { c.turns.pop(); begin(t.mode, t.mode === 'direct' ? { type: t.type, model: M.find(t.modelId) } : {}); },
    extend,
    compare: (t) => pickModel(t.type, (m) => begin('direct', { type: t.type, model: m })),
  };
  draw(); drawSide(); drawComposer();
  ahead(c);
  if (c.turns.length) toEnd(); else $('#thread').scrollTop = 0;
  if (!tap.matches) $('#input').focus();
}

function draw() {
  $('#title').textContent = chat.turns.length ? chat.title : '';
  $('#shareChat').hidden = !chat.turns.some(t => t.role === 'assistant' && t.status !== 'running');
  const list = $('#turns');
  if (!chat.turns.length) { list.replaceChildren(welcome()); views.clear(); return; }
  list.querySelector('.welcome')?.remove();
  for (const [t, v] of views) if (!chat.turns.includes(t)) { v.node.remove(); views.delete(t); }
  for (const t of chat.turns.slice(from)) {
    const v = views.get(t); if (v) v.sync(); else list.append(view(t).node);
  }
}
function view(t) { const v = t.role === 'user' ? { node: userTurn(t, ctx), sync() {} } : assistantTurn(t, ctx); views.set(t, v); return v; }
// Long chats open on their latest turns, and earlier ones join as you scroll up to them.
function older(n = 6) {
  if (!from) return;
  const s = $('#thread'), end = from, h = s.scrollHeight, y = s.scrollTop; from = Math.max(0, from - n);
  $('#turns').prepend(...chat.turns.slice(from, end).map(t => view(t).node));
  s.scrollTop = y + s.scrollHeight - h;
}
// Built in spare moments, so they are usually ready before anyone scrolls to them.
const idle = window.requestIdleCallback || ((f) => setTimeout(f, 120));
const ahead = (c) => idle(() => { if (c !== chat || !from || c.turns.length - from > 60) return; if (!running()) older(4); ahead(c); });
const toEnd = () => { pinned = true; $('#latest').hidden = true; const s = $('#thread'); s.scrollTop = s.scrollHeight; };
let due = 0, drawnAt = 0;
function refresh(c) {
  save(c, true);
  if (c.title !== c.shown) { Object.defineProperty(c, 'shown', { value: c.title, writable: true, configurable: true }); drawSide(); if (c === chat) $('#title').textContent = c.title; }
  if (c !== chat || due) return;
  // About twelve updates a second reads as continuous, and leaves the phone free for touch.
  due = setTimeout(() => requestAnimationFrame(() => { due = 0; drawnAt = performance.now(); if (c !== chat) return; views.get(c.turns.at(-1))?.sync(); drawRunbar(); }), Math.max(0, 80 - (performance.now() - drawnAt)));
}

const STARTERS = [
  ['globe', 'Research', 'Find the best e-bikes under $2,000, read the reviews, and build me a comparison page with a clear pick.'],
  ['artifact', 'Build', 'Build a polished snake game I can play on my phone and share with friends.'],
  ['audio', 'Story', 'Write a 60-second bedtime story about a lighthouse, illustrate it, and narrate it aloud.'],
  ['video', 'Brand', 'Design a logo for a coffee cart called Slow Tide, then animate it into a 5-second clip.'],
];
function welcome() {
  const noKey = catalog.ready && !account.key && !catalog.shared;
  const h = el('h1', { text: noKey ? 'Connect Venice' : 'What should we make?' });
  return el('div', { class: 'welcome' }, h,
    noKey ? keyForm() : el('p', { text: settings.mode === 'agent' && settings.swarm ? 'Ask something worth several opinions. A team of agents takes different angles at once, compares notes, and gives you one answer.' : settings.mode === 'agent' ? 'Ask for anything. vGPT plans the work and picks the right Venice model for each part.' : 'Talk to any Venice model directly, with its full set of controls.' }),
    catalog.error && el('div', { class: 'error' }, el('p', { text: `The model list didn’t load. ${catalog.error.message}` }), button('Try again', 'retry', boot2)),
    !noKey && settings.mode === 'agent' && el('div', { class: 'starters' }, STARTERS.map(([, h, t]) => el('button', { type: 'button', onclick: () => { $('#input').value = t; grow(); $('#input').focus(); } }, el('b', { text: h }), el('span', { text: t })))));
}
function keyForm(done) {
  const i = el('input', { type: 'password', placeholder: 'Venice API key', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Venice API key' });
  return el('form', { class: 'keyform', onsubmit: async (e) => { e.preventDefault(); if (!i.value.trim()) return; setAccount({ key: i.value.trim() }); await boot2(); if (catalog.error) toast(catalog.error.message, 'err'); else toast('Key saved'); done?.(); } },
    el('div', { class: 'row' }, i, el('button', { class: 'btn primary', type: 'submit', text: 'Save key' })),
    el('p', { class: 'hint' }, 'Kept in this browser, and used by the server only while it works for you. ', el('a', { href: REF, target: '_blank', rel: 'noopener', text: 'Get a key from Venice' })));
}

// ── sidebar ──────────────────────────────────────────────────────────────────
function drawSide() {
  const list = [...chats.values()].filter(c => c.turns.length).sort((a, b) => b.at - a.at), f = ($('#find').value || '').toLowerCase();
  const day = (t) => { const d = Math.floor((new Date().setHours(24, 0, 0, 0) - t) / 864e5); return d < 1 ? 'Today' : d < 2 ? 'Yesterday' : d < 8 ? 'This week' : 'Earlier'; };
  let head = ''; const out = [];
  for (const c of list) {
    if (f && !c.title.toLowerCase().includes(f) && !c.turns.some(t => t.role === 'user' && t.text.toLowerCase().includes(f))) continue;
    if (day(c.at) !== head) out.push(el('h3', { text: head = day(c.at) }));
    out.push(el('div', { class: `chat${c === chat ? ' on' : ''}${running(c) ? ' live' : ''}` }, el('button', { type: 'button', class: 'open', 'aria-current': c === chat ? 'page' : null, onclick: () => { openChat(c); side(false); } }, c.title),
      iconButton(`Delete ${c.title}`, 'trash', async () => { if (await confirmBox('Delete this chat?', 'The chat and everything made in it will be removed from this browser. Shared links keep working.', 'Delete')) remove(c); })));
  }
  $('#chats').replaceChildren(...(out.length ? out : [el('p', { class: 'hint', text: f ? 'No matching chats.' : 'Your chats will appear here.' })]));
}
async function remove(c) {
  for (const t of c.turns) if (t.runId) R.forget(t).catch(() => {}); // takes the server's copy with it
  chats.delete(c.id); clearTimeout(saving.get(c.id)); await db.del('chats', c.id);
  for (const b of await db.all('blobs')) if (b.chatId === c.id) await db.del('blobs', b.id);
  if (c === chat) newChat(); else drawSide();
}
const newChat = () => { const c = blank(); chats.set(c.id, c); openChat(c); };
const side = (open) => document.body.classList.toggle('side-open', open);

// ── sending ──────────────────────────────────────────────────────────────────
function allowed() {
  if (!account.key && !catalog.shared) { openSettings(); toast('Add a Venice key to start.', 'err'); return false; }
  if (!account.key && settings.mode === 'direct') {
    if (account.freeUses >= FREE) { openSettings(); toast('You’ve used your free messages. Add a Venice key to continue.', 'err'); return false; }
    setAccount({ freeUses: account.freeUses + 1 });
  }
  return true;
}
async function send() {
  const input = $('#input'), text = input.value.trim(), live = running();
  if (live) {
    if (live.mode !== 'agent' || !text) return;
    if (draft.length) return toast('Files can be added once this run finishes.', 'err');
    input.value = ''; grow(); (live.queued ||= []).push(text); drawRunbar();
    try { await R.steer(live, text); } catch (e) { live.queued = live.queued.filter(q => q !== text); input.value = text; grow(); drawRunbar(); toast(e.message, 'err'); }
    return;
  }
  if (!text && !draft.length) return;
  const type = settings.direct.type;
  if (settings.mode === 'direct') {
    const n = (k) => draft.filter(d => d.kind === k).length, m = M.current(type);
    const need = !m ? `No ${M.typeInfo(type).label.toLowerCase()} models are available with this key.` : type === 'inpaint' && !n('image') ? 'Attach the image you want to edit.' : type === 'asr' && !n('audio') && !n('video') ? 'Attach an audio or video file to transcribe.'
      : type === 'video' && M.videoKind(m) === 'reference' && (!M.referenceSupported(m) || !n('image')) ? (!M.referenceSupported(m) ? 'This reference workflow needs Classic Studio.' : 'Attach reference images in the order you want to use them.') : type === 'video' && M.videoKind(m) === 'special' ? 'This model needs a specialized input workflow in Classic Studio.' : type === 'video' && ['image-to-video','transition'].includes(M.videoKind(m)) && !n('image') ? 'This model animates an image. Attach one, or choose a text-to-video model.' : type === 'video' && M.videoKind(m) === 'transition' && n('image') !== 2 ? 'Attach exactly two images for the first and last frames.' : ((type === 'inpaint' || type === 'video') && n('image') && !settings.referenceRights) ? 'Confirm your rights to the reference media in Settings → Media & likeness first.' : type !== 'asr' && !text ? 'Describe what you want.'
      : type === 'text' && n('image') && !M.caps(m).supportsVision ? `${M.modelName(m)} can’t see images. Choose a model with vision.` : '';
    if (need) return toast(need, 'err');
  }
  if (!allowed()) return;
  const handles = [];
  for (const d of draft) {
    const p = { image: 'img', video: 'vid', audio: 'aud', doc: 'doc' }[d.kind];
    if (d.rec) { handles.push(d.rec.handle); continue; } // already part of this chat
    const n = Math.max(0, ...Object.keys(chat.files).filter(h => h.startsWith(p)).map(h => +h.split('_')[1])) + 1;
    const rec = { handle: `${p}_${n}`, kind: d.kind, id: newId(), mime: d.mime, name: d.name, size: d.blob.size };
    chat.files[rec.handle] = rec; handles.push(rec.handle);
    try { await keepFile(rec, chat.id, d.blob); } catch { delete chat.files[rec.handle]; return toast('This browser couldn’t store that file.', 'err'); }
  }
  if (!chat.turns.length) chat.title = (text || draft[0].name || 'Files').replace(/\s+/g, ' ').slice(0, 60);
  chat.turns.push({ role: 'user', id: newId(), text, files: handles });
  draft = []; input.value = ''; grow(); chat.at = Date.now();
  begin(settings.mode, settings.mode === 'direct' ? { type, model: M.current(type) } : {});
}

// Keep an unsuccessful source edit visible to later agent turns. A short
// confirmation cannot silently opt into an unchanged, potentially paid clip.
function failedEditFrames(c) {
  const failed = new Set();
  for (const t of c.turns) {
    if (t.role === 'user' && /\b(?:use|animate|keep|video of) (?:the |that |it )?(?:original|unchanged|as[- ]is)\b/i.test(t.text)) failed.clear();
    for (const b of t.blocks || []) {
      if (b.name !== 'edit_image' || b.status !== 'failed') continue;
      for (const h of [].concat(b.args?.images || b.args?.image || [])) failed.add(h);
    }
  }
  return [...failed];
}
const agentHistory = (c) => {
  const out = [];
  c.turns.forEach((t, i) => {
    if (t.status === 'running') return;
    if (t.role === 'user') out.push({ role: 'user', content: t.text, files: t.files });
    else if (c.turns[i + 1]?.role !== 'assistant') { // when models were compared, keep the last answer
      const made = t.blocks.flatMap(b => b.recs || []).map(f => f.title || f.prompt).filter(Boolean);
      const media = t.blocks.filter(b => ['generate_image','edit_image','generate_video'].includes(b.name)).map(b =>
        [b.name, b.status, b.modelId, b.args?.image, ...(b.args?.images || []), '→', ...(b.files || ['no output'])].filter(Boolean).join(' '));
      const reply = turnText(t) || (made.length ? `Made: ${made.join('; ').slice(0, 500)}` : 'No answer was given: the run stopped early.');
      out.push({ role: 'assistant', content: [reply, ...media].join('\n') });
    }
  });
  return out;
};
const b64 = (blob, mime) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.replace(/^data:[^,]*/, `data:${mime};base64`)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
async function directHistory(c, m) {
  const cap = M.caps(m), out = []; let images = 0;
  for (const h of agentHistory(c).reverse()) {
    if (h.role === 'assistant' || !h.files?.length) { out.unshift({ role: h.role, content: h.content }); continue; }
    const parts = h.content ? [{ type: 'text', text: h.content }] : [];
    for (const f of h.files.map(x => c.files[x]).filter(Boolean)) {
      const data = async () => b64(await blobOf(f), f.mime);
      if (f.kind === 'image') { if (cap.supportsVision && images < (cap.supportsMultipleImages ? Math.min(cap.maxImages || 10, 10) : 1)) { images++; parts.push({ type: 'image_url', image_url: { url: await data() } }); } }
      else if (f.kind === 'video') { if (!cap.supportsVideoInput) throw new Error(`${M.modelName(m)} can’t watch video. Choose a model with video input.`); parts.push({ type: 'video_url', video_url: { url: await data() } }); }
      else if (f.kind === 'audio') { if (!cap.supportsAudioInput) throw new Error(`${M.modelName(m)} can’t hear audio. Choose a model with audio input, or Transcribe it first.`); parts.push({ type: 'input_audio', input_audio: { data: (await data()).split(',')[1], format: { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/aac': 'aac' }[f.mime] || 'wav' } }); }
      else parts.push({ type: 'file', file: { file_data: await data(), filename: f.name } });
    }
    out.unshift({ role: 'user', content: parts });
  }
  return out;
}

async function begin(mode, { type, model } = {}) {
  const c = chat, t = { role: 'assistant', id: newId(), mode, type, status: 'running', blocks: [], next: 0, runId: newId() };
  if (mode === 'direct') { t.model = M.modelName(model); t.modelId = model?.id; }
  c.turns.push(t); draw(); drawComposer(); toEnd(); drawSide(); save(c);
  const user = c.turns.findLast(x => x.role === 'user');
  try {
    const { maxSteps, orchestrator, budget, approveOver, privateOnly, safeMode, referenceRights, referenceSubject, adultContent, adultConsentAt, swarm, whenOut, effort, quality, off, instructions } = settings;
    const opts = { maxSteps, orchestrator, budget, approveOver, privateOnly, safeMode, referenceRights, referenceSubject, adultContent, adultConsentAt, swarm, whenOut, effort, quality, off, instructions };
    if (mode === 'direct' && type === 'text') await R.start(t, c, { files: [], chat: M.chatBody(model, await directHistory(c, model)) });
    else await R.start(t, c, mode === 'direct' ? { settings: opts, direct: { tool: model.type === 'upscale' ? 'process_image' : M.typeInfo(type).tool, args: M.mediaArgs(model, user.text, user.files) } } : { settings: { ...opts, failedEditFrames: failedEditFrames(c) }, messages: agentHistory(c) });
    await R.follow(t, c, () => refresh(c));
    if (mode === 'direct' && type !== 'text') for (const b of t.blocks) if (b.t === 'tool' && b.name === 'transcribe_audio' && b.text) { t.blocks.push({ t: 'text', text: b.text }); delete b.text; b.v++; }
  } catch (e) {
    { t.status = 'error'; t.error = { message: e.message, code: e.code || (e.status === 401 ? 'key' : e.status === 402 ? 'credits' : undefined) }; }
  }
  settle(c, t);
}
function settle(c, t) {
  if (t.status === 'running') t.status = 'error';
  c.at = Date.now(); save(c); drawSide();
  if (c === chat) { draw(); drawComposer(); }
  if (c === chat) buzz([10, 60, 10]);
  if (document.hidden && t.status === 'done') { document.title = `Done: ${c.title}`; addEventListener('focus', () => { document.title = 'vGPT'; }, { once: true }); }
}
/** More tool calls, whether the run is still going or has just stopped at its limit. */
async function extend(t) {
  const c = chat;
  try {
    const r = await R.extend(t); buzz();
    if (!r.reopened) return;
    while (t.status === 'running') await new Promise(f => setTimeout(f, 50)); // let the old stream close first
    t.status = 'running'; t.more = 0; if (c === chat) { draw(); drawComposer(); toEnd(); } drawSide();
    await R.follow(t, c, () => refresh(c)); settle(c, t);
  } catch (e) { toast(e.message, 'err'); }
}
const stopRun = () => { const t = running(); if (t?.runId) R.stop(t).catch(e => toast(e.message, 'err')); };

// ── composer ─────────────────────────────────────────────────────────────────
const buzz = (n = 8) => { try { navigator.vibrate?.(n); } catch {} };
const SIZES = CSS.supports('field-sizing', 'content'); // the browser sizes the box itself
function grow() {
  const i = $('#input'); if (!SIZES) { i.style.height = 'auto'; i.style.height = `${Math.min(i.scrollHeight, innerHeight * 0.35)}px`; }
  // One button that is always the next sensible thing: talk, send, or stop.
  const live = running(), has = i.value.trim() || draft.length, state = recorder ? 'rec' : live && !(live.mode === 'agent' && i.value.trim()) ? 'stop' : has ? 'send' : 'talk', b = $('#go');
  if (b.dataset.state !== state) { b.dataset.state = state; b.innerHTML = icon({ rec: 'stop', stop: 'stop', send: 'up', talk: 'mic' }[state], 24); b.setAttribute('aria-label', { rec: 'Finish dictating', stop: 'Stop', send: live ? 'Send to the running agent' : 'Send', talk: 'Dictate' }[state]); }
}
const mini = orbit(); $('#runbar').prepend(mini.node);
const BUSY = {
  generate_video: 'Rendering video', generate_image: 'Creating image', edit_image: 'Editing image', process_image: 'Processing image',
  generate_music: 'Composing music', text_to_speech: 'Recording narration', transcribe_audio: 'Transcribing',
  web_search: 'Searching the web', read_url: 'Reading a page', x_search: 'Searching X', delegate: 'Specialists working',
  analyze_media: 'Looking closely', create_artifact: 'Building', edit_artifact: 'Revising',
};
function drawRunbar() {
  const t = running(), bar = $('#runbar'), low = t?.low, offer = $('#offer');
  offer.hidden = !low;
  if (low && (offer.t !== t || offer.left !== low.left)) {
    if (offer.t !== t || !offer.childNodes.length) fill(offer, el('p'), button(`Add ${low.add} more`, null, (e) => { e.currentTarget.disabled = true; extend(t).finally(() => { offer.t = null; drawRunbar(); }); }, 'btn primary small'), iconButton('Finish within the limit', 'x', () => { t.low = null; drawRunbar(); }));
    offer.t = t; offer.left = low.left; offer.firstChild.textContent = low.left > 0 ? `${low.left} tool ${low.left === 1 ? 'call' : 'calls'} left` : 'No tool calls left';
  } else if (!low) offer.t = null;
  bar.hidden = !t; document.body.classList.toggle('working', !!t);
  if (!t) { $('#tide').classList.remove('indet'); $('#tide i').style.transform = 'scaleX(1)'; return mini.set([]); }
  // One bead for each tool or agent that is out right now, or one for the model itself.
  const busy = t.blocks.flatMap(b => (b.t !== 'tool' || b.status !== 'running' ? [] : b.subs?.length ? b.subs.map((s, i) => s?.status === 'running' && { id: `${b.id}/${i}`, hue: HUES[i % HUES.length] }).filter(Boolean) : [{ id: b.id, hue: HUES[t.blocks.indexOf(b) % HUES.length] }]));
  mini.set(busy.length ? busy.slice(0, 8) : [{ id: 'self', hue: 'var(--soft)' }]);
  const agent = t.mode === 'agent', plan = t.blocks.find(b => b.t === 'plan')?.steps, now = plan?.find(s => s.status === 'active');
  const active = t.blocks.findLast(b => b.t === 'tool' && b.status === 'running');
  // A running media job drives the footer line, including an indeterminate sweep before Venice gives a percentage.
  const media = active && ['generate_video', 'generate_image', 'edit_image', 'process_image', 'generate_music', 'text_to_speech'].includes(active.name) ? active : null;
  const indet = !!media && media.f == null;
  const frac = media?.f != null ? media.f : (agent ? Math.max(0.05, (t.steps || 0) / (t.max || settings.maxSteps)) : 0.5);
  $('#tide').classList.toggle('indet', indet);
  $('#tide i').style.transform = indet ? '' : `scaleX(${Math.max(0.04, frac)})`;
  const activeName = active && BUSY[active.name];
  const activeText = activeName && `${activeName}${active.f != null ? ` · ${Math.round(active.f * 100)}%` : ''}${active.model ? ` · ${active.model}` : ''}`;
  const label = t.offline ? 'Reconnecting. The run is still going.' : (t.draft && /artifact/.test(t.draft.name) ? `Writing ${t.draft.title || 'the page'}, ${t.draft.lines} lines` : '') || activeText || now?.title || (agent ? 'Working on it' : `${t.model} is working`);
  fill($('#runtext'), el('b', {}, label, !t.offline && el('span', { class: 'dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'))),
    t.queued?.length ? el('span', { text: `Next: ${t.queued.at(-1)}` }) : agent && el('span', { class: 'num', text: `${t.steps || 0} of ${t.max || settings.maxSteps}${t.cost ? `, ${usd(t.cost)}` : ''}` }));
}
function drawComposer() {
  const agent = settings.mode === 'agent', live = running(), type = settings.direct.type, m = M.current(type), set = !agent && m ? M.active(m).length : 0;
  fill($('#opts'),
    el('button', { type: 'button', class: 'pick', 'aria-haspopup': 'dialog', onclick: () => openMode() }, el('b', { text: agent ? (settings.swarm ? 'Swarm' : 'Agent') : M.modelName(m) }), el('span', { text: agent ? `${settings.maxSteps} calls` : M.typeInfo(type).label })),
    !agent && m && el('button', { type: 'button', class: 'pick tune', onclick: () => tune(m), 'aria-label': `Model settings${set ? `, ${set} changed` : ''}` }, el('span', { class: 'ic', html: icon('gear', 18) }), set > 0 && el('b', { text: set })));
  $('#input').placeholder = live ? (live.mode === 'agent' ? 'Add a detail or change course' : 'Working') : agent ? 'Ask for anything' : { text: 'Message', image: 'Describe an image', inpaint: 'Attach an image, describe the change', video: 'Describe the scene and motion', music: 'Describe the genre and mood', tts: 'Text to speak aloud', asr: 'Attach audio or video' }[type];
  $('#drafts').replaceChildren(...draft.map((d, i) => el('div', { class: `draft ${d.kind}` }, d.kind === 'image' ? el('img', { src: d.url, alt: '' }) : el('span', { class: 'ic', html: icon(d.kind, 17) }), el('span', { text: d.name }), iconButton(`Remove ${d.name}`, 'x', () => { draft.splice(i, 1); drawComposer(); }))));
  drawRunbar(); grow();
}
const MODES = [['Agent', 'agent', false], ['Swarm', 'agent', true], ['Direct', 'direct', false]];
const HINTS = { Agent: 'Plans the work and picks every model for you. Choose the most tool calls it can make per request.',
  Swarm: 'Up to 8 agents work at the same time on different models, pass findings to each other, and one lead compares the results. It goes further than Agent and costs more. Choose the calls they share.',
  Direct: 'You choose one Venice model and control all of its settings.' };
function openMode(options) {
  const body = el('div', {}), d = dialog('How should vGPT work?', body, { wide: settings.mode === 'direct' });
  let open = options === true;
  const show = () => {
    const on = ([, m, s]) => settings.mode === m && (m === 'direct' || settings.swarm === s), cur = MODES.find(on)[0];
    fill(body, el('div', { class: 'seg big', role: 'group', 'aria-label': 'Chat mode' }, MODES.map(x => el('button', { type: 'button', 'aria-pressed': String(on(x)), 'data-m': x[0].toLowerCase(), text: x[0], onclick: () => { settings.mode = x[1]; if (x[1] === 'agent') settings.swarm = x[2]; saveSettings(); drawComposer(); if (!chat.turns.length) draw(); show(); } }))),
      el('p', { class: 'hint', text: HINTS[cur] }),
      settings.mode === 'direct' ? modelList(settings.direct.type, (x, ty) => { settings.direct.type = ty; settings.direct.models[ty] = x.id; saveSettings(); drawComposer(); d.close(); }, true)
        : [el('div', { class: 'depths' }, [[20, 'Quick', 'Answers, single images, short lookups'], [50, 'Standard', 'Research, pages, multi-part projects'], [100, 'Deep', 'Long projects with many moving parts']].map(([n, l, h]) => el('button', { type: 'button', 'aria-pressed': String(settings.maxSteps === n), onclick: () => { settings.maxSteps = n; saveSettings(); drawComposer(); buzz(); d.close(); } }, el('span', { class: 'n', text: n }), el('span', {}, el('b', { text: l }), el('small', { text: h }))))),
          el('details', { class: 'options', open, ontoggle: e => { open = e.target.open; } }, el('summary', {}, 'More options', el('span', { class: 'ic', html: icon('down', 16) })), agentOptions())]);
  };
  show();
  if (open) $('.options', body).scrollIntoView();
}
function agentOptions() {
  const uses = (label, group, hint) => el('label', { class: 'field check' }, el('input', { type: 'checkbox', checked: !settings.off.includes(group), onchange: e => { settings.off = settings.off.filter(g => g !== group).concat(e.target.checked ? [] : [group]); saveSettings(); } }), el('span', {}, label, el('small', { text: hint })));
  return el('div', { class: 'fields' },
    pick('When tool calls run low', 'whenOut', [['ask', 'Ask me'], ['auto', 'Add more automatically']], 'Automatic stops at 500 calls or your spending limit.'),
    pick('Thinking', 'effort', [['', 'Automatic'], ['light', 'Light, faster'], ['deep', 'Deep, slower']], 'On models that let you choose.'),
    pick('Lead model', 'orchestrator', [['', 'Automatic (recommended)'], ...M.byType('text').filter(m => M.caps(m).supportsFunctionCalling).map(m => [m.id, M.modelName(m)])], 'Plans the work and calls the tools.'),
    pick('Media quality', 'quality', [['', 'Automatic'], ['draft', 'Draft, cheapest'], ['standard', 'Standard'], ['best', 'Best, costs most']]),
    pick('Spending limit per request', 'budget', [1, 2, 5, 10, 25, 50].map(n => [n, `$${n}`]), 'Tools stop when a run reaches this.', Number),
    pick('Ask before this run goes over', 'approveOver', [[0, 'Always ask'], [0.1, '$0.10'], [0.5, '$0.50'], [1, '$1'], [3, '$3'], [1000, 'Never ask']], 'Includes spending and pending tool costs in USD equivalent. Approval covers the rest of the run up to its limit. Unpriced jobs still need confirmation.', Number),
    uses('Web access', 'web', 'Search the web and X, and read pages.'), uses('Make media', 'media', 'Images, video, music and speech.'),
    check('Private models only', 'privateOnly', 'Requires private models, even if that means a task has no compatible model.'),
    el('div', { class: 'field long' }, el('label', { for: 's_instructions', text: 'Standing instructions' }), el('textarea', { id: 's_instructions', rows: 3, maxlength: 4000, placeholder: 'Such as: keep answers short, use metric units', value: settings.instructions, oninput: e => { settings.instructions = e.target.value; saveSettings(); } }), el('small', { text: 'Added to every Agent and Swarm request.' })));
}

const SAFE = /^image\/(png|jpeg|webp)$/;
async function addFiles(list) {
  for (const f of list) {
    if (f.size > 100 * 1024 * 1024) { toast(`${f.name} is over 100 MB.`, 'err'); continue; }
    let blob = f, mime = f.type || { md: 'text/markdown', csv: 'text/csv', json: 'application/json', heic: 'image/heic', txt: 'text/plain' }[f.name.split('.').pop().toLowerCase()] || 'application/octet-stream', name = f.name || 'Pasted file';
    const kind = mime.startsWith('image/') && mime !== 'image/svg+xml' ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'doc';
    if (kind === 'image' && (!SAFE.test(mime) || f.size > 6e6)) { // convert phone formats, shrink huge photos
      try {
        const bmp = await createImageBitmap(f), k = Math.min(1, 3072 / Math.max(bmp.width, bmp.height)), c = el('canvas'); c.width = bmp.width * k; c.height = bmp.height * k; c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        mime = /png|gif|webp|avif/.test(mime) ? 'image/png' : 'image/jpeg'; blob = await new Promise(r => c.toBlob(r, mime, 0.92));
      } catch { if (!SAFE.test(mime)) { toast(`This browser can’t open ${name}. Save it as JPEG or PNG first.`, 'err'); continue; } }
    }
    draft.push({ kind, blob, mime, name, url: kind === 'image' ? URL.createObjectURL(blob) : null });
  }
  drawComposer();
}
async function reuse(f) {
  if (draft.some(d => d.rec === f)) return;
  draft.push({ kind: f.kind, rec: f, mime: f.mime, name: f.name || f.handle, url: f.kind === 'image' ? await urlOf(f) : null });
  drawComposer(); $('#input').focus();
}

async function dictate() {
  if (recorder) return recorder.stop();
  const m = M.byType('asr').sort((a, b) => /xai|scribe/.test(b.id) - /xai|scribe/.test(a.id))[0];
  if (!m) return toast('No transcription model is available with this key.', 'err');
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('This browser can’t record audio.', 'err');
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('Allow microphone access to dictate.', 'err'); }
  const parts = [], b = $('#go'); recorder = new MediaRecorder(stream);
  const ac = new AudioContext(), an = ac.createAnalyser(), buf = new Uint8Array(256); an.fftSize = 512; ac.createMediaStreamSource(stream).connect(an);
  const hear = () => { if (!recorder) return ac.close(); an.getByteTimeDomainData(buf); b.style.transform = `scale(${1 + Math.min(1, buf.reduce((a, v) => Math.max(a, Math.abs(v - 128)), 0) / 55) * 0.3})`; requestAnimationFrame(hear); };
  recorder.ondataavailable = e => e.data.size && parts.push(e.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach(t => t.stop()); const mime = recorder.mimeType.split(';')[0]; recorder = null; b.style.transform = ''; grow(); b.classList.add('busy');
    try {
      const r = await postJson('/api/audio/transcriptions', { audio: await b64(new Blob(parts), mime), filename: `speech.${mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : 'webm'}`, model: m.id });
      if (r.text?.trim()) { const i = $('#input'); i.value = `${i.value} ${r.text}`.trim(); grow(); } else toast('No speech was heard.', 'err');
    } catch (e) { toast(e.message, 'err'); }
    b.classList.remove('busy');
  };
  recorder.start(); hear(); buzz(); grow();
}

// ── files, panel, sharing ────────────────────────────────────────────────────
const io = { url: urlOf, frame: ensureServed, text: async (f) => (await blobOf(f)).text(), media: async (h, id) => urlOf({ ...(chat.files[h] || {}), id }) };
function thumb(f) {
  if (f.kind !== 'image') return el('button', { type: 'button', class: 'chip', onclick: () => saveFile(f) }, el('span', { class: 'ic', html: icon(f.kind === 'artifact' ? 'artifact' : f.kind, 16) }), f.title || f.name);
  const b = el('button', { type: 'button', class: 'thumb', 'aria-label': `Open ${f.name}`, onclick: () => showFile(f) }); urlOf(f).then(src => b.append(el('img', { src, alt: f.name }))).catch(() => { b.textContent = f.name; }); return b;
}
const acts = (f) => [f.kind !== 'artifact' && iconButton('Use in next message', 'reuse', () => reuse(f)), iconButton('Share', 'share', () => shareFile(f)), iconButton('Download', 'download', () => saveFile(f)), iconButton('Open', 'expand', () => showFile(f))].filter(Boolean);
const cardFor = (f, old) => fileCard(f, io, { old, actions: acts(f), onOpen: () => showFile(f) });

async function saveFile(f) {
  try {
    let blob = await blobOf(f);
    if (f.kind === 'artifact' && Object.keys(f.refs || {}).length) { // make the download self-contained
      let t = await blob.text();
      for (const [h, id] of Object.entries(f.refs)) { const r = { ...(chat.files[h] || { mime: 'application/octet-stream' }), id }; t = t.replaceAll(new RegExp(`vgpt://${h}(?!\\d)`, 'g'), await b64(await blobOf(r), r.mime)); }
      blob = new Blob([t], { type: f.mime });
    }
    download(blob, f.kind === 'doc' ? f.name : fileName(f));
  } catch (e) { toast(e.message, 'err'); }
}
function closePanel() { panel = null; const p = $('#panel'); p.hidden = true; p.replaceChildren(); document.body.classList.remove('panel-open'); }
function showFile(f, source = false) {
  panel = f; const p = $('#panel'), art = f.kind === 'artifact';
  const tab = (l, s) => el('button', { type: 'button', 'aria-pressed': String(source === s), onclick: () => showFile(f, s), text: l });
  p.replaceChildren(el('header', {}, iconButton('Close', 'x', closePanel), el('div', { class: 'pt' }, el('b', { text: f.title || f.prompt || f.name || f.handle }), el('small', { text: `${kindLabel(f)}${f.modelName ? ` · ${f.modelName}` : ''}` })),
    art && ['html', 'svg', 'markdown', 'csv'].includes(f.type) && el('div', { class: 'seg' }, tab('Preview', false), tab('Source', true)),
    el('div', { class: 'acts' }, art && iconButton('Copy source', 'copy', async () => copy(await io.text(f))), iconButton('Download', 'download', () => saveFile(f)), button('Share', 'share', () => shareFile(f), 'btn primary small'))),
  el('div', { class: 'panel-body' }, art ? artifactBody(f, io, { source }) : mediaBody(f, io)));
  p.hidden = false; document.body.classList.add('panel-open');
}

const refsOf = (files) => files.flatMap(f => [f, ...Object.entries(f.refs || {}).map(([h, id]) => ({ ...(chat.files[h] || { kind: 'image', mime: 'image/webp' }), handle: h, id }))]);
async function share(body, what) {
  const box = el('div', {}, el('p', { text: 'Creating link…' })), d = dialog(`Share ${what}`, box);
  try {
    const s = await withFiles(() => postJson('/api/shares', body)), url = location.origin + s.path;
    settings.shares.unshift({ id: s.id, token: s.token, title: body.title, at: Date.now() }); saveSettings();
    const input = el('input', { value: url, readonly: true, 'aria-label': 'Share link', onfocus: (e) => e.target.select() });
    box.replaceChildren(el('div', { class: 'row' }, input, button('Copy link', 'copy', () => copy(url, 'Link copied'), 'btn primary'), navigator.share && iconButton('More ways to share', 'share', () => navigator.share({ title: body.title, url }).catch(() => {}))),
      el('p', { class: 'hint', text: `Anyone with this link can view it. You can remove it in Settings.${s.persistent ? '' : ' This server has no permanent storage yet, so the link stops working when vGPT is next deployed.'}` }), el('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener', text: 'View shared page' }));
  } catch (e) { d.close(); toast(e.message, 'err'); }
}
const shareFile = (f) => share({ kind: 'file', title: f.title || f.prompt?.slice(0, 80) || f.name || 'Shared file', files: refsOf([f]) }, f.kind === 'artifact' ? 'artifact' : f.kind);
function shareChat() {
  const files = new Map(), turns = chat.turns.filter(t => t.status !== 'running').map((t) => {
    const add = (f) => { files.set(f.id, f); return { file: f.handle, id: f.id }; };
    if (t.role === 'user') return { role: 'user', parts: [...(t.files || []).map(h => chat.files[h]).filter(Boolean).map(add), { text: t.text }] };
    return { role: 'assistant', parts: t.blocks.flatMap(b => (b.t === 'text' ? [{ text: b.text }] : (b.recs || []).filter(f => f.kind !== 'artifact' || chat.files[f.handle]?.id === f.id).map(add))) };
  });
  share({ kind: 'chat', title: chat.title, turns, files: refsOf([...files.values()]) }, 'chat');
}

// ── dialogs ──────────────────────────────────────────────────────────────────
function pickModel(type, done) { const d = dialog('Choose a model', modelList(type, (m) => { d.close(); done(m); }), { wide: true }); }
function modelList(type, done, switchable) {
  const list = el('div', { class: 'models' }), find = el('input', { type: 'search', placeholder: 'Search models', 'aria-label': 'Search models', oninput: () => show() }), tabs = el('div', { class: 'tabs' });
  const show = () => {
    tabs.replaceChildren(...M.TYPES.map(t => el('button', { type: 'button', 'aria-pressed': String(t.k === type), onclick: () => { type = t.k; show(); } }, el('span', { class: 'ic', html: icon(t.icon, 15) }), t.label)));
    const qs = find.value.toLowerCase().split(/\s+/).filter(Boolean), cur = M.current(type)?.id;
    const ms = M.byType(type).filter(m => { const h = `${M.modelName(m)} ${m.id} ${M.badges(m).join(' ')}`.toLowerCase(); return qs.every(x => h.includes(x)); });
    list.replaceChildren(...(ms.length ? ms.map(m => el('button', { type: 'button', class: `model${m.id === cur ? ' on' : ''}`, onclick: () => done(m, type) }, el('b', { text: M.modelName(m) }), el('span', { class: 'mp', text: M.price(m) }), el('span', { class: 'mb', text: M.badges(m).join(' · ') }))) : [el('p', { class: 'hint', text: catalog.models.length ? 'No matching models.' : 'Models load once a Venice key is added.' })]));
  };
  show(); return el('div', {}, switchable && tabs, find, list);
}
function field(f, p, changed) {
  const set = (v) => { if (v === '' || v === false || v == null) delete p[f.k]; else p[f.k] = v; saveSettings(); changed?.(); };
  const id = `f_${f.k}`; let c;
  if (f.kind === 'bool') return el('label', { class: 'field check' }, el('input', { type: 'checkbox', checked: !!p[f.k], onchange: e => set(e.target.checked) }), el('span', {}, f.label, f.hint && el('small', { text: f.hint })));
  if (f.kind === 'select') c = el('select', { id, onchange: e => set(e.target.value) }, el('option', { value: '', text: f.empty != null ? String(f.empty) : 'Automatic' }), f.options.map(o => el('option', { value: o, text: o, selected: String(p[f.k]) === String(o) })));
  else if (f.kind === 'number') c = el('input', { id, type: 'number', min: f.min, max: f.max, step: f.step, placeholder: f.empty != null ? `${f.empty}` : 'default', value: p[f.k] ?? '', onchange: e => set(e.target.value === '' ? '' : +e.target.value) });
  else if (f.kind === 'character') {
    c = el('input', { id, list: 'chars', placeholder: 'Search, or paste a character ID', value: p[f.k] ?? '', oninput: (e) => { set(e.target.value.trim()); clearTimeout(c.t); c.t = setTimeout(async () => { try { const r = await getJson(`/api/characters?search=${encodeURIComponent(e.target.value)}`); dl.replaceChildren(...r.data.map(x => el('option', { value: x.slug, text: x.name }))); } catch {} }, 350); } });
    const dl = el('datalist', { id: 'chars' }); return el('div', { class: 'field' }, el('label', { for: id, text: f.label }), c, dl);
  } else c = el(f.long ? 'textarea' : 'input', { id, rows: f.long ? 4 : null, class: f.mono ? 'mono' : '', value: p[f.k] ?? '', oninput: e => set(e.target.value) });
  return el('div', { class: `field${f.long ? ' long' : ''}` }, el('label', { for: id, text: f.label }), c, f.hint && el('small', { text: f.hint }));
}
function tune(m) {
  const body = el('div', {}), d = dialog(`${M.modelName(m)} settings`, body);
  const show = () => body.replaceChildren(el('div', { class: 'fields' }, M.fields(m).map(f => field(f, M.params(m.type), drawComposer))), el('div', { class: 'row end' }, button('Reset', null, () => { settings.direct.params[m.type] = {}; saveSettings(); show(); drawComposer(); }), button('Done', null, () => d.close(), 'btn primary')));
  show();
}
const pick = (label, k, opts, hint, cast = String) => el('div', { class: 'field' }, el('label', { for: `s_${k}`, text: label }), el('select', { id: `s_${k}`, onchange: e => { settings[k] = cast(e.target.value); saveSettings(); theme(); drawComposer(); } }, opts.map(([v, l]) => el('option', { value: v, text: l, selected: String(settings[k]) === String(v) }))), hint && el('small', { text: hint }));
const check = (label, k, hint) => el('label', { class: 'field check' }, el('input', { type: 'checkbox', checked: settings[k], onchange: e => { settings[k] = e.target.checked; saveSettings(); } }), el('span', {}, label, el('small', { text: hint })));
function confirmAdult() {
  return new Promise((resolve) => {
    let ok = false;
    const age = el('input', { type: 'checkbox' });
    const consent = el('input', { type: 'checkbox' });
    const go = button('Confirm and enable', null, () => { ok = true; d.close(); }, 'btn danger');
    go.disabled = true;
    const sync = () => { go.disabled = !(age.checked && consent.checked); };
    age.onchange = consent.onchange = sync;
    const d = dialog('Confirm adult content (18+)', el('div', {},
      el('p', { text: 'Adult content generates nudity and explicit sexual imagery. Both statements are required.' }),
      el('label', { class: 'field check' }, age, el('span', {}, 'I am at least 18 years old.', el('small', { text: 'You must be of legal age where you live.' }))),
      el('label', { class: 'field check' }, consent, el('span', {}, 'I consent to generating adult content for my own personal use.', el('small', { text: 'I will not create sexual content involving minors, real people without consent, or non-consensual intimate imagery.' }))),
      el('div', { class: 'row end' }, button('Cancel', null, () => d.close()), go)));
    d.addEventListener('close', () => resolve(ok));
  });
}
function openSettings() {
  side(false);
  if ($('dialog[data-settings]')) return;
  const body = el('div', { class: 'settings' }), d = dialog('Settings', body); d.dataset.settings = '1';
  const show = () => {
    const bal = el('span', { class: 'hint', text: '' });
    body.replaceChildren(
      el('section', {}, el('h3', { text: 'Venice key' }), account.key
        ? el('div', { class: 'row' }, el('span', { text: `Using your key ending in ${account.key.slice(-4)}` }), bal, el('span', { class: 'grow' }), button('Remove', null, async () => { setAccount({ key: '' }); catalog.models = []; await boot2(); show(); }, 'btn small'))
        : [catalog.shared && el('p', { class: 'hint', text: 'You’re on the free trial, with shorter runs and a small daily limit. Add your own key to lift it.' }), keyForm(show)]),
      el('section', {}, el('h3', { text: 'Agent' }), el('p', { class: 'hint', text: 'Spending, models, tools and standing instructions.' }), el('div', { class: 'row' }, button('Agent options', 'gear', () => { d.close(); if (settings.mode !== 'agent') { settings.mode = 'agent'; saveSettings(); drawComposer(); } openMode(true); }))),
      el('section', {}, el('h3', { text: 'Model routing' }),
        el('p', { class: 'hint', text: 'Compare model performance, review changes and set routing priorities.' }),
        el('div', { class: 'row' }, button('Model dashboard', 'bolt', async () => {
          try { const { openRouting } = await import('./routing.js'); d.close(); openRouting(() => { if (chat) drawComposer(); }); }
          catch (err) { toast(err.message, 'err'); }
        }))),
      el('section', {}, el('h3', { text: 'Shared links' }), settings.shares.length ? el('ul', { class: 'links' }, settings.shares.map(s => el('li', {}, el('a', { href: `/s/${s.id}`, target: '_blank', rel: 'noopener', text: s.title }), button('Remove', null, async () => { try { await api(`/api/shares/${s.id}`, { method: 'DELETE', headers: { 'x-share-token': s.token } }); } catch (e) { if (e.status !== 404) return toast(e.message, 'err'); } settings.shares = settings.shares.filter(x => x !== s); saveSettings(); show(); toast('Link removed'); }, 'btn small')))) : el('p', { class: 'hint', text: 'Links you create will be listed here.' })),
      el('section', {}, el('h3', { text: 'Media & likeness' }), el('div', { class: 'fields' },
        check('Blur images flagged as adult', 'safeMode', 'Venice image safe mode affects blurring, not model content permissions or legal compliance. Adult content requests turn it off for that request.'),
        el('label', { class: 'field check' }, el('input', { type: 'checkbox', checked: settings.referenceRights === true, onchange: async e => { const box = e.target; if (box.checked && !await confirmBox('Confirm reference-media rights', 'I confirm I have the necessary permission and consent to use the reference media and likenesses for this purpose, and will comply with applicable law and provider policies. I will not submit exploitative or non-consensual intimate imagery. This is my attestation, not legal or provider verification.', 'I confirm')) { box.checked = false; return; } settings.referenceRights = box.checked; saveSettings(); } }), el('span', {}, 'I have rights and consent to use reference media', el('small', { text: 'Required for image editing and reference/first-frame video generation. You can turn this off at any time.' }))),
        pick('Reference subject', 'referenceSubject', [['unknown', 'Unknown or mixed'], ['person', 'Contains a person or likeness'], ['non-person', 'Objects, scenes, or non-person subjects only']], 'Some providers prohibit person-bearing reference media. Declare the input accurately; this setting does not override provider restrictions.'),
        el('div', { class: 'row' }, el('a', { class: 'btn', href: 'https://multigen.up.railway.app/', target: '_blank', rel: 'noopener noreferrer', text: 'Venice model catalogue' }), el('a', { class: 'btn', href: 'https://docs.venice.ai/', target: '_blank', rel: 'noopener noreferrer', text: 'API documentation' })))),
      el('section', {}, el('h3', { text: 'Adult content' }), el('div', { class: 'fields' },
        el('label', { class: 'field check' }, el('input', { type: 'checkbox', checked: settings.adultContent === true, onchange: async e => {
          const box = e.target;
          if (box.checked) {
            if (!await confirmAdult()) { box.checked = false; return; }
            settings.adultContent = true; settings.adultConsentAt = Date.now(); settings.safeMode = false;
          } else { settings.adultContent = false; settings.adultConsentAt = null; }
          saveSettings(); show();
        } }), el('span', {}, 'Enable adult content (18+)', el('small', { text: 'Required before vGPT generates nudity or explicit adult media. Enabling asks you to confirm you are 18 or older and consent to generating it. Adult requests use Venice’s uncensored image models and turn the adult blur off for that request.' }))),
        settings.adultContent && el('p', { class: 'hint', text: `Enabled${settings.adultConsentAt ? ` · confirmed ${new Date(settings.adultConsentAt).toLocaleString()}` : ''}. Turn it off any time.` }),
        el('p', { class: 'hint', text: 'Never use for minors, real people without consent, or non-consensual intimate imagery.' }))),
      el('section', {}, el('h3', { text: 'App' }), el('div', { class: 'fields' }, pick('Appearance', 'theme', [['auto', 'Match device'], ['light', 'Light'], ['dark', 'Dark']])),
        el('div', { class: 'row' }, el('a', { class: 'btn', href: '/studio/', text: 'Open classic studio' }), button('Delete all chats', null, async () => { if (!await confirmBox('Delete all chats?', 'Every chat and file will be removed from this browser. This can’t be undone.', 'Delete all')) return; for (const c of chats.values()) for (const t of c.turns) if (t.runId) R.forget(t).catch(() => {}); saving.forEach(t => clearTimeout(t)); chats.clear(); await db.clear('chats'); await db.clear('blobs'); d.close(); newChat(); }))));
    if (account.key) getJson('/api/billing/balance').then(b => { const x = b.balances || {}; bal.textContent = [x.usd != null && usd(+x.usd), x.diem != null && `${amount(+x.diem)} DIEM`].filter(Boolean).join(' · '); }).catch(() => {});
  };
  show();
}
async function openLibrary() {
  side(false);
  const all = (await db.all('blobs')).filter(b => b.kind !== 'doc').sort((a, b) => b.at - a.at), grid = el('div', { class: 'library' }); let kind = '';
  const seen = new Set(), items = all.filter(b => { const k = b.kind === 'artifact' ? `${b.chatId}${b.handle}` : b.id; if (seen.has(k)) return false; seen.add(k); return true; });
  const tabs = el('div', { class: 'tabs' }), d = dialog('Library', el('div', {}, tabs, grid), { wide: true });
  const go = (b) => { const c = chats.get(b.chatId); if (!c) return saveFile(b); d.close(); if (c !== chat) openChat(c); side(false); const { blob, chatId, at, ...rec } = b; showFile(rec); };
  const show = () => {
    tabs.replaceChildren(...[['', 'All'], ['artifact', 'Artifacts'], ['image', 'Images'], ['video', 'Videos'], ['audio', 'Audio']].map(([k, l]) => el('button', { type: 'button', 'aria-pressed': String(k === kind), onclick: () => { kind = k; show(); }, text: l })));
    const l = items.filter(b => !kind || b.kind === kind);
    grid.replaceChildren(...(l.length ? l.slice(0, 200).map(b => { const n = el('button', { type: 'button', class: 'lib', onclick: () => go(b) }, el('span', { class: 'lp', html: b.kind === 'image' ? '' : icon(b.kind, 26) }), el('span', { text: b.title || b.prompt || b.name })); if (b.kind === 'image') urlOf(b).then(src => n.firstChild.append(el('img', { src, alt: '', loading: 'lazy' }))); return n; }) : [el('p', { class: 'hint', text: 'Images, videos, audio and artifacts you make are collected here.' })]));
  };
  show();
}

// ── start ────────────────────────────────────────────────────────────────────
const theme = () => { document.documentElement.dataset.theme = settings.theme === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : settings.theme; };
async function boot2() { await loadCatalog(); draw(); drawComposer(); }
// Refresh only in a visible, idle tab. Never block send or attach any chat text.
let syncing = false;
async function idleSync() {
  if (syncing || document.hidden || !catalog.ready || (!account.key && !catalog.shared) ||
      [...chats.values()].some(c => running(c))) return;
  syncing = true;
  const key = account.key;
  try {
    const result = await postJson('/api/routing', { action:'sync', at:catalog.at, privateOnly:settings.privateOnly });
    if (key === account.key && result.data?.length) {
      catalog.at = result.at; catalog.models = result.data; catalog.error = null; drawComposer();
    }
  } catch { /* Keep the last good catalog while offline. */ }
  finally { syncing = false; }
}
setInterval(idleSync, 5 * 60_000);

theme(); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme);
document.querySelectorAll('[data-ic]').forEach(n => { n.innerHTML = icon(n.dataset.ic, +n.dataset.s || 18) + n.innerHTML; });
$('#new').onclick = $('#new2').onclick = () => { newChat(); side(false); };
$('#library').onclick = openLibrary; $('#settings').onclick = openSettings; $('#shareChat').onclick = shareChat;
$('#menu').onclick = () => (isMobile() ? side(true) : document.body.classList.toggle('side-hidden')); $('#shade').onclick = () => side(false);
$('#find').oninput = drawSide; $('#input').oninput = grow;
let held = 0;
$('#go').onpointerdown = (e) => { held = 0; if (e.currentTarget.dataset.state === 'talk') { held = Date.now(); dictate(); } };
$('#go').onpointerup = () => { if (held && Date.now() - held > 500 && recorder) recorder.stop(); }; // hold to talk, or tap to start and tap to finish
$('#go').onclick = (e) => { const st = e.currentTarget.dataset.state; if (held) { held = 0; return; } if (st === 'send') { buzz(); send(); } else if (st === 'stop') { buzz(16); stopRun(); } else dictate(); };
const follow = (on) => { if (on === pinned) return; pinned = on; $('#latest').hidden = on; };
$('#latest').onclick = () => toEnd();
// Opening a row means reading it, so stop moving the page.
$('#turns').addEventListener('click', e => { if (e.target.closest('summary')) follow(false); });
// Follow the newest line unless the reader has scrolled away from it.
$('#thread').addEventListener('scroll', () => { const s = $('#thread'); follow(s.scrollHeight - s.scrollTop - s.clientHeight < 60); if (s.scrollTop < 900) older(); }, { passive: true });
const stick = new ResizeObserver(() => { if (pinned && chat?.turns.length) { const s = $('#thread'); s.scrollTop = s.scrollHeight; } });
stick.observe($('#turns')); stick.observe($('#thread'));
// swipe right for chats, left to put them away
let sx = null, sy = 0;
document.addEventListener('touchstart', e => { const t = e.touches[0]; sx = e.touches.length === 1 && isMobile() && !e.target.closest('dialog, #panel, .outs, .table, pre, input, textarea') ? t.clientX : null; sy = t.clientY; }, { passive: true });
document.addEventListener('touchend', e => { if (sx == null) return; const t = e.changedTouches[0], dx = t.clientX - sx; if (Math.abs(dx) > 70 && Math.abs(dx) > 2.2 * Math.abs(t.clientY - sy)) side(dx > 0); sx = null; }, { passive: true });
$('#attach').onclick = () => $('#file').click(); $('#file').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
$('#input').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !tap.matches) { e.preventDefault(); send(); } };
$('#input').onpaste = (e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles([...e.clipboardData.files]); } };
document.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); document.body.classList.add('drop'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
document.addEventListener('drop', e => { document.body.classList.remove('drop'); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && panel && !$('dialog')) closePanel(); });
document.addEventListener('click', e => { const b = e.target.closest('[data-copy]'); if (b) copy(b.closest('.code').querySelector('code').textContent); });

(async () => {
  try { for (const c of await db.all('chats')) chats.set(c.id, c); } catch (e) { console.error(e); }
  let id; try { id = sessionStorage.getItem('chat'); } catch {}
  const live = [...chats.values()].find(c => running(c)?.runId), start = chats.get(id) || live;
  start ? openChat(start) : newChat();
  // Pick up runs that kept going while the page was closed.
  for (const c of chats.values()) for (const t of c.turns) if (t.status === 'running') {
    if (t.runId) R.follow(t, c, () => refresh(c)).then(() => settle(c, t)); else { t.status = 'stopped'; settle(c, t); }
  }
  await boot2(); drawSide();
})();

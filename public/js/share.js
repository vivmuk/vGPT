// Read-only page for a shared artifact, file or chat. Needs no key.
import { $, el, button, iconButton, download, copy, toast, fill } from './util.js';
import { md } from './md.js';
import { fileCard, artifactBody, mediaBody, fileName } from './cards.js';

document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
document.addEventListener('click', e => { const b = e.target.closest('[data-copy]'); if (b) copy(b.closest('.code').querySelector('code').textContent); });
const view = $('#view');
try {
  const r = await fetch(`/api/shares/${location.pathname.split('/').pop()}`);
  if (!r.ok) throw new Error(r.status === 404 ? 'This link was removed or has expired.' : 'This page didn’t load. Refresh to try again.');
  const s = await r.json(), byId = new Map(s.records.map(f => [f.id, f]));
  const src = (f) => `/f/${f.id}`;
  const io = { frame: async f => src(f), url: async f => src(f), media: async (_h, id) => `/f/${id}`, text: async (f) => { const x = await fetch(`${src(f)}?raw`); if (!x.ok) throw new Error('This file is no longer available.'); return x.text(); } };
  const save = async (f) => { try { const x = await fetch(src(f)); if (!x.ok) throw new Error('This file is no longer available.'); download(await x.blob(), fileName(f)); } catch (e) { toast(e.message, 'err'); } };
  $('#title').textContent = s.title;
  if (s.kind === 'file') {
    const f = s.records[0], art = f.kind === 'artifact';
    fill($('#actions'), art && f.type === 'html' && el('a', { class: 'btn quiet', href: src(f), target: '_blank', rel: 'noopener', text: 'Full screen' }), button('Download', 'download', () => save(f), 'btn quiet'));
    view.className = `one ${art ? f.type : f.kind}`;
    view.append(art ? artifactBody(f, io) : mediaBody(f, io));
  } else {
    view.className = 'chatview';
    const newest = new Map(s.turns.flatMap(t => t.parts).filter(p => p.file).map(p => [p.file, p.id]));
    for (const t of s.turns) {
      const media = (h) => (newest.has(h) ? `/f/${newest.get(h)}` : null);
      view.append(el('div', { class: `turn ${t.role}` }, t.parts.map((p) => {
        if (p.file) { const f = byId.get(p.id); return f && fileCard(f, io, { actions: [iconButton('Download', 'download', () => save(f))], onOpen: () => window.open(src(f), '_blank', 'noopener') }); }
        return p.text && (t.role === 'user' ? el('p', { class: `ask${p.text.length > 180 ? ' long' : p.text.length > 70 ? ' mid' : ''}`, text: p.text }) : el('div', { class: 'prose', html: md(p.text.replace(/\^(\d+(,\s*\d+)*)\^/g, ''), media) }));
      })));
    }
  }
} catch (e) {
  $('#title').textContent = 'vGPT';
  view.className = 'gone'; view.append(el('h2', { text: 'Nothing to show here' }), el('p', { text: e.message }));
}

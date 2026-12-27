// How a generated file looks in the thread, in the side panel and on a shared page.
import { el, icon, esc } from './util.js';
import { md } from './md.js';

export const extOf = (f) => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'text/html': 'html', 'text/markdown': 'md', 'text/csv': 'csv' }[f.mime]
  || (f.type === 'code' && { javascript: 'js', typescript: 'ts', python: 'py', bash: 'sh', json: 'json', css: 'css', sql: 'sql', rust: 'rs', go: 'go' }[(f.language || '').toLowerCase()]) || (f.name || '').split('.').pop().slice(0, 5) || 'txt');
export const fileName = (f) => `${(f.title || f.prompt || f.handle).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 50).toLowerCase() || f.handle}.${extOf(f)}`;
export const kindLabel = (f) => (f.kind === 'artifact' ? { html: 'Web page', markdown: 'Document', svg: 'Vector image', csv: 'Table', code: f.language || 'Code' }[f.type] || 'File' : { image: 'Image', video: 'Video', audio: 'Audio', doc: 'Document' }[f.kind]);

function parseCsv(t) {
  const rows = [[]]; let cur = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { rows.at(-1).push(cur); cur = ''; }
    else if (c === '\n') { rows.at(-1).push(cur.replace(/\r$/, '')); cur = ''; rows.push([]); } else cur += c;
  }
  if (cur || rows.at(-1).length) rows.at(-1).push(cur);
  return rows.filter(r => r.length && r.some(Boolean));
}

// io: { frame(rec) → page URL, url(rec) → media URL, text(rec) → source, media(handle) → URL }
export function artifactBody(f, io, { source = false, live = false } = {}) {
  const box = el('div', { class: `art-body ${source ? 'code' : f.type}` });
  const fail = (e) => box.replaceChildren(el('p', { class: 'art-fail', text: e.message || 'This file could not be loaded.' }));
  if (!source && (f.type === 'html' || f.type === 'svg')) {
    const touch = matchMedia('(pointer: coarse)').matches;
    io.frame(f).then((src) => {
      const show = () => box.replaceChildren(el('iframe', { src, sandbox: 'allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock', title: f.title, loading: 'lazy', allow: 'fullscreen; autoplay' }));
      if (!touch || !live) return show();
      // On a phone the preview only runs while it is on screen, so a game further up doesn't slow the chat.
      new IntersectionObserver(([e]) => { if (e.isIntersecting) { if (!box.firstChild) show(); } else box.replaceChildren(); }, { rootMargin: '200px' }).observe(box);
    }).catch(fail);
    return box;
  }
  io.text(f).then(async (t) => {
    if (!source && f.type === 'markdown') {
      const map = {}; await Promise.all(Object.keys(f.refs || {}).map(async h => { map[h] = await io.media(h, f.refs[h]).catch(() => null); }));
      box.replaceChildren(el('div', { class: 'prose', html: md(t, h => map[h]) }));
    } else if (!source && f.type === 'csv') {
      const [head = [], ...rows] = parseCsv(t);
      box.innerHTML = `<div class="table"><table><thead><tr>${head.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 500).map(r => `<tr>${head.map((_, i) => `<td>${esc(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    } else box.replaceChildren(el('pre', {}, el('code', { text: t })));
  }).catch(fail);
  return box;
}

export function mediaBody(f, io) {
  const box = el('div', { class: `media ${f.kind}` });
  const fail = () => box.replaceChildren(el('p', { class: 'art-fail', text: 'This file is no longer available.' }));
  io.url(f).then((src) => {
    if (f.kind === 'image') box.append(el('img', { src, alt: f.prompt || 'Generated image', decoding: 'async' }));
    else if (f.kind === 'audio') box.append(el('audio', { src, controls: true, preload: 'metadata' }));
    else {
      const v = el('video', { src, controls: true, playsinline: true, preload: 'metadata' });
      v.addEventListener('error', () => box.replaceChildren(el('p', { class: 'art-fail', text: 'The clip rendered, but this browser can’t play its format. Download it to watch.' })));
      box.append(v);
    }
  }).catch(fail);
  return box;
}

export function fileCard(f, io, { actions = [], onOpen, old } = {}) {
  if (f.kind === 'artifact') {
    return el('article', { class: `card art${old ? ' old' : ''}` },
      el('header', {},
        el('button', { type: 'button', class: 'card-title', onclick: onOpen }, el('span', { class: 'ic', html: icon(f.type === 'html' ? 'artifact' : f.type === 'code' ? 'code' : 'doc', 17) }),
          el('span', { class: 'ct' }, el('b', { text: f.title }), el('small', { text: `${kindLabel(f)}${f.version > 1 || old ? ` · version ${f.version || 1}` : ''}${old ? ', replaced below' : ''}` }))),
        !old && el('div', { class: 'acts' }, actions)),
      !old && el('div', { class: 'peek' }, artifactBody(f, io, { live: true }), onOpen && el('button', { type: 'button', class: 'peek-open', 'aria-label': `Open ${f.title}`, onclick: onOpen })));
  }
  return el('article', { class: `card ${f.kind}` }, mediaBody(f, io), el('footer', {}, el('small', { text: f.modelName || kindLabel(f), title: f.prompt }), el('div', { class: 'acts' }, actions)));
}

// DOM helpers, icons, formatting, dialogs and toasts.
const P = {
  plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M18 6L6 18M6 6l12 12"/>', check: '<path d="M20 6L9 17l-5-5"/>',
  up: '<path d="M12 19V5M5 12l7-7 7 7"/>', stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/>',
  down: '<path d="M6 9l6 6 6-6"/>', menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  compose: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.500M12 7.500h.01"/>',
  gear: '<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4"/><circle cx="16" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="14" cy="18" r="2"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/>',
  share: '<path d="M12 15V3M8 7l4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  download: '<path d="M12 3v12M8 11l4 4 4-4M5 19h14"/>', copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>', retry: '<path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>', search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-4 3 2 4-5 5 5"/>',
  video: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="M15 11l6-3v8l-6-3"/>',
  audio: '<path d="M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4"/>', doc: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>',
  artifact: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 6.5h.01"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>', people: '<circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2.3"/><path d="M2.5 20c0-4 2-6 5.500-6s5.500 2 5.500 6M15 14.500c4 0 6 1.500 6 5"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>', eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  bolt: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>', key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>', link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  split: '<path d="M4 4h6v16H4zM14 4h6v16h-6z"/>', reuse: '<path d="M4 12h12M11 7l5 5-5 5M20 5v14"/>',
};
export const icon = (n, s = 18) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ''}</svg>`;
export const $ = (s, r = document) => r.querySelector(s);

export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v; // callers pass icons or sanitised markdown only
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
/** replaceChildren that skips empty values, like el() does. */
export const fill = (n, ...kids) => n.replaceChildren(...kids.flat().filter(k => k != null && k !== false && k !== ''));
export const button = (label, ic, onclick, cls = 'btn', attrs = {}) => el('button', { type: 'button', class: cls, onclick, ...attrs }, ic && el('span', { class: 'ic', html: icon(ic, 16) }), label);
export const iconButton = (label, ic, onclick, cls = '') => el('button', { type: 'button', class: `icon-btn ${cls}`, 'aria-label': label, title: label, html: icon(ic), onclick });

export const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const costFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6, useGrouping: false });
export const amount = n => Number.isFinite(n) ? costFormat.format(n) : '';
export const usd = n => Number.isFinite(n) ? '$' + amount(n) : '';
export const secs = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

export function toast(msg, kind = '') {
  const t = el('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status', text: msg });
  const box = $('#toasts'); box.append(t);
  if (box.showPopover) { box.popover = 'manual'; if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); } // above any open dialog
  setTimeout(() => t.remove(), kind === 'err' ? 6500 : 3000);
}
export async function copy(text, said = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(said); } catch { toast('Your browser blocked copying', 'err'); }
}
export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
export function dialog(title, body, { wide } = {}) {
  const d = el('dialog', { class: `dlg${wide ? ' wide' : ''}`, 'aria-label': title },
    el('header', {}, el('h2', { text: title }), iconButton('Close', 'x', () => d.close())), el('div', { class: 'dlg-body' }, body));
  d.prepend(el('div', { class: 'grab', 'aria-hidden': 'true' }));
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  let y0 = null, dy = 0; // drag the top of a sheet down to dismiss it
  d.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse' && e.target.closest('.grab, .dlg > header') && !e.target.closest('button')) { y0 = e.clientY; d.setPointerCapture(e.pointerId); d.style.transition = 'none'; } });
  d.addEventListener('pointermove', e => { if (y0 != null) { dy = Math.max(0, e.clientY - y0); d.style.transform = `translateY(${dy}px)`; } });
  const drop = () => { if (y0 == null) return; y0 = null; d.style.transition = ''; if (dy > 90) d.close(); else d.style.transform = ''; dy = 0; };
  d.addEventListener('pointerup', drop); d.addEventListener('pointercancel', drop);
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
  return d;
}
export function confirmBox(title, text, action) {
  return new Promise(resolve => {
    let ok = false;
    const d = dialog(title, el('div', {}, el('p', { text }), el('div', { class: 'row end' },
      button('Cancel', null, () => d.close()), button(action, null, () => { ok = true; d.close(); }, 'btn danger'))));
    d.addEventListener('close', () => resolve(ok));
  });
}

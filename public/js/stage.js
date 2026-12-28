// What working looks like: one bead for each thing in progress, circling the
// model that sent it out. Beads leave as their work comes back. Only transform
// and opacity move, so the compositor runs it and the main thread stays free.
import { el } from './util.js';

export const HUES = ['#2FA9C9', '#6C7CF5', '#FF7B6B', '#B77BEA', '#FFB65C', '#4C93DF', '#DB7BAB', '#1B8A7A'];
const TURN = 5.2; // seconds a bead takes to go round

export function orbit(cls = '') {
  const core = el('i', { class: 'core' }), node = el('span', { class: `orbit ${cls}`, 'aria-hidden': 'true' }, core), beads = new Map(); let seq = 0;
  return { node, core, beads,
    /** list: [{ id, hue, done }]. A bead keeps its place while others come and go. */
    set(list) {
      for (const [id, b] of beads) if (!list.some(x => x.id === id)) { beads.delete(id); b.classList.add('gone'); setTimeout(() => b.remove(), 400); }
      list.forEach((x, i) => {
        let b = beads.get(x.id);
        if (!b) {
          const at = cls === 'big' ? i / list.length : (seq++ * 0.382) % 1;
          b = el('span', { class: 'bead', style: `--c:${x.hue};--at:${at.toFixed(3)};animation-delay:${(-at * TURN).toFixed(2)}s` }, el('i')); beads.set(x.id, b); node.append(b);
        }
        b.classList.toggle('gone', !!x.done);
      });
    } };
}

/** The team at work: who is out, what each is doing, and a ripple when one tells the rest. */
export function swarmStage() {
  const fig = orbit('big'), head = el('b'), list = el('ul'), rows = []; let told = 0;
  const node = el('div', { class: 'stage' }, fig.node, el('div', { class: 'crew' }, head, list));
  const put = (n, s) => { if (n.textContent !== s) n.textContent = s; };
  return { node, sync(subs) {
    const out = subs.filter(s => s.status === 'running').length;
    put(head, out ? `${out} ${out === 1 ? 'agent' : 'agents'} at work${out < subs.length ? `, ${subs.length - out} back` : ''}` : 'Comparing notes');
    fig.set(subs.map((s, i) => ({ id: i, hue: HUES[i % HUES.length], done: s.status !== 'running' })));
    fig.core.style.scale = 1 + (subs.length - out) / subs.length * 0.5;
    subs.forEach((s, i) => {
      let r = rows[i];
      if (!r) { const t = el('b'), d = el('span'), m = el('small'); r = rows[i] = { t, d, m, li: el('li', { style: `--c:${HUES[i % HUES.length]}` }, t, m, d) }; list.append(r.li); }
      put(r.t, s.title); put(r.m, s.model || ''); put(r.d, s.status === 'running' ? s.text || 'Getting started' : s.status === 'failed' ? 'Couldn’t finish' : 'Reported back');
      if (r.li.className !== s.status) r.li.className = s.status;
    });
    const n = subs.reduce((k, s) => k + (s.log || []).filter(e => e.kind === 'share').length, 0);
    if (n > told && !matchMedia('(prefers-reduced-motion:reduce)').matches) {
      const ring = el('i', { class: 'ring' }); fig.node.append(ring);
      ring.animate([{ transform: 'scale(.12)', opacity: 0.9 }, { transform: 'scale(1)', opacity: 0 }], { duration: 900, easing: 'cubic-bezier(.2,.7,.3,1)' }).finished.catch(() => {}).then(() => ring.remove());
    }
    told = n;
  } };
}

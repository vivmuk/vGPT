// Compact GitHub-flavoured markdown renderer. All text is escaped before any
// markup is added, and only http(s) links and known media handles become URLs.
import { esc } from './util.js';

function inline(src, media) {
  const keep = [];
  const hold = (html) => `\u0001${keep.push(html) - 1}\u0001`;
  let s = src.replace(/\u0001/g, '').replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, c) => hold(`<code>${esc(c.trim())}</code>`));
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (m, alt, u) => {
    const v = u.match(/^vgpt:\/\/(\w+)$/); const url = v ? media?.(v[1]) : /^https?:\/\//.test(u) ? u : null;
    return url ? hold(`<img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer">`) : alt;
  });
  const link = (u, label) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">`) + label + hold('</a>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)(?:\s+"[^"]*")?\)/g, (_, t, u) => link(u, t));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>\u0001]+[^\s<>\u0001.,;:!?)'"\]])/g, (_, p, u) => p + link(u, u.replace(/^https?:\/\/(www\.)?/, '')));
  s = esc(s)
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>').replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
    .replace(/\*(?=[^\s*])([^*\n]*[^\s*])\*/g, '<em>$1</em>').replace(/(^|[^\w])_(?=[^\s_])([^_\n]*[^\s_])_(?!\w)/g, '$1<em>$2</em>');
  for (let i = 0; i < 4 && s.includes('\u0001'); i++) s = s.replace(/\u0001(\d+)\u0001/g, (_, n) => keep[n] ?? '');
  return s;
}

const LI = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));

export function md(src, media) {
  const lines = String(src).replace(/\r/g, '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').split('\n');
  const I = (t) => inline(t, media);
  function blocks(ls) {
    const out = []; let i = 0, para = [];
    const flush = () => { if (para.length) out.push(`<p>${I(para.join('\n')).replace(/\n/g, '<br>')}</p>`); para = []; };
    while (i < ls.length) {
      const l = ls[i]; let m;
      if (!l.trim()) { flush(); i++; continue; }
      if ((m = l.match(/^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/))) {
        flush(); const end = m[1], code = []; i++;
        while (i < ls.length && !ls[i].trim().startsWith(end)) code.push(ls[i++]);
        i++; out.push(`<div class="code"><div class="code-bar"><span>${esc(m[2] || 'text')}</span><button type="button" data-copy>Copy</button></div><pre><code>${esc(code.join('\n'))}</code></pre></div>`); continue;
      }
      if ((m = l.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/))) { flush(); const n = Math.min(6, m[1].length + 1); out.push(`<h${n}>${I(m[2])}</h${n}>`); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); out.push('<hr>'); i++; continue; }
      if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(ls[i + 1] || '') && ls[i + 1].includes('-') && (ls[i + 1].includes('|') || cells(l).length === 1)) {
        flush(); const head = cells(l), al = cells(ls[i + 1]).map(c => (/^:.*:$/.test(c) ? 'center' : /:$/.test(c) ? 'right' : ''));
        i += 2; const rows = [];
        while (i < ls.length && ls[i].includes('|') && ls[i].trim()) rows.push(cells(ls[i++]));
        const row = (t, r) => `<tr>${head.map((_, k) => `<${t}${al[k] ? ` style="text-align:${al[k]}"` : ''}>${I(r[k] || '')}</${t}>`).join('')}</tr>`;
        out.push(`<div class="table"><table><thead>${row('th', head)}</thead><tbody>${rows.map(r => row('td', r)).join('')}</tbody></table></div>`); continue;
      }
      if (/^\s*>/.test(l)) { flush(); const q = []; while (i < ls.length && /^\s*>/.test(ls[i])) q.push(ls[i++].replace(/^\s*>\s?/, '')); out.push(`<blockquote>${blocks(q)}</blockquote>`); continue; }
      if ((m = l.match(LI))) {
        flush(); const base = m[1].length, ordered = /\d/.test(m[2]), start = parseInt(m[2], 10), items = [];
        while (i < ls.length) {
          const n = ls[i].match(LI);
          if (n && n[1].length <= base + 1 && n[1].length >= base) { if (/\d/.test(n[2]) !== ordered) break; items.push([n[3]]); i++; continue; }
          if (n && n[1].length < base) break;
          if (!ls[i].trim()) { const nx = ls[i + 1] || ''; if (/^\s{2,}\S/.test(nx) || (LI.test(nx) && nx.match(LI)[1].length >= base)) { items.at(-1).push(''); i++; continue; } break; }
          if (!n && !/^\s/.test(ls[i])) { if (/^(#|>|```)/.test(ls[i])) break; }
          items.at(-1).push(ls[i].replace(new RegExp(`^\\s{0,${base + 4}}`), (sp) => sp.slice(Math.min(sp.length, base + (ordered ? 3 : 2))))); i++;
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${items.map(it => {
          const t = it[0].match(/^\[([ xX])\]\s+(.*)/); if (t) it[0] = t[2];
          let h = blocks(it).replace(/^<p>([\s\S]*?)<\/p>/, '$1');
          if (t) h = `<input type="checkbox" disabled${t[1] !== ' ' ? ' checked' : ''}> ${h}`;
          return `<li${t ? ' class="task"' : ''}>${h}</li>`;
        }).join('')}</${tag}>`); continue;
      }
      para.push(l); i++;
    }
    flush(); return out.join('');
  }
  return blocks(lines);
}

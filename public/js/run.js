// Turns a server run into an assistant turn: follows the event stream, survives
// dropped connections by resuming from the last event, and folds events into blocks.
import { api, postJson, withFiles, keepFile } from './data.js';

const last = (a) => a[a.length - 1];
const touch = (b) => { b.v = (b.v || 0) + 1; return b; };

export function apply(turn, ev, chat) {
  if (ev.n < (turn.next || 0)) return;
  turn.next = ev.n + 1;
  if (ev.type !== 'draft') turn.draft = null;
  const B = turn.blocks, tool = (id) => B.findLast(b => b.t === 'tool' && b.id === id);
  switch (ev.type) {
    case 'route': turn.model = ev.modelName; turn.tier = ev.tier; if (ev.title && !chat.named) { chat.title = ev.title; chat.named = true; } break;
    case 'text': case 'reason': {
      let b = last(B); if (b?.t !== ev.type) { b = { t: ev.type, text: '' }; B.push(b); }
      b.text += ev.d; touch(b); break;
    }
    case 'plan': { const b = B.find(x => x.t === 'plan'); if (b) { b.steps = ev.steps; touch(b); } else B.push({ t: 'plan', steps: ev.steps }); break; }
    case 'tool_start': B.push({ t: 'tool', id: ev.id, name: ev.name, args: ev.args, status: 'running' }); break;
    case 'tool_progress': { const b = tool(ev.id); if (b) { b.f = ev.f; touch(b); } break; }
    case 'sub': { const b = tool(ev.id); if (b) { (b.subs ||= [])[ev.i] = { title: ev.title, status: ev.status, text: ev.text || b.subs[ev.i]?.text }; touch(b); } break; }
    case 'tool_end': {
      const b = tool(ev.id); if (!b) break;
      Object.assign(b, { status: ev.ok ? 'done' : 'failed', ms: ev.ms, error: ev.error, sources: ev.sources, model: ev.model, text: ev.text, files: ev.files?.map(f => f.handle), recs: ev.files });
      for (const f of ev.files || []) { chat.files[f.handle] = f; keepFile(f, chat.id).catch(e => console.warn('keep file', e)); }
      touch(b); break;
    }
    case 'approval': { const b = tool(ev.call); if (b) { b.approval = { id: ev.id, label: ev.label, cost: ev.cost }; touch(b); } break; }
    case 'approval_done': { const b = B.find(x => x.approval?.id === ev.id); if (b) { delete b.approval; touch(b); } break; }
    case 'steered': B.push({ t: 'steer', text: ev.text }); if (turn.queued) turn.queued = turn.queued.filter(q => q !== ev.text); break;
    case 'step': turn.steps = ev.used; turn.max = ev.max; break;
    case 'draft': turn.draft = ev; break;
    case 'cost': turn.cost = ev.usd; break;
    case 'limit': B.push({ t: 'note', text: ev.why === 'steps' ? 'Tool call limit reached. Wrapping up.' : 'Spending limit reached. Wrapping up.' }); break;
    case 'fallback': turn.model = ev.to; B.push({ t: 'note', text: `${ev.from} was unavailable, so ${ev.to} took over.` }); break;
    case 'notice': B.push({ t: 'note', text: ev.text }); break;
    case 'done':
      turn.status = ev.status; turn.cost = ev.cost; turn.ms = ev.ms; if (ev.error) turn.error = ev.error;
      for (const b of B) if (b.t === 'tool' && b.status === 'running') { b.status = 'stopped'; delete b.approval; touch(b); }
      turn.queued = []; break;
  }
}

export async function start(turn, chat, payload) {
  const r = await withFiles(() => postJson('/api/agent/runs', { chatId: chat.id, files: Object.values(chat.files), ...payload }));
  turn.runId = r.id; turn.max = r.maxSteps; turn.next = 0;
}

const wake = new Set();
addEventListener('online', () => wake.forEach(f => f()));
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake.forEach(f => f()); });
const pause = (ms) => new Promise(r => { const f = () => { clearTimeout(t); wake.delete(f); r(); }; const t = setTimeout(f, ms); wake.add(f); });

export async function follow(turn, chat, changed) {
  let misses = 0;
  while (turn.status === 'running') {
    try {
      const res = await api(`/api/agent/runs/${turn.runId}/events?from=${turn.next || 0}`);
      const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
      // The server sends a heartbeat every 15 s, so silence means a dead socket.
      for (;;) {
        let t; const { value, done } = await Promise.race([rd.read(), new Promise((_, no) => { t = setTimeout(() => { rd.cancel().catch(() => {}); no(new Error('stalled')); }, 45_000); })]).finally(() => clearTimeout(t));
        if (done) break;
        misses = 0; buf += dec.decode(value, { stream: true });
        const parts = buf.split('\n\n'); buf = parts.pop();
        for (const p of parts) if (p.startsWith('data: ')) apply(turn, JSON.parse(p.slice(6)), chat);
        turn.offline = false; changed();
      }
      if (turn.status === 'running') await pause(500);
    } catch (e) {
      if (e.status === 404) { turn.status = 'error'; turn.error = { message: 'The server restarted while this was running, so it stopped here. Anything already made is saved.' }; break; }
      misses++; turn.offline = misses > 1; changed();
      await pause(Math.min(1000 * 2 ** misses, 15_000));
    }
  }
  turn.offline = false; changed();
}
export const stop = (turn) => postJson(`/api/agent/runs/${turn.runId}/stop`, {});
export const approve = (turn, approval, ok) => postJson(`/api/agent/runs/${turn.runId}/approve`, { approval, ok });
export const steer = (turn, text) => postJson(`/api/agent/runs/${turn.runId}/steer`, { text });

// ── direct chat with one model ──
export async function streamChat(turn, body, changed, signal) {
  const t0 = performance.now(); let first, usage, cost, cites;
  const add = (t, d) => { first ||= performance.now(); let b = last(turn.blocks); if (b?.t !== t) turn.blocks.push(b = { t, text: '' }); b.text += d; touch(b); };
  const r = await api('/api/chat', { method: 'POST', body, signal });
  const eat = (l) => {
    if (!l.startsWith('data:')) return; let j; try { j = JSON.parse(l.slice(5)); } catch { return; }
    if (j.error) throw new Error(j.error.message || j.error);
    if (j.usage) usage = j.usage; if (j.cost) cost = j.cost.usd;
    if (j.venice_parameters?.web_search_citations?.length) cites = j.venice_parameters.web_search_citations;
    const d = j.choices?.[0]?.delta || j.choices?.[0]?.message || {};
    const think = d.reasoning_content || d.reasoning;
    if (think) add('reason', think); if (d.content) add('text', d.content);
    if (j.choices?.[0]?.finish_reason === 'length') turn.cut = true;
  };
  if ((r.headers.get('content-type') || '').includes('json')) eat('data:' + await r.text());
  else {
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(eat); changed(); }
    if (buf) eat(buf);
  }
  if (cites) turn.sources = cites.map(c => ({ title: c.title, url: c.url }));
  const end = performance.now(), out = usage?.completion_tokens;
  turn.metrics = { ttft: first && first - t0, tps: out && first && end > first ? out / ((end - first) / 1000) : null, tokens: usage?.total_tokens };
  turn.cost = cost; turn.ms = end - t0;
  if (turn.cut) turn.blocks.push({ t: 'note', text: 'The reply hit its output limit. Raise “Max output tokens” or ask it to continue.' });
  if (!turn.blocks.some(b => b.t === 'text')) throw new Error('The model returned an empty reply.');
}

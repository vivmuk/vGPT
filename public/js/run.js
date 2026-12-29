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
    case 'route': turn.routing = { mediaEnabled: ev.mediaEnabled, why: ev.why, source: ev.source, id: ev.model }; turn.model = ev.modelName; turn.tier = ev.tier; if (ev.title && !chat.named) { chat.title = ev.title; chat.named = true; } if (ev.router) turn.router = { model: ev.router, usd: ev.routerUsd }; break;
    case 'text': case 'reason': {
      let b = last(B); if (b?.t !== ev.type) { b = { t: ev.type, text: '' }; B.push(b); }
      b.text += ev.d; touch(b); break;
    }
    case 'plan': { const b = B.find(x => x.t === 'plan'); if (b) { b.steps = ev.steps; touch(b); } else B.push({ t: 'plan', steps: ev.steps }); break; }
    case 'tool_start': B.push({ t: 'tool', at: ev.at, id: ev.id, name: ev.name, args: ev.args, status: 'running' }); break;
    // What each model call cost and took, attached to the thinking that came out of it.
    case 'model': {
      turn.chatFiltered = ev.filtered;
      let b = last(B);
      if (b?.t === 'text' && !b.text.trim()) b = B.at(-2);
      if (b?.t === 'text') b = B.slice(turn.mark || 0).findLast(x => x.t === 'reason' && !x.use);
      else if (b?.t !== 'reason' || b.use) B.push(b = { t: 'reason', text: '' });
      const { type, n, ...use } = ev;
      if (b) { b.use = use; touch(b); } else B.splice(Math.max(0, B.length - 1), 0, { t: 'reason', use, text: '' }); // keep the call before its reply
      turn.mark = B.length; break;
    }
    // A restart cut a model call short. It is asked again, so drop what it had half said.
    case 'resumed': for (const x of B) if (x.approval) { delete x.approval; touch(x); } while (B.length > (turn.mark || 0) && ['text', 'reason'].includes(last(B).t)) B.pop(); break;
    case 'chat_end':
      turn.metrics = ev.metrics; if (ev.sources?.length) turn.sources = ev.sources;
      if (ev.cut) B.push({ t: 'note', text: 'The reply hit its output limit. Raise “Max output tokens” or ask it to continue.' }); break;
    case 'tool_progress': { const b = tool(ev.id); if (!b) break; if ('f' in ev) b.f = ev.f; if (ev.note) b.note = ev.note; if (ev.model) { b.model = ev.model; b.modelId = ev.modelId; } touch(b); break; }
    case 'sub': { const b = tool(ev.id); if (b) { (b.subs ||= [])[ev.i] = { title: ev.title, model: ev.model || b.subs[ev.i]?.model, status: ev.status, text: ev.text || b.subs[ev.i]?.text, log: b.subs[ev.i]?.log || [] }; touch(b); } break; }
    case 'sub_log': { const b = tool(ev.id), s = b?.subs?.[ev.i]; if (s) { const { type, id, i, n, ...e } = ev; s.log.push(e); touch(b); } break; }
    case 'tool_end': {
      const b = tool(ev.id); if (!b) break;
      Object.assign(b, { status: ev.ok ? 'done' : 'failed', ms: ev.ms, error: ev.error, media: ev.media, sources: ev.sources, model: ev.model, modelId: ev.modelId, why: ev.why, text: ev.text, out: ev.out, cost: ev.cost, files: ev.files?.map(f => f.handle), recs: ev.files });
      for (const f of ev.files || []) { chat.files[f.handle] = f; keepFile(f, chat.id).catch(e => console.warn('keep file', e)); }
      touch(b); break;
    }
    case 'approval': { let b = tool(ev.call);
      if (!b) B.push(b = { t: 'note', text: ev.label });
      b.approval = { id: ev.id, label: ev.label, cost: ev.cost, projected: ev.projected, limit: ev.limit }; touch(b); break; }
    case 'approval_done': { const b = B.find(x => x.approval?.id === ev.id); if (b) { b.decision = { ...b.approval, ok: ev.ok }; delete b.approval; touch(b); } break; }
    case 'steered': B.push({ t: 'steer', text: ev.text }); if (turn.queued) turn.queued = turn.queued.filter(q => q !== ev.text); break;
    case 'step': turn.steps = ev.used; turn.max = ev.max; if (turn.low) turn.low.left = ev.max - ev.used; break;
    case 'low': turn.low = { left: ev.left, add: ev.add }; break;
    case 'more':
      turn.max = ev.max; turn.low = null; turn.limit = null; turn.more = 0; B.push({ t: 'note', text: `Added ${ev.add} tool calls.` }); turn.mark = B.length;
      if (ev.reopen) { turn.status = 'running'; delete turn.error; } break;
    case 'draft': turn.draft = ev; break;
    case 'cost': turn.cost = ev.usd; break;
    case 'limit': turn.limit = ev.why; turn.low = null; B.push({ t: 'note', text: ev.why === 'steps' ? 'Tool call limit reached. Wrapping up.' : 'Spending limit reached. Wrapping up.' }); break;
    case 'fallback': turn.model = ev.to; B.push({ t: 'note', text: `${ev.from} was unavailable, so ${ev.to} took over.` }); break;
    case 'notice': B.push({ t: 'note', text: ev.text }); break;
    case 'done':
      turn.low = null; turn.more = ev.more; turn.status = ev.status; turn.cost = ev.cost; turn.ms = ev.ms; if (ev.error) turn.error = ev.error;
      for (const b of B) if (b.approval) { delete b.approval; touch(b); }
      for (const b of B) if (b.t === 'tool' && b.status === 'running') { b.status = 'stopped'; delete b.approval; touch(b); }
      turn.queued = []; break;
  }
}

// The id is chosen here and saved first, so a run started a moment before the
// page closed can still be found, and a lost reply can be asked for again.
export async function start(turn, chat, payload) {
  for (let tries = 0; ; tries++) {
    try {
      const r = await withFiles(() => postJson('/api/agent/runs', { id: turn.runId, chatId: chat.id, files: Object.values(chat.files), ...payload }));
      turn.max = r.maxSteps; return;
    } catch (e) { if (!e.offline || tries >= 3) throw e; await pause(1000 * 2 ** tries); }
  }
}

const wake = new Set();
let left = 0;
const awake = () => wake.forEach(f => f());
addEventListener('online', awake);
// Phones freeze sockets in the background, so reconnect at once on return rather than wait for a timeout.
document.addEventListener('visibilitychange', () => { if (document.hidden) left = Date.now(); else if (Date.now() - left > 3000) awake(); });
const pause = (ms) => new Promise(r => { const f = () => { clearTimeout(t); wake.delete(f); r(); }; const t = setTimeout(f, ms); wake.add(f); });

export async function follow(turn, chat, changed) {
  let misses = 0;
  while (turn.status === 'running') {
    let cut;
    try {
      const res = await api(`/api/agent/runs/${turn.runId}/events?from=${turn.next || 0}`);
      const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
      cut = () => rd.cancel().catch(() => {}); wake.add(cut);
      // The server sends a heartbeat every 15 s, so silence means a dead socket.
      for (;;) {
        let t; const { value, done } = await Promise.race([rd.read(), new Promise((_, no) => { t = setTimeout(() => { cut(); no(new Error('stalled')); }, 45_000); })]).finally(() => clearTimeout(t));
        if (done) break;
        misses = 0; buf += dec.decode(value, { stream: true });
        const parts = buf.split('\n\n'); buf = parts.pop();
        for (const p of parts) if (p.startsWith('data: ')) apply(turn, JSON.parse(p.slice(6)), chat);
        turn.offline = false; changed();
      }
      wake.delete(cut);
      if (turn.status === 'running') await pause(300);
    } catch (e) {
      wake.delete(cut);
      if (e.status === 404 || e.status === 401) {
        turn.status = 'error'; turn.error = e.status === 401 ? { message: e.message, code: 'key' } : { message: 'This run is no longer on the server, so it stopped here. Anything already made is saved.' }; break;
      }
      misses++; turn.offline = misses > 1; changed();
      await pause(Math.min(1000 * 2 ** misses, 15_000));
    }
  }
  turn.offline = false; changed();
}
export const stop = (turn) => postJson(`/api/agent/runs/${turn.runId}/stop`, {});
export const approve = (turn, approval, ok) => postJson(`/api/agent/runs/${turn.runId}/approve`, { approval, ok });
export const extend = (turn) => postJson(`/api/agent/runs/${turn.runId}/extend`, {});
export const steer = (turn, text) => postJson(`/api/agent/runs/${turn.runId}/steer`, { text });

export const forget = (turn) => api(`/api/agent/runs/${turn.runId}`, { method: 'DELETE' });

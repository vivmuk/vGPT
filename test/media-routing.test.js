const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pickMedia, videoKind, referenceVideoSpec } = require('../lib/router');
const { execute } = require('../lib/tools');

const model = (id, type, constraints = {}, privacy = 'private') => ({ id, type, model_spec: { name: id, constraints, privacy, pricing: { generation: {usd: .05}, inpaint: {usd: .05} } } });
const video = (id, constraints = {}, privacy) => model(id, 'video', { durations: ['5s','8s'], resolutions: ['720p'], aspect_ratios: ['16:9'], ...constraints }, privacy);
const grok = video('grok-imagine-reference-to-video-private', {model_type:'reference-to-video'});
const seedance = video('seedance-2-5-reference-to-video-basic', {model_type:'reference-to-video'}, 'anonymized');
const i2v = video('wan-3-0-image-to-video', {model_type:'image-to-video'});
const text = video('wan-3-0-text-to-video', {model_type:'text-to-video'});
const img = model('qwen-image-3', 'image');
const edit = model('nano-banana-2-edit', 'inpaint');
function context(settings = {}, models = [grok, seedance, i2v, text, img, edit]) {
  const calls = [];
  return { calls, models, settings, direct: true, files: new Map([['img_1', {handle:'img_1', id:'x', mime:'image/png', kind:'image'}]]), store: {read: async () => Buffer.from('example'), put: async (buffer, meta) => ({id:'saved', size:buffer.length, name:meta.name})}, gate: async () => {}, spend: () => {}, progress: () => {},
    venice: {json: async (endpoint, body) => { calls.push({endpoint,body}); return endpoint.endsWith('quote') ? {quote:.1} : {queue_id:'job'}; }, pollJob: async () => ({buffer: Buffer.from('clip'), mime:'video/mp4'}), request: async (endpoint, {body}) => { calls.push({endpoint,body}); return {headers:new Headers(), json:async()=>({images:[Buffer.from('image').toString('base64')]})}; }, binary: async (endpoint,body) => { calls.push({endpoint,body}); return {buffer:Buffer.from('image'),mime:'image/png'}; }} };
}
test('catalog router differentiates incompatible video workflows', () => {
  assert.equal(videoKind(grok), 'reference');
  assert.equal(videoKind(i2v), 'image-to-video');
  assert.equal(videoKind(text), 'text-to-video');
  assert.equal(pickMedia([grok, i2v, text], 'video', {reference:true}), grok);
  assert.equal(pickMedia([grok, i2v, text], 'video', {fromImage:true}), i2v);
  assert.equal(pickMedia([grok, i2v, text], 'video'), text);
  assert.equal(referenceVideoSpec(seedance).nonPersonOnly, true);
});
test('private-only never falls back to other privacy tiers', () => {
  const outside = model('test-image', 'image', {}, 'anonymized');
  assert.equal(pickMedia([outside], 'image', {privateOnly:true}), null);
});
test('reference generation requires rights confirmation before charges', async () => {
  const ctx = context();
  await assert.rejects(execute.generate_video({prompt:'animate',reference_images:['img_1']},ctx), /permission has not been confirmed/);
  await assert.rejects(execute.edit_image({prompt:'change the sky',images:['img_1']},ctx), /permission has not been confirmed/);
  assert.equal(ctx.calls.length,0);
});
test('reference generation uses correct reference array, not first-frame field', async () => {
  const ctx=context({referenceRights:true,referenceSubject:'person'});
  const res=await execute.generate_video({prompt:'A person walks through a park',reference_images:['img_1']},ctx);
  const q=ctx.calls.find(c=>c.endpoint==='/video/queue');
  assert.equal(q.body.model,grok.id);
  assert.equal(q.body.reference_image_urls.length,1);
  assert.match(q.body.reference_image_urls[0],/^data:image\/png;base64,/);
  assert.equal(q.body.image_url,undefined);
  assert.equal(ctx.calls.at(-1).endpoint,'/video/complete');
  assert.equal(res.files[0].kind,'video');
});
test('public Seedance reference workflow cannot receive declared person or unknown media', async () => {
  for(const refSubject of ['person','unknown']){
    const ctx=context({referenceRights:true,referenceSubject:refSubject});
    await assert.rejects(execute.generate_video({prompt:'walk',reference_images:['img_1'],model:seedance.id},ctx),/does not support these references/);
    assert.equal(ctx.calls.length,0);
  }
});
test('public Seedance accepts rights-confirmed non-person references', async () => {
  const ctx=context({referenceRights:true,referenceSubject:'non-person'});
  await execute.generate_video({prompt:'A lake at dawn',reference_images:['img_1'],model:seedance.id},ctx);
  assert.equal(ctx.calls.find(c=>c.endpoint==='/video/queue').body.model,seedance.id);
});
test('explicit unavailable model does not silently route to a different model', async () => {
  const ctx=context();
  await assert.rejects(execute.generate_image({prompt:'a cabin',model:'not-real'},ctx),/not available/);
  assert.equal(ctx.calls.length,0);
});
test('image preference travels to Venice without raw parameter override', async () => {
  const ctx=context({safeMode:true});
  await execute.generate_image({prompt:'a cabin',model:img.id,params:{safe_mode:false,model:'wrong'}},ctx);
  assert.equal(ctx.calls[0].body.safe_mode,true);
  assert.equal(ctx.calls[0].body.model,img.id);
});
test('provider quote policy errors do not queue a paid video', async () => {
  const ctx=context();
  ctx.venice.json=async (endpoint,body)=>{ctx.calls.push({endpoint,body}); const e=new Error('Content policy');e.status=422;throw e;};
  await assert.rejects(execute.generate_video({prompt:'a sunset'},ctx),/Content policy/);
  assert.deepEqual(ctx.calls.map(c=>c.endpoint),['/video/quote']);
});
test('valid first-frame and text video requests still use their distinct API schemas', async () => {
  const ctx=context({referenceRights:true});
  await execute.generate_video({prompt:'a lake',image:'img_1'},ctx);
  const first=ctx.calls.find(c=>c.endpoint==='/video/queue');
  assert.equal(first.body.model,i2v.id);assert.match(first.body.image_url,/^data:/);
  const ctx2=context();await execute.generate_video({prompt:'a lake'},ctx2);
  assert.equal(ctx2.calls.find(c=>c.endpoint==='/video/queue').body.model,text.id);
});

test('public Seedance first-frame workflow rejects unclassified or person references', async () => {
  const firstFrame = video('seedance-2-5-image-to-video-basic', {model_type:'image-to-video'}, 'anonymized');
  for (const subject of ['person','unknown']) {
    const ctx=context({referenceRights:true,referenceSubject:subject}, [firstFrame]);
    await assert.rejects(execute.generate_video({prompt:'animate',image:'img_1',model:firstFrame.id},ctx),/does not support person-bearing/);
    assert.equal(ctx.calls.length,0);
  }
});
test('a policy rejection stops retrying media in the same agent run', async () => {
  const { Run } = require('../lib/agent');
  const r = new Run({ id:'test', key:'mock', store: {}, input:{settings:{}}, limits:{maxSteps:50,budget:5}});
  r.models = [img];
  let sent=0;
  r.venice = {request: async () => {sent++;return {headers:new Headers({'x-venice-is-content-violation':'true'})};}};
  const call = (id, prompt) => ({id,function:{name:'generate_image',arguments:JSON.stringify({prompt})}});
  const first = await r.callTool(call('a','example'));
  assert.equal(first.ok,false); assert.match(first.text,/content policy/);
  const later=await r.callTool(call('b','different phrasing'));
  assert.equal(later.ok,false); assert.match(later.text,/already occurred/);
  assert.equal(sent,1);
  const ends = r.events.filter(e => e.type === 'tool_end');
  assert.equal(ends[0].media.policy,true);
  assert.equal(ends[0].media.stage,'generate');
  assert.equal(ends[1].media.stage,'local');
});

test('manual media choices cannot use an abliterated model', async()=>{
  const blocked=model('example','image'); blocked.model_spec.name='Example Abliterated';
  const ctx=context({},[blocked]);
  assert.equal(pickMedia([blocked],'image'),null);
  await assert.rejects(execute.generate_image({model:blocked.id,prompt:'a cabin'},ctx),/not available/);
  assert.equal(ctx.calls.length,0);
});
test('report separates a chat answer, local issues, provider rejection and unknown receipt',async()=>{
  const {mediaSummary, showMediaNote}=await import('../public/js/report.js');
  const t={mode:'agent',model:'Lead',blocks:[]};
  assert.equal(showMediaNote(t,'The portrait is off the table.',''),true);
  assert.match(mediaSummary(t),/Lead.*No image/);
  t.routing={mediaEnabled:false};
  assert.match(mediaSummary(t),/disabled/);
  t.chatFiltered=true;
  assert.match(mediaSummary(t),/chat content filter/);
  t.chatFiltered=false;
  const b={t:'tool',name:'generate_image',status:'failed',modelId:'img'};
  t.blocks.push(b);
  assert.match(mediaSummary(t),/unknown/);
  b.media={stage:'local'};
  assert.match(mediaSummary(t),/before submission/);
  b.media={stage:'generate'};
  assert.match(mediaSummary(t),/unconfirmed/);
  b.media={stage:'generate',policy:true,http:422};
  assert.match(mediaSummary(t),/img.*Venice reported.*422/);
  b.media={stage:'quote',policy:true};b.name='generate_video';
  assert.match(mediaSummary(t),/No video queued/);
  b.status='done';assert.equal(showMediaNote(t,'Done','generate a video'),false);
});

test('compare only matching first-frame quotes, use lowest resolution and queue one job', async () => {
  const opts = { durations:['5s','10s'], resolutions:['1080p','360p','720p'], aspect_ratios:['4:5'], audio_configurable:true };
  const cheap = video('lean-image-to-video',opts);
  const ctx = context({referenceRights:true,privateOnly:true}, [
    video('full-image-to-video',opts), cheap, video('public-image-to-video',opts,'anonymized'),
    video('blocked-abliterated-image-to-video',opts), video('wrong-text-to-video',opts), i2v
  ]);
  ctx.direct = false;
  const original = ctx.venice.json;
  ctx.venice.json = async (url,body) => {
    const res = await original(url,body);
    return url.endsWith('quote') ? {quote:body.model === cheap.id ? .08 : 1.3} : res;
  };
  await execute.generate_video({image:'img_1',prompt:'Move across the lake',duration_seconds:10,aspect_ratio:'4:5'},ctx);
  const quoted = ctx.calls.filter(c=>c.endpoint.endsWith('quote')).map(c=>c.body);
  assert.equal(quoted.length,2);
  assert.ok(quoted.every(b => b.audio === false && b.duration === '10s' && b.resolution === '360p' && !b.image_url && !b.prompt));
  const queued = ctx.calls.filter(c=>c.endpoint.endsWith('/queue'));
  assert.equal(queued.length,1);
  assert.equal(queued[0].body.model,cheap.id);
  for (const [k,v] of Object.entries(quoted.find(b=>b.model===cheap.id))) assert.equal(queued[0].body[k],v);
  assert.equal(ctx.videoDecision.quote,.08);
  assert.equal(ctx.selected,cheap);
});
test('image input surcharge is included even on a single edit',async()=>{
  const m=model('edit','inpaint');m.model_spec.pricing.inputImages={included:0,additional:{usd:.025}};
  const c=context({referenceRights:true},[m]);
  let held; c.gate=async x=>{held=x.cost;};
  await execute.edit_image({images:['img_1'],prompt:'Add clouds'},c);
  assert.ok(Math.abs(held-.075)<1e-9);
  assert.equal(c.calls[0].endpoint,'/image/edit');
  assert.equal(c.calls[0].body.model,m.id);
});
const makeRun = (settings={}) => new (require('../lib/agent').Run)({id:'test',input:{settings},store:{},limits:{maxSteps:50,budget:5}});
test('no video is queued from a failed edit on a vague follow-up or a parallel edit',async()=>{
  const request={id:'vid',function:{name:'generate_video',arguments:JSON.stringify({image:'img_1',prompt:'pan'})}};
  const r=makeRun({failedEditFrames:['img_1']});
  assert.match((await r.callTool(request)).text,/original frame/);
  const other=makeRun();
  other.batch={calls:[request,{function:{name:'edit_image',arguments:'{"images":["img_1"]}'}}]};
  assert.match((await other.callTool(request)).text,/Wait for the image edit/);
});
test('one approval over one dollar including parallel holds, unknown job still asks',async()=>{
  const r=makeRun(),a=r.toolContext('a'),b=r.toolContext('b'),c=r.toolContext('c');
  assert.equal(r.approveOver,1);
  await a.gate({cost:.8}); await b.gate({cost:.2});
  assert.equal(r.approvals.size,0);
  const pending=Promise.all([a.gate({cost:.01}),b.gate({cost:.09})]);
  assert.equal(r.approvals.size,1);
  assert.equal(r.events.at(-1).projected,1.01);
  r.approvals.values().next().value(true);
  await pending;
  await c.gate({cost:.1});
  assert.equal(r.approvals.size,0);
  const unknown=c.gate({always:true});
  assert.equal(r.approvals.size,1);r.approvals.values().next().value(false);
  await assert.rejects(unknown,/declined/);
});
test('sub-cent DIEM and token estimates have six significant digits',async()=>{
  const {usd}=await import('../public/js/util.js'), {chatCost}=require('../lib/router');
  assert.equal(usd(chatCost({cost:{usd:0,diem:0.00000012345678}})),'$0.000000123457');
  assert.equal(usd(chatCost({cost:{usd:0.01,diem:.001}})),'$0.011');
  assert.equal(usd(chatCost({cost:{usd:0},usage:{prompt_tokens:2}}, {model_spec:{pricing:{input:{usd:.1}}}})),'$0.0000002');
});
test('report links the unchanged input and failed model even for older records',async()=>{
  const {tally,sourceTrail,traceMarkdown}=await import('../public/js/report.js');
  const b={t:'tool',name:'generate_video',model:'Motion',args:{image:'img_1'},status:'done'};
  const t={role:'assistant',blocks:[b]};
  const prior={role:'assistant',blocks:[{t:'tool',name:'generate_image',model:'Photo',files:['img_1']},
    {t:'tool',name:'edit_image',status:'failed',modelId:'failed-editor',args:{images:['img_1']}}]};
  const chat={turns:[prior,t]};
  assert.match(sourceTrail(chat,t,b),/Photo.*failed-editor.*unchanged/);
  assert.equal(tally(prior).models[1].model,'failed-editor');
  assert.match(traceMarkdown(chat,[prior]),/failed-editor/);
});

test('simultaneous identical quote inputs share only the in-flight lookup',async()=>{
  const shared = new Map(), a=context({},[text]), b=context({},[text]);
  a.videoQuotes=b.videoQuotes=shared;
  await Promise.all([a,b].map((ctx,i)=>execute.generate_video({prompt:'example '+i},ctx)));
  assert.equal([...a.calls,...b.calls].filter(c=>c.endpoint==='/video/quote').length,1);
  assert.equal([...a.calls,...b.calls].filter(c=>c.endpoint==='/video/queue').length,2);
  assert.equal(shared.size,0);
});
test('chat near the threshold requests one approval and releases its estimate',async()=>{
  const r=makeRun();
  r.cost=.9999;
  const pending=r.chatHold({id:'text',model_spec:{pricing:{input:{usd:1},output:{usd:2}}}},
    {messages:[{role:'user',content:'hello'}],max_completion_tokens:4000});
  assert.equal(r.approvals.size,1);
  r.approvals.values().next().value(true);
  const release=await pending;
  assert.ok(r.reserved>0);
  release();
  assert.equal(r.reserved,0);
  assert.equal(r.cost,.9999);
});

const adultModel = (id, type) => { const m = model(id, type); m.model_spec.uncensored = true; return m; };
test('adult requests require the 18+ settings attestation before any provider call', async () => {
  const lustify = adultModel('lustify-v8', 'image');
  const ctx = context({}, [lustify]);
  await assert.rejects(execute.generate_image({ prompt: 'a nude adult woman' }, ctx), /Adult content is turned off/);
  await assert.rejects(execute.generate_image({ prompt: 'her portrait', adult: true }, ctx), /Adult content is turned off/);
  assert.equal(ctx.calls.length, 0);
});
test('adult stills route to the most-uncensored model with the blur filter off', async () => {
  const lustify = adultModel('lustify-v8', 'image'); lustify.model_spec.traits = ['most_uncensored'];
  const plain = model('plain-image', 'image');
  const ctx = context({ adultContent: true, adultConsentAt: Date.now(), safeMode: true }, [plain, lustify]);
  await execute.generate_image({ prompt: 'a nude adult woman', quality: 'best' }, ctx);
  const body = ctx.calls[0].body;
  assert.equal(body.model, 'lustify-v8');
  assert.equal(body.safe_mode, false);
  assert.equal(ctx.adult, true);
});
test('adult edits use the uncensored editor and require the same attestation', async () => {
  const unc = adultModel('qwen-edit-uncensored', 'inpaint');
  const plainEdit = model('safe-edit', 'inpaint');
  const attempt = context({ referenceRights: true }, [plainEdit, unc]);
  await assert.rejects(execute.edit_image({ images: ['img_1'], prompt: 'make her nude' }, attempt), /Adult content is turned off/);
  assert.equal(attempt.calls.length, 0);
  const ctx = context({ referenceRights: true, adultContent: true, adultConsentAt: Date.now(), safeMode: true }, [plainEdit, unc]);
  await execute.edit_image({ images: ['img_1'], prompt: 'make her nude' }, ctx);
  assert.equal(ctx.calls[0].endpoint, '/image/edit');
  assert.equal(ctx.calls[0].body.model, 'qwen-edit-uncensored');
  assert.equal(ctx.calls[0].body.safe_mode, false);
});
test('adult intent is local and follows saved file lineage', async () => {
  const { adultIntent } = require('../lib/router');
  assert.equal(adultIntent('a cabin in the woods'), false);
  assert.equal(adultIntent('a nude adult woman'), true);
  const lustify = adultModel('lustify-v8', 'image'), unc = adultModel('qwen-edit-uncensored', 'inpaint');
  const ctx = context({ adultContent: true, adultConsentAt: Date.now(), referenceRights: true }, [lustify, unc]);
  ctx.files.set('img_1', { ...ctx.files.get('img_1'), adult: true, prompt: 'saved adult frame' });
  await execute.edit_image({ images: ['img_1'], prompt: 'brighten the room' }, ctx);
  assert.equal(ctx.calls[0].body.model, 'qwen-edit-uncensored');
  assert.equal(ctx.calls[0].body.safe_mode, false);
});
test('adult settings without a timestamp are ignored', () => {
  const r = makeRun({ adultContent: true });
  assert.equal(r.settings.adultContent, false);
  assert.equal(r.settings.adultConsentAt, null);
  const ok = makeRun({ adultContent: true, adultConsentAt: Date.now() });
  assert.equal(ok.settings.adultContent, true);
});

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

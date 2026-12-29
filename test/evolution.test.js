const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os'), path = require('node:path');
const E = require('../lib/evolution');
const { pickText, pickMedia, routeRequest, pickTeam } = require('../lib/router');
const { probe, schedule } = require('../lib/probes');
const model = (id, price = 1, created = 1, extra = {}) => ({ id, created, type:'text', model_spec:{
  privacy:'private', capabilities:{supportsFunctionCalling:true}, pricing:{input:{usd:price},output:{usd:price}}, ...extra
}});
let dir;
before(async()=>{dir=await fs.mkdtemp(path.join(os.tmpdir(),'vgpt-routing-'));});
after(async()=>{await fs.rm(dir,{recursive:true,force:true});});
async function make(t, models, shared = false) {
  const p = await E.openProfile(t.name.replace(/[^a-z0-9]/gi,''),dir,shared);
  E.install(p,models);
  t.after(async()=>{clearTimeout(p.timer); clearTimeout(p.invalidate);await p.writes.catch(()=>{});});
  return p;
}
test('monthly limits preserve whole cents and round sub-cent inputs down', async t=>{
  const p=await make(t,[model('a')]);
  await E.configure(p,{budget:.29});
  assert.equal(p.data.settings.budget,.29);
  await E.configure(p,{budget:1.239});
  assert.equal(p.data.settings.budget,1.23);
});
test('speed avoids classification requests while balanced preserves the original router',async t=>{
  const list=[model('fast'),model('better')],p=await make(t,list);
  let n=0;
  const api={chatOnce:async()=>{n++;return {content:'{"tier":"max"}'}}};
  assert.equal((await routeRequest(api,list,{text:'Rewrite my message'})).tier,'fast');
  assert.equal((await routeRequest(api,list,{text:'debug this architecture'})).tier,'max');
  assert.equal(n,0);
  await E.configure(p,{goal:'balanced'});
  assert.equal((await routeRequest(api,list,{text:'Analyze a spreadsheet'})).tier,'max');
  assert.equal(n,1);
});
test('hard constraints precede score and swarm can choose distinct models',async t=>{
  const list=[model('normal'),model('beta',.01,999,{beta:true}),model('partner',.01,5,{privacy:'anonymized'}),model('offline',.001,4,{offline:true}),model('old',.003,7,{deprecation:'soon'}), model('other',2)];
  const p=await make(t,list); await E.configure(p,{goal:'cost'});
  assert.equal(pickText(list,'balanced').id,'partner');
  assert.equal(pickText(list,'balanced',{privateOnly:true}).id,'normal');
  assert.equal(pickText(list,'balanced',{needVision:true}),null);
  assert.equal(new Set(pickTeam(list,'reasoning',3,{privateOnly:true}).map(m=>m.id)).size,2);
  await E.configure(p,{beta:true});assert.equal(pickText(list,'fast',{privateOnly:true}).id,'beta');
});
test('catalog differences, release preference and paused adoption persist across restart',async t=>{
  const p=await make(t,[model('a'),model('removed')]);
  await E.configure(p,{discover:false,release:'newest'});
  const list=[model('a',2),model('latest',1,1750000000)];
  E.install(p,list);
  assert.equal(pickText(list,'balanced').id,'a');
  assert.deepEqual(E.view(p).paused,['latest']);
  assert.deepEqual(p.data.events.slice(0,3).map(e=>e.action),['Removed','Discovered','Updated']);
  await E.configure(p,{discover:true});assert.equal(pickText(list,'balanced').id,'latest');
  const restored=await E.openProfile(path.basename(p.file,'.json'),dir);
  assert.equal(restored.data.settings.release,'newest');
  assert.ok(restored.data.events.length>=4);
});
test('warm rankings are reused, invalidate on feedback, ignore feedback when paused',async t=>{
  const list=[model('a'),model('b')],p=await make(t,list);
  assert.equal(pickText(list,'writing').id,'b');
  const cached = [...p.cache.values()][0];pickText(list,'writing');
  assert.equal([...p.cache.values()][0],cached);
  E.rate(p,'a',1);assert.equal(pickText(list,'writing').id,'a');
  for(let i=0;i<6;i++) E.observe(list,list[0],false);
  p.cache.clear(); assert.equal(pickText(list,'writing').id,'b');
  await E.configure(p,{learn:false});E.observe(list,list[0],true,234,1);
  assert.equal(p.data.stats.a.ok,0);assert.equal(E.rate(p,'b',-1),false);
});
test('steady observed speed changes rankings, while a single timing cannot win',async t=>{
  const list=[model('a'),model('b')],p=await make(t,list);
  E.observe(list,list[0],true,10);assert.equal(pickText(list,'research').id,'b');
  for(let i=0;i<4;i++) { E.observe(list,list[0],true,100);E.observe(list,list[1],true,9000); }
  p.cache.clear();assert.equal(pickText(list,'research').id,'a');
});
test('per-request media constraints survive reuse of the same ranking',async t=>{
  const list=['a','b'].map(id=>({...model(id),type:'inpaint'}));
  await make(t,list);
  for(const id of ['b','a','b'])assert.equal(pickMedia(list,'inpaint',{needs:m=>m.id===id}).id,id);
});
test('benchmarks are disabled by default, serialized and charged against a persistent budget',async t=>{
  const list=[model('candidate',1,Date.now()),model('external',1,Date.now(),{privacy:'anonymized'})],p=await make(t,list);
  let sent=0;
  const client={json:async (url,body,opts)=>{
    if (url==='/api_keys/rate_limits') return {data:{balances:{DIEM:1}}};
    assert.equal(body.model,'candidate');assert.equal(opts.retries,0);assert.equal(body.messages.length,1);
    sent++;return {choices:[{message:{content:'99'}}],cost:{diem:.009,usd:0}};
  }};
  assert.equal(await probe(p,'example',client),false);
  await E.configure(p,{benchmark:true,budget:.01});
  p.active=1;assert.equal(await probe(p,'example',client),false);
  p.active=0;
  await Promise.all([probe(p,'example',client),probe(p,'example',client)]);
  assert.equal(sent,1);assert.equal(p.data.probes.candidate.passed,1);
  p.data.lastCheck-=E.WEEK;assert.equal(await probe(p,'example',client),false);
  assert.equal(sent,1);
  const disk=await fs.readFile(p.file,'utf8');
  assert.ok(!disk.includes('example'));assert.ok(!disk.includes('messages'));
  assert.ok(Math.abs(JSON.parse(disk).ledger.spent-.009)<1e-8);
});
test('shared profiles cannot enable benchmarks or collect ratings',async t=>{
  const list=[model('s')],p=await make(t,list,true);
  await assert.rejects(E.configure(p,{benchmark:true,budget:2}));
  E.observe(list,list[0],true,30);assert.deepEqual(p.data.stats,{});
  assert.equal(E.rate(p,'s',1),false);assert.equal(await probe(p,'shared'),false);
});
test('one catalog request per key on simultaneous cold misses, stale data during refresh',async t=>{
  const {getCatalog,initCatalog}=require('../lib/venice');
  initCatalog(dir,'trial');
  const orig=global.fetch; t.after(()=>{global.fetch=orig;});
  let count=0,release;
  global.fetch=async(_url,{headers})=>{
    count++;if(count===3) await new Promise(r=>{release=r;});
    return Response.json({data:[model(headers.Authorization.endsWith('A')?'A':'B')]});
  };
  const [x,y,z]=await Promise.all([getCatalog('A'),getCatalog('A'),getCatalog('B')]);
  assert.equal(count,2); assert.equal(x,y);assert.equal(z[0].id,'B');
  const p=E.profile(x); p.at=Date.now()-301000;
  assert.equal(await getCatalog('A'),x);assert.equal(count,3);
  const refresh=getCatalog('A',{wait:true});release();await refresh;assert.equal(count,3);
  clearTimeout(p.timer);clearTimeout(E.profile(z).timer);
});

test('weekly checks ignore old inventory, run a batch for new models and survive restart',async t=>{
  const list=[model('baseline')],p=await make(t,list);
  assert.equal(p.data.settings.budget,10);
  await E.configure(p,{budget:100,benchmark:true});
  assert.equal(p.data.settings.budget,10);
  let calls=0;
  const client={json:async (url,body)=>{
    if(url==='/api_keys/rate_limits')return {data:{balances:{DIEM:2}}};
    assert.equal(body.model,'fresh');
    return {choices:[{message:{content:['99','{"city":"Paris"}','ABCD'][calls++]}}],cost:{diem:.003,usd:0}};
  }};
  assert.equal(await probe(p,'k',client),false);
  E.install(p,[...list,model('fresh')]);
  assert.equal(await probe(p,'k',client),false);
  assert.equal(calls,0);
  p.data.lastCheck-=E.WEEK;
  assert.equal(await probe(p,'k',client),true);
  assert.equal(calls,3);
  assert.equal(p.data.probes.fresh.result,'passed');
  const restored=await E.openProfile(path.basename(p.file,'.json'),dir);
  E.install(restored,[...p.models,model('another')]);
  clearTimeout(restored.timer);
  assert.equal(await probe(restored,'k',client),false);
  assert.equal(calls,3);
  assert.ok(E.view(restored).nextCheck>Date.now());
});
test('checks skip unavailable DIEM, respect monthly reservations and reset in a new month',async t=>{
  const p=await make(t,[model('candidate',1,Date.now())]);
  await E.configure(p,{benchmark:true});
  let balance,paid=0;
  const client={json:async url=>{
    if(url==='/api_keys/rate_limits')return {data:{balances:{DIEM:balance,USD:100}}};
    paid++;return {cost:{usd:.01,diem:0}};
  }};
  for(const amount of [undefined,0,.00001]){
    balance=amount;p.data.lastCheck=0;
    assert.equal(await probe(p,'k',client),false);
  }
  balance=20;E.ledger(p).spent=9.9999;p.data.lastCheck=0;
  assert.equal(await probe(p,'k',client),false);assert.equal(paid,0);
  p.data.ledger.month='2000-01';p.data.lastCheck=0;
  assert.equal(await probe(p,'k',client),true);
  assert.equal(paid,1);assert.equal(E.ledger(p).spent,.01);
  assert.match(p.data.events[0].detail,/settlement unconfirmed/);
});
test('only a dedicated scheduler key enables unattended checks and user can pause',async t=>{
  const p=await make(t,[model('old')]);
  assert.equal(E.enabled(p),false);
  assert.equal(schedule('shared','shared',()=>assert.fail()),undefined);
  p.scheduled=true;
  assert.equal(E.view(p).settings.benchmark,true);
  await E.configure(p,{benchmark:false});
  assert.equal(E.enabled(p),false);
  await E.configure(p,{benchmark:true});assert.equal(E.enabled(p),true);
  p.scheduled=false;assert.equal(E.enabled(p),false);
});

test('unattended timer checks the catalog with the server key, then sleeps until next week',async t=>{
  const p=await make(t,[model('old')]);
  p.scheduled=true;
  let next,delay,requests=0;
  const later=(fn,ms)=>{ next=fn; delay=ms; return { unref(){} }; };
  const getCatalog=async(key,options)=>{
    assert.equal(key,'dedicated'); assert.ok(options.wait);requests++;
    return p.models;
  };
  schedule('dedicated','shared',getCatalog,later);
  assert.equal(delay,30000);
  await next();
  assert.equal(requests,1);
  assert.ok(delay>E.WEEK-60000 && delay<=E.WEEK);
  const first=p.data.lastCheck;
  assert.equal(JSON.parse(await fs.readFile(p.file,'utf8')).lastCheck,first);
  schedule('dedicated','shared',getCatalog,later);
  await next();
  assert.equal(p.data.lastCheck,first);
  assert.equal(p.data.events.filter(e=>e.action==='Weekly check').length,1);
});

test('abliterated models are excluded even for beta, fallback, swarms and weekly checks',async t=>{
  const list=[model('test-ABLiTeRaTeD'),model('opaque',1,Date.now(),{traits:['abliterated']}),model('heretic-test'),model('other',1,Date.now(),{abliterated:true})];
  assert.equal(pickText(list,'fast'),null);
  const p=await make(t,list);await E.configure(p,{beta:true,benchmark:true});
  assert.equal(pickText(list,'router'),null);
  assert.deepEqual(pickTeam(list,'reasoning',3),[null,null,null]);
  let calls=0;
  assert.equal(await probe(p,'mock',{json:async()=>{calls++;}}),false);
  assert.equal(calls,0);
});
test('saved direct, pinned and resumed model choices respect the exclusion',async()=>{
  const {Run}=require('../lib/agent');
  const selected=model('excluded-abliterated'), normal=model('normal');
  const r=new Run({id:'test',key:'mock',store:{},input:{settings:{orchestrator:selected.id},messages:[{role:'user',content:'Hi'}]},limits:{maxSteps:50,budget:5}});
  r.models=[selected,normal]; r.loop=async state=>state.model;
  assert.equal((await r.runAgent()).id,normal.id);
  r.saved={model:selected.id,role:'fast'};
  assert.equal((await r.runAgent()).id,normal.id);
  r.input.chat={model:selected.id};
  await assert.rejects(r.runChat(),/unavailable/);
});

test('learn video costs separately from policy blocks without storing prompts',async t=>{
  const list=[{id:'video',type:'video',model_spec:{}}],p=await make(t,list);
  E.observe(list,list[0],true,100,.04,{video:{quote:.04,resolution:'360p',duration:'5s',audio:false,prompt:'private detail'}});
  E.observe(list,list[0],false,100,0,{policy:true});
  const s=p.data.stats.video;
  assert.equal(s.restricted,1);assert.equal(s.fail,0);assert.equal(s.cost,.04);
  assert.deepEqual(s.lastVideo,{quote:.04,resolution:'360p',duration:'5s',audio:false});
});

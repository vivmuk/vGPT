// Usage: node scripts/bench-routing.js path/to/baseline-router.cjs
const { performance } = require('node:perf_hooks');
const { resolve } = require('node:path');
const E = require('../lib/evolution');
const current = require('../lib/router');
const baseline = process.argv[2] ? require(resolve(process.argv[2])) : current;
const models = Array.from({length: 480}, (_,i) => ({
  id: ['z-ai-glm-5-3','deepseek-v4-1-flash','qwen-image-3','wan-3-0-text-to-video'][i] || 'model-'+i,
  type: ['text','text','image','video'][i%4], created: i,
  model_spec: { privacy:'private', capabilities:{ supportsFunctionCalling:true, supportsVision:i%3===0 },
    constraints:i%4===3 ? {model_type:'text-to-video'} : {}, pricing:{input:{usd:1}, output:{usd:3}} },
}));
const plain = models.slice();
function pick(r, catalog) {
  r.pickText(catalog, 'balanced', {needTools:true});
  r.pickText(catalog, 'vision', {needVision:true});
  r.pickMedia(catalog, 'image');
  r.pickMedia(catalog, 'video');
}
function measure(r,catalog) {
  for(let i=0;i<100;i++) pick(r,catalog);
  const samples = [];
  for(let j=0;j<100;j++){
    const start = performance.now();
    for(let i=0;i<100;i++) pick(r,catalog);
    samples.push((performance.now()-start)*10);
  }
  samples.sort((a,b)=>a-b);
  return {medianUs:samples[49],p95Us:samples[94]};
}
(async () => {
  const p = await E.openProfile('sample');
  const start = performance.now(); E.install(p, models); pick(current,models);
  const setupMs = performance.now()-start;
  console.log(JSON.stringify({node:process.version, models:models.length, setupMs,
    baseline:measure(baseline,plain), adaptive:measure(current,models)}));
  for (const [router, catalog] of [[baseline,plain],[current,models]]) {
    let calls = 0;
    const stub = {chatOnce:async()=>{ calls++; return {content:'{"tier":"balanced"}'}; }};
    for(const text of ['Hello','Rewrite this email','Summarize the article','Compare these options','in-depth research']) {
      await router.routeRequest(stub,catalog,{text,files:0,hasHistory:false});
    }
    console.log('Classifier requests for five example prompts:',calls);
  }
})().catch(e=> {console.error(e);process.exitCode=1;});

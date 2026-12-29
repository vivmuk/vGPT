// Lazy-loaded only when the dashboard opens.
import { el, fill, dialog, button, confirmBox, toast, usd, amount } from './util.js';
import { getJson, postJson, catalog } from './data.js';
import { price, badges, modelName } from './models.js';

const hint = text => el('p', { class:'hint', text });
const field = (label, control, text) => el('label', { class:'field' }, label, control, text && el('small',{text}));
const when = n => new Date(n).toLocaleString(undefined, { month:'short',day:'numeric',hour:'numeric',minute:'2-digit' });
const tags = items => items.filter(Boolean).join(' · ');
const money = n => usd(Number(n || 0));
const toggle = (label, checked, help) => el('label',{class:'field check'},
  el('input',{type:'checkbox',checked}), el('span',{},label,el('small',{text:help})));
const choice = (value,list) => el('select',{},list.map(([v,text])=>el('option',{value:v,selected:value===v,text})));
export function openRouting(redraw) {
  const root = el('div',{class:'settings'}), pages = ['Performance','Routing','History'];
  const body = el('section',{}), header = el('div',{class:'row'}), tabs = el('div',{class:'seg',role:'group','aria-label':'Model dashboard'});
  const status = el('p',{class:'hint',role:'status',text:'Reading model history…'});
  const d = dialog('Model dashboard',root,{wide:true});
  let page = 0, info, busy = false, query = '', filter = '', offset = 0;
  const loaded = data => {
    info = data;
    if (data.data) { catalog.models = data.data; catalog.at = data.at; redraw(); }
  };
  async function send(action,extra={}) {
    if (busy) return false;
    busy = true; status.textContent = action === 'refresh' ? 'Checking Venice…' : 'Saving…';
    try {
      loaded(await postJson('/api/routing',{action,...extra}));
      status.textContent = ''; return true;
    } catch(e) { status.textContent=e.message; return false; }
    finally { busy=false; }
  }
  function draw() {
    const o=info.settings;
    fill(header, el('b',{text:info.count+' models'}), el('span',{class:'grow'}),
      button('Refresh','retry',async()=>{ if(await send('refresh')) draw(); },'btn small'));
    fill(tabs,pages.map((title,i)=>el('button',{type:'button',text:title,'aria-pressed':String(i===page),
      onclick:()=>{if (!busy && page!==i) {page=i; draw();}}})));
    if (info.storageError) status.textContent='Storage is unavailable. Benchmarks are paused.';
    else if (info.shared) status.textContent='Shared access. Add your own key to save preferences and ratings.';
    else status.textContent='Catalog checked '+when(info.at)+' · '+o.goal+' priority';
    fill(root,header,status,tabs,body);
    if(page===0) performancePage();
    if(page===1) controls();
    if(page===2) fill(body,el('h3',{text:'Evolution log'}),hint('Selections reflect actual jobs. Changes in input or settings can also change the selected model.'),
      el('ul',{class:'used'},info.events.map(e=>el('li',{},el('b',{text:tags([e.action,e.id])}),el('span',{class:'hint',text:when(e.at)}),el('small',{text:e.detail})))));
  }
  function controls() {
    const o=info.settings;
    const goal=choice(o.goal,[['speed','Speed'],['balanced','Balanced'],['quality','Quality'],['cost','Lower cost']]);
    const release=choice(o.release,[['proven','Prefer proven models'],['newest','Prefer recent releases']]);
    const discover=toggle('Auto-adopt new releases',o.discover,'When off, new IDs remain visible for manual selection. Existing IDs still get availability updates.');
    const beta=toggle('Include beta models',o.beta,'Allow experimental models in automatic routing.');
    const learn=toggle('Learn from calls and ratings',o.learn,'Use aggregate latency, cost, service errors and your model ratings. Turning this off pauses collection and ignores these signals.');
    const benchmark=toggle('Weekly Venice model checks',o.benchmark,
      'Up to three short tests per new or updated private text model. '+(info.scheduled?'Runs on the server, even with the app closed.':'Runs on the next idle visit when due.'));
    const budget=el('input',{type:'number',min:'0',step:'.01',max:'10',value:o.budget});
    const group=el('fieldset',{class:'fields',disabled:info.shared,style:'border:0;padding:0;min-width:0'},
      field('Optimize for',goal,'Speed uses local task classification. Other modes can call a separate routing model.'),
      field('Release preference',release),discover,beta,learn,benchmark,
      field('Monthly benchmark budget (DIEM)',budget,'Maximum 10 DIEM per UTC month. Zero disables checks. We verify your DIEM balance before each test. Venice may use other funds if the balance changes.'),
      o.benchmark && hint(info.running ? 'Checking models…' : info.nextCheck && info.nextCheck>Date.now() ? 'Next check due '+when(info.nextCheck) : 'Due at the next idle check'),
      hint(info.ledger.month+' UTC · '+amount(Number(info.ledger.spent))+' DIEM spent or reserved'),
      button('Save preferences',null,async()=>{
        const checked=label=>label.querySelector('input').checked;
        if (!budget.checkValidity() || (checked(benchmark) && !(+budget.value>0))) return toast('Enter a monthly budget between 0.01 and 10 DIEM to enable benchmarks.','err');
        if (checked(benchmark) && (!o.benchmark || +budget.value>o.budget) &&
          !await confirmBox('Allow paid model checks?', 'Run weekly synthetic tests with a budget of '+Number(budget.value).toFixed(2)+' DIEM per UTC month until disabled. Venice may use other funds if your balance changes.','Enable checks')) return;
        if(await send('settings',{settings:{goal:goal.value,release:release.value,discover:checked(discover),beta:checked(beta),
          learn:checked(learn),benchmark:checked(benchmark),budget:Number(budget.value)}})) {draw();toast('Routing preferences saved');}
      },'btn primary'));
    fill(body,el('h3',{text:'Routing preferences'}),hint('Saved for this Venice key. Active weights for quality signals, fit, reliability, price, speed and feedback are '+info.weights.join(' / ')+'% respectively.'),group);
  }
  function performancePage() {
    const list=el('ul',{class:'used'}), pager=el('div',{class:'row'}), counts=el('p',{class:'hint'});
    const types=[...new Set(catalog.models.map(m=>m.type))].sort();
    const kind=choice(filter,[['','All model types'],...types.map(t=>[t,t])]);
    const search=el('input',{type:'search',placeholder:'Search models',value:query,'aria-label':'Search models',oninput:e=>{query=e.target.value;offset=0;render();}});
    kind.addEventListener('change',()=>{filter=kind.value;offset=0;render();});
    const traffic = m => { const s=info.stats[m.id];return s ? s.ok+s.fail : 0; };
    function render() {
      const rows=catalog.models.filter(m=>(!filter || m.type===filter) && (m.id+' '+modelName(m)).toLowerCase().includes(query.toLowerCase()))
        .sort((a,b)=>traffic(b)-traffic(a) || (b.created||0)-(a.created||0));
      if(offset>=rows.length) offset=0;
      counts.textContent=rows.length ? (offset+1)+'–'+Math.min(rows.length,offset+12)+' of '+rows.length+' models' : 'No matching models';
      fill(list,rows.slice(offset,offset+12).map(m=>{
        const s=info.stats[m.id], probe=info.probes[m.id], n=traffic(m);
        const summary=s ? tags([n && s.ok+'/'+n+' successful',s.ok && s.latency+' ms',s.restricted && s.restricted+' policy blocks',s.cost && money(s.cost)+' equivalent',
          s.lastVideo && tags(['Last clip',s.lastVideo.duration,s.lastVideo.resolution,money(s.lastVideo.quote)])]) : 'No recorded calls';
        const ratings=info.shared || !info.settings.learn ? null : el('div',{class:'row'},[[-1,'−','Lower priority'],[1,'+','Raise priority']].map(([value,label,desc])=>
          button(label,null,async()=>{if(await send('rate',{id:m.id,rating:s?.rating===value?0:value})) {render();status.textContent='Rating saved';}},
            s?.rating===value?'btn small primary':'btn small',{'aria-label':desc+' for '+m.id,'aria-pressed':String(s?.rating===value),title:desc})));
        return el('li',{},el('b',{text:modelName(m)}),ratings,
          el('small',{text:tags([m.type,m.id,price(m),m.model_spec?.offline && 'offline',m.model_spec?.beta && 'beta',info.paused.includes(m.id) && 'manual only']),style:'overflow-wrap:anywhere'}),
          el('small',{text:tags([summary,probe && 'Synthetic checks '+probe.passed+'/'+probe.count+' · '+probe.result])}),
          el('small',{text:badges(m).join(' · ')}));
      }));
      fill(pager,button('Previous',null,()=>{offset-=12;render();},'btn small',{disabled:!offset}),counts,
        button('Next',null,()=>{offset+=12;render();},'btn small',{disabled:offset+12>=rows.length}));
    }
    fill(body,el('div',{class:'fields'},field('Search',search),field('Model type',kind)),
      hint('Latency shows recent time to first token for chat and completion time for media. Ratings influence automatic selection.'),pager,list);
    render();
  }
  fill(root,status);
  getJson('/api/routing?at=' + (catalog.at || 0)).then(data=>{if(d.open){loaded(data);draw();}}).catch(e=>{status.textContent=e.message;});
}

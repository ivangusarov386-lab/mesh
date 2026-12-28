import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
function fixture(){
 const handlers=new Map(), observers=[];
 let path='/teacher/study-process/journal/grade/401',open=false,selected=[110578];
 const dictionary={id:901,periods:[{id:110577,begin_date:'01.09.2026',end_date:'30.11.2026'},{id:110578,begin_date:'01.12.2026',end_date:'28.02.2027'}]};
 const document={documentElement:{},
  addEventListener:(name,fn)=>handlers.set('document:'+name,fn),
  querySelector:s=>open&&s.includes('FilterBy-')?{textContent:'Аттестационный период'}:null,
  querySelectorAll:s=>open&&s.startsWith('li[')?dictionary.periods.map(p=>({getAttribute:()=>`JournalControlPanelFiltersPopupTopic-${p.id}`,querySelector:()=>({checked:selected.includes(p.id)})})):[]};
 const ctx=vm.createContext({document,location:{get pathname(){return path;},origin:'https://school.mos.ru'},
  structuredClone,performance,Date,URL,AbortController,setTimeout,clearTimeout,console,
  MutationObserver:class{constructor(fn){observers.push(fn);}observe(){}disconnect(){}},
  chrome:{storage:{local:{get:async()=>({})},onChanged:{addListener(){}}}}});
 ctx.window=ctx;ctx.addEventListener=(name,fn)=>{if(!handlers.has(name))handlers.set(name,[]);handlers.get(name).push(fn);};ctx.removeEventListener=()=>{};
 for(const file of ['period-engine.js','virtual-journal-model.js','virtual-journal-engine.js'])vm.runInContext(readFileSync(new URL('../../src/'+file,import.meta.url),'utf8'),ctx);
 const send=data=>{ctx.__message=data;vm.runInContext('for (const fn of __handlers) fn({source:window,origin:location.origin,data:__message})',ctx);};
 ctx.__handlers=handlers.get('message');
 const packet=(type,id,more={})=>send({source:'mesh-helper-period-ui',type,id,group:path.split('/').at(-1),...more});
 const changed=()=>observers.forEach(fn=>fn());
 let seq=0;
 return {ctx,dictionary,packet,
  dict(){const id=++seq;packet('start',id);packet('end',id,{success:true,dictionary});},
  draft(ids){selected=ids;open=true;changed();},
  apply(){handlers.get('document:click')({target:{closest:()=>({})}});},
  close(){open=false;changed();},
  update(success=true){const id=++seq;packet('start',id,{marks:true});packet('end',id,{marks:true,success});},
  route(id){path='/teacher/study-process/journal/grade/'+id;changed();},
  snapshot:()=>ctx.__MESH_HELPER_PERIOD_SELECTION__.snapshot()};
}
test('real selection adapter: Apply + successful update + closed menu, dictionary handoff',()=>{
 const f=fixture();f.dict();f.draft([110578]);f.apply();
 assert.throws(f.snapshot,/APPLY_PENDING/);f.update();assert.throws(f.snapshot,/APPLY_PENDING/);
 f.close();const selection=f.snapshot();assert.equal(selection.periodId,'110578');assert.equal(selection.dictionaryId,'901');
 f.draft([110577]);f.close();assert.equal(f.snapshot().periodId,'110578');
 f.route('402');assert.throws(f.snapshot,/PERIOD_UNKNOWN/);f.route('401');assert.throws(f.snapshot,/PERIOD_UNKNOWN/);
});
test('late pre-Apply response, failed update and outstanding requests cannot confirm',()=>{
 const f=fixture();f.dict();f.draft([110578]);f.packet('start',100,{marks:true});f.apply();f.close();
 f.packet('end',100,{marks:true,success:true});assert.throws(f.snapshot,/APPLY_PENDING/);
 f.packet('start',101);f.update();assert.throws(f.snapshot,/APPLY_PENDING/);
 f.packet('end',101,{success:true});assert.equal(f.snapshot().periodId,'110578');
 f.draft([110577]);f.apply();f.close();f.update(false);assert.throws(f.snapshot,/APPLY_PENDING/);
});
test('runtime zero/multiple choice and missing current-journal dictionary fail closed',()=>{
 for(const ids of [[],[110577,110578]]){
  const f=fixture();f.dict();f.draft(ids);f.apply();f.close();f.update();
  assert.throws(f.snapshot,ids.length?/PERIOD_MULTIPLE/:/PERIOD_UNKNOWN/);
 }
 const f=fixture();f.draft([110578]);f.apply();f.close();f.update();assert.throws(f.snapshot,/DICTIONARY_UNAVAILABLE/);
});
test('cancelled draft cannot satisfy Apply; wrong-origin metadata cannot confirm',()=>{
 const f=fixture();f.dict();f.draft([110578]);f.close();f.update();assert.throws(f.snapshot,/PERIOD_UNKNOWN/);
 f.draft([110578]);f.apply();f.close();
 f.ctx.__message={source:'mesh-helper-period-ui',type:'end',id:987,group:'401',marks:true,success:true};
 vm.runInContext('for (const fn of __handlers) fn({source:window,origin:"https://invalid.example",data:__message})',f.ctx);
 assert.throws(f.snapshot,/APPLY_PENDING/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const ctx=vm.createContext({structuredClone});
vm.runInContext(readFileSync(new URL('../../src/period-engine.js',import.meta.url),'utf8'),ctx);
const {AppliedPeriodSelection,readPeriodMenu,calendarPeriod}=ctx.__MESH_PERIOD_ENGINE__;
const dictionary={id:901,periods:[
 {id:110577,begin_date:'01.09.2026',end_date:'30.11.2026'},
 {id:110578,begin_date:'01.12.2026',end_date:'28.02.2027'},
 {id:110579,begin_date:'01.03.2027',end_date:'31.05.2027'}]};
// Only the confirmed DOM contract is represented. Attribute checked deliberately
// disagrees with the live property: the property is the source of truth.
function menu(selected=[110578]) {
 const rows=dictionary.periods.map(p=>({getAttribute:()=>`JournalControlPanelFiltersPopupTopic-${p.id}`,
  querySelector:s=>s==='input[type="checkbox"]'?{checked:selected.includes(p.id),getAttribute:()=> 'checked'}:null}));
 return {querySelector:s=>s.includes('FilterBy-')?{textContent:' Аттестационный период '}:null,
 querySelectorAll:s=>s==='li[data-test-id^="JournalControlPanelFiltersPopupTopic-"]'?rows:[]};
}
const closed={querySelector:()=>null,querySelectorAll:()=>[]};
test('confirmed topic suffix and checkbox property, no hardcoded production IDs',()=>{
 assert.deepEqual(Array.from(readPeriodMenu(menu())),['110578']);
 assert.equal(readPeriodMenu(closed),null);
 const d=menu();d.querySelectorAll=()=>[{getAttribute:()=> 'JournalControlPanelFiltersPopupTopic-93451',querySelector:()=>({checked:true})}];
 assert.deepEqual(Array.from(readPeriodMenu(d)),['93451']);
});
test('apply must wait for journal update AND existing readiness',()=>{
 const s=new AppliedPeriodSelection();s.apply(menu(),'401');
 assert.throws(()=>s.resolve(dictionary,'401',{ready:true}),/APPLY_PENDING/);
 s.updated('401');assert.throws(()=>s.resolve(dictionary,'401'),/APPLY_PENDING/);
 assert.equal(s.resolve(dictionary,'401',{ready:true}),'110578');
});
test('cancelled drafts and menu closing do not erase or change confirmed selection',()=>{
 const s=new AppliedPeriodSelection();s.apply(menu(),'401');s.updated('401');s.resolve(dictionary,'401',{ready:true});
 // Reading a draft is not applying it. Escape/backdrop/cancel never calls apply.
 readPeriodMenu(menu([110577]));assert.equal(readPeriodMenu(closed),null);
 assert.equal(s.resolve(dictionary,'401'),'110578');
});
test('zero and multiple selections are explicit failures, never choose first',()=>{
 for(const ids of [[],[110577,110578]]){
  const s=new AppliedPeriodSelection();s.apply(menu(ids),'401');s.updated('401');
  assert.throws(()=>s.resolve(dictionary,'401',{ready:true}),ids.length?/PERIOD_MULTIPLE/:/PERIOD_UNKNOWN/);
 }
});
test('new journal, returning to a journal, late old updates and unknown dictionary cannot reuse choice',()=>{
 const s=new AppliedPeriodSelection();s.apply(menu(),'401');s.updated('401');s.resolve(dictionary,'401',{ready:true});
 s.route('402');assert.throws(()=>s.resolve(dictionary,'402',{ready:true}),/PERIOD_UNKNOWN/);
 s.route('401');assert.throws(()=>s.resolve(dictionary,'401',{ready:true}),/PERIOD_UNKNOWN/);
 s.apply(menu(),'401');s.updated('402');assert.throws(()=>s.resolve(dictionary,'401',{ready:true}),/PERIOD_UNKNOWN/);
 s.apply(menu(),'401');s.updated('401');assert.throws(()=>s.resolve({...dictionary,periods:[]},'401',{ready:true}),/DICTIONARY_MISMATCH/);
});
test('applying again revokes previous selection immediately',()=>{
 const s=new AppliedPeriodSelection();s.apply(menu(),'401');s.updated('401');s.resolve(dictionary,'401',{ready:true});
 const rev=s.revision;s.apply(menu([110579]),'401');assert.ok(s.revision>rev);
 assert.throws(()=>s.resolve(dictionary,'401',{ready:true}),/APPLY_PENDING/);
 s.updated('401');assert.equal(s.resolve(dictionary,'401',{ready:true}),'110579');
});
test('each class uses its own calendar, inclusive boundaries and explicit ambiguity',()=>{
 assert.equal(calendarPeriod(dictionary,'2026-11-30'),'110577');
 assert.equal(calendarPeriod(dictionary,'2026-12-01'),'110578');
 const other={id:902,periods:[{id:22,begin_date:'01.09.2026',end_date:'31.12.2026'}]};
 assert.equal(calendarPeriod(other,'2026-12-01'),'22');
 assert.throws(()=>calendarPeriod(dictionary,'2027-07-01'),/PERIOD_UNKNOWN/);
 assert.throws(()=>calendarPeriod({...dictionary,periods:[...dictionary.periods,{id:99,begin_date:'01.11.2026',end_date:'31.12.2026'}]},'2026-12-01'),/PERIOD_MULTIPLE/);
 const year={id:98,begin_date:'01.09.2026',end_date:'31.08.2027'};
 assert.equal(calendarPeriod({...dictionary,periods:[year,...dictionary.periods]},'2026-12-01'),'110578');
});
test('changing filter type on Apply revokes the old choice; mere closing does not',()=>{
 const s=new AppliedPeriodSelection();s.apply(menu(),'401');s.updated('401');s.resolve(dictionary,'401',{ready:true});
 s.apply(closed,'401');s.updated('401');assert.throws(()=>s.resolve(dictionary,'401',{ready:true}),/PERIOD_UNKNOWN/);
});

test('year wrapper cannot substitute for missing current term in holidays',()=>{
 const calendar={...dictionary,periods:[...dictionary.periods,{id:99,begin_date:'01.09.2026',end_date:'31.08.2027'}]};
 assert.throws(()=>calendarPeriod(calendar,'2027-07-01'),/PERIOD_UNKNOWN/);
});
test('reapplying an already confirmed unchanged selection requires no extra marks request',()=>{
 const s=new AppliedPeriodSelection();s.apply(menu(),'401');s.updated('401');s.resolve(dictionary,'401',{ready:true});
 s.apply(menu(),'401');s.confirm('401',true);assert.equal(s.handoff('401').periodId,'110578');
});

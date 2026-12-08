import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { hookAdapter, switcherAdapter } from '../../experiments/virtual-journal-research/build.mjs';
const read = p => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
function api() {
  const ctx = vm.createContext({ performance, structuredClone, setTimeout, clearTimeout });
  vm.runInContext(read('src/virtual-journal-model.js'), ctx); vm.runInContext(read('experiments/virtual-journal-research/comparison-model.js'), ctx);
  return { vje: ctx.__MESH_VIRTUAL_JOURNAL_MODEL__, research: ctx.__MESH_RESEARCH_MODEL__ };
}
let sequence=0;
const packet = (c,kind,payload,extra={}) => ({ runId:c.runId,operationId:c.operationId,requestId:'fixture-'+ ++sequence,kind,status:200,parsed:true,
 scope:{groupIds:[c.groupId],page:1,perPage:300},payload,total:payload.length,...extra });
const dates={dateFrom:'2020-09-01',dateTo:'2020-09-30'};
const partialProfiles = (c) => packet(c,'studentProfiles',[{id:4010},{id:4011}],{ total:null,
 pagination:{headers:{pages:true,pageSize:true},pages:1,pageSize:150},scope:{groupIds:[c.groupId],page:1,perPage:150} });

test('explicit X-Pagination total alone proves covered schedule and empty homeworkAbsences without requiring other headers',()=>{
 const {vje}=api();const store=new vje.IsolatedJournalStore('fixture');const c=store.begin('401');
 for(const [kind,payload] of [['schedule',[{id:200001,group_id:401}]],['homeworkAbsences',[]]]) {
  store.accept(packet(c,kind,payload,{pagination:{headers:{totalEntries:true},totalEntries:payload.length}}));
  assert.equal(c.sources[kind].completenessStatus,'complete-by-total');
 }
});
test('research ownership can resolve medical records against scoped observed profiles without declaring roster complete',()=>{
 const {vje}=api();const store=new vje.IsolatedJournalStore('fixture',{researchDependencies:true});const c=store.begin('401');
 const med=packet(c,'medicalRecommendations',[{id:1,student_profile_id:4010}],{scope:{groupIds:[],studentIds:['4010','4011'],...dates}});
 store.accept(med);assert.equal(c.sources.medicalRecommendations.mappingStatus,'pending');
 store.accept(packet(c,'marks',[{id:1,student_profile_id:4010,schedule_lesson_id:200001}],{scope:{groupIds:['401'],...dates}}));
 store.accept(partialProfiles(c));
 assert.equal(c.sources.studentProfiles.completenessStatus,'unconfirmed');
 assert.equal(c.sources.medicalRecommendations.mappingStatus,'matched');
 assert.equal(c.sources.medicalRecommendations.data.length,1);
 store.confirm(c,'401');assert.notEqual(store.state().status,'ready');
});
test('medical ownership rejects a foreign record even when request roster and total match',()=>{
 const {vje}=api();const store=new vje.IsolatedJournalStore('fixture',{researchDependencies:true});const c=store.begin('401');
 store.accept(packet(c,'marks',[],{scope:{groupIds:['401'],...dates}}));store.accept(partialProfiles(c));
 store.accept(packet(c,'medicalRecommendations',[{student_profile_id:9999}],{scope:{groupIds:[],studentIds:['4010','4011'],...dates}}));
 assert.equal(c.sources.medicalRecommendations.data.length,0);
});
test('roster sets are compared locally; metadata count alone is never roster coverage proof',()=>{
 const {vje,research}=api();const ledger=new research.Ledger(vje,'fixture');const c=ledger.begin('401');
 ledger.accept(partialProfiles(c));
 ledger.accept(packet(c,'groupMetadata',{id:401,student_count:2,student_ids:[4010,4012],subject_name:'Физическая культура',is_physical_culture_group:true},{scope:{groupIds:['401']}}));
 const snapshot=ledger.snapshot();assert.equal(snapshot.roster.sets,'different');assert.equal(snapshot.roster.onlyProfiles,1);assert.equal(snapshot.roster.onlyMetadata,1);
 assert.equal(snapshot.details.studentProfiles.completenessStatus,'unconfirmed');
 assert.equal(JSON.stringify(research.rosterSummary(snapshot.roster)).includes('4010'),false);
});
test('locally matched comment pairs are isolated from unconfirmed records without claiming full source ownership',()=>{
 const {vje,research}=api();const ledger=new research.Ledger(vje,'fixture');const c=ledger.begin('401');
 ledger.accept(packet(c,'marks',[{id:1,student_profile_id:4010,schedule_lesson_id:200001}],{scope:{groupIds:['401'],...dates}}));ledger.accept(partialProfiles(c));
 ledger.accept(packet(c,'lessonComments',[{student_id:4010,schedule_lesson_id:200001,comment:'PRIVATE_CONFIRMED'}, {student_id:4010,schedule_lesson_id:200002,comment:'PRIVATE_UNCONFIRMED'}],{scope:{groupIds:[],lessonIds:['200001','200002']}}));
 const s=ledger.snapshot();assert.equal(s.pool.lessonComments.length,1);assert.equal(s.commentRelations.unassigned,1);
 assert.notEqual(s.details.lessonComments.mappingStatus,'matched');
});
test('per-journal period comparisons survive another missing journal, and PE applicability is not false for missing snapshots',()=>{
 const {research}=api();const s={period:{from:dates.dateFrom,to:dates.dateTo},data:{attendances:[{id:1}]},commentsApplicability:{status:'applicable',reason:'METADATA_SUBJECT'}};
 const r=research.report({runId:'fixture',status:'completed',queue:[{},{}],A:[s,s],B:[{...s,data:{attendances:[{id:1},{id:2}]}},{}]});
 assert.equal(r.periodConsistency,'unconfirmed');assert.equal(r.journals[0].categories.attendances.status,'different');
 assert.equal(r.journals[1].commentsApplicability.B.status,'unconfirmed');
});
test('last required response time is distinct from observation window and never claims complete profiles',()=>{
 const {vje,research}=api();const l=new research.Ledger(vje,'fixture');const c=l.begin('401');l.trackReady();
 for(const kind of vje.requiredKinds) l.accept(kind==='studentProfiles'?partialProfiles(c):packet(c,kind,[]));
 const s=l.snapshot();assert.ok(Number.isFinite(s.lastRequiredResponseAt));assert.equal(s.readyAt,null);
});

test('a total does not bypass schedule schema, group isolation, pending pages or conflicting headers',()=>{
 const {vje}=api();
 for (const [payload,extra] of [[[{x:1}],{}],[[{id:200001,date:[2020,2,30]}],{}],[[{id:200001,group_id:999}],{}],[[{id:200001}],{pagination:{headers:{totalEntries:true,totalCount:true},totalEntries:1,totalCount:2}}]]) {
  const store=new vje.IsolatedJournalStore('fixture'),c=store.begin('401');
  assert.equal(store.accept(packet(c,'schedule',payload,extra)),'error'); assert.equal(c.sources.schedule.data.length,0);
 }
 const store=new vje.IsolatedJournalStore('fixture'),c=store.begin('401');
 const pending=packet(c,'schedule',[]);store.start(pending);
 store.accept(packet(c,'schedule',[{id:200001}]));assert.equal(c.sources.schedule.completenessStatus,'incomplete');
});
test('opaque period-filter variants stay separate and their values never enter public diagnostics',()=>{
 const {vje,research}=api();const ledger=new research.Ledger(vje,'fixture'),c=ledger.begin('401');
 for (const filters of [{},{attestation_periods:['PRIVATE_PERIOD_SENTINEL']}]) ledger.accept(packet(c,'averageMarks',[{id:1,student_profile:{id:4010}}],{scope:{groupIds:['401'],filters}}));
 const snapshot=ledger.snapshot();assert.equal(snapshot.variants.averageMarks.length,2);
 const s={...snapshot,period:{from:dates.dateFrom,to:dates.dateTo},data:{}};
 const report=research.report({runId:'fixture',status:'completed',queue:[{}],A:[s],B:[s]});
 assert.equal(report.journals[0].filterVariants.averageMarks.length,2);
 assert.equal(JSON.stringify(report).includes('PRIVATE_'),false);assert.equal(JSON.stringify(report).includes('signature'),false);
});
test('PE applicability uses positive metadata evidence; a decorated queue title is unconfirmed rather than false',()=>{
 const {research}=api();assert.equal(research.commentApplicability({text:'Физическая культура — Тестовый класс'},null).status,'unconfirmed');
 assert.equal(research.commentApplicability({text:'Физическая культура — Тестовый класс'},{subject_name:'Физическая культура'}).status,'applicable');
 assert.equal(research.commentApplicability({text:'?'},{subject_name:'Математика'}).status,'not-applicable');
 assert.equal(research.commentApplicability({text:'?'},{is_physical_culture_group:true}).status,'unconfirmed');
 assert.equal(research.commentApplicability({text:'?'},{is_physical_culture_group:false,subject_name:'Физическая культура'}).status,'applicable');
});

test('research hook classifies gaps once, captures native metadata and retains attestation_periods as an opaque filter',async()=>{
 const events=[],posts=[];let calls=0;
 const ctx=vm.createContext({URL,URLSearchParams,performance,console,setTimeout,clearTimeout,location:{origin:'https://school.mos.ru',pathname:'/journal/grade/401'},
 document:{querySelectorAll:()=>[]},CustomEvent:class{},fetch:async url=>{calls++;return {status:200,headers:{get:()=>null},clone:()=>({json:async()=>url.includes('/groups/')?{id:401,student_ids:[4010],subject_name:'Физическая культура'}:[]})};}});
 ctx.window=ctx;ctx.addEventListener=(type,fn)=>{if(type==='message')events.push(fn);};ctx.dispatchEvent=()=>{};
 ctx.postMessage=function(data){posts.push(data);for(const fn of events)fn({source:this,origin:ctx.location.origin,data});};
 vm.runInContext(hookAdapter(read('src/marks-api-hook.js')),ctx);
 await ctx.fetch('/api/ej/plan/teacher/v1/groups/401');await Promise.resolve();
 vm.runInContext("window.postMessage({source:'mesh-helper-vje',type:'context',version:1,enabled:true,runId:'fixture',operationId:'fixture.1',groupId:'401',researchMode:'B'})",ctx);
 await ctx.fetch('/api/ej/plan/teacher/v1/groups/401');
 await ctx.fetch('/api/ej/core/teacher/v1/average_marks_overall?group_ids=401&attestation_periods=PRIVATE_FILTER_SENTINEL');
 await ctx.fetch('/api/ej/unknown?student=PRIVATE_VALUE');
 await ctx.fetch('/api/ej/core/teacher/v1/marks?group_ids=bad');
 await ctx.fetch('/api/ej/core/teacher/v1/marks',{method:'POST'});await Promise.resolve();
 const gaps=posts.filter(p=>p.source==='mesh-research-capture-gap');
 assert.deepEqual(gaps.map(p=>p.reason),['BEFORE_CONTEXT','UNCLASSIFIED_ROUTE','INVALID_SCOPE','NON_GET']);
 assert.equal(JSON.stringify(gaps).includes('PRIVATE_'),false);
 assert.equal(calls,6);
 const response=posts.find(p=>p.type==='response'&&p.kind==='averageMarks');
 assert.equal(response.scope.unrecognizedParameters,false);assert.equal(response.scope.filters.attestation_periods[0],'PRIVATE_FILTER_SENTINEL');
 assert.ok(posts.some(p=>p.kind==='groupMetadata'&&p.type==='response'&&p.scope.groupIds[0]==='401'));
});
test('bounded route polling confirms a native pushState-style change without DOM or popstate events',async()=>{
 const {vje}=api();let pathname='/journal/grade/401';
 const location={get pathname(){return pathname;}};
 const ctx=vm.createContext({performance,setTimeout,clearTimeout,setInterval,clearInterval,location,
 document:{documentElement:{},querySelector:()=>({click(){}}),querySelectorAll:()=>[{getAttribute:()=>null,getClientRects:()=>[{}],click(){setTimeout(()=>{pathname='/journal/grade/402';},10);}}]},
 MutationObserver:class{observe(){}disconnect(){}},__MESH_VIRTUAL_JOURNAL_MODEL__:vje});
 ctx.window=ctx;ctx.addEventListener=()=>{};ctx.removeEventListener=()=>{};
 vm.runInContext(switcherAdapter(read('src/virtual-journal-engine.js')),ctx);
 const switcher=new ctx.__MESH_RESEARCH_SWITCHER__();assert.equal(await switcher.select('402',false),'402');
 assert.equal(switcher.trace.routeMatched,true);
});

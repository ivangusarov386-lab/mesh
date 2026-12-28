import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const context = vm.createContext({ structuredClone });
vm.runInContext(readFileSync(new URL('../../src/period-engine.js', import.meta.url), 'utf8'), context);
const { PeriodEngine, calendarDate } = context.__MESH_PERIOD_ENGINE__;
const plain = x => JSON.parse(JSON.stringify(x));
const dictionary = { id: 901, periods: [
  { id: 11, begin_date: '01.09.2026', end_date: '30.11.2026' },
  { id: 12, begin_date: '01.12.2026', end_date: '28.02.2027' },
  { id: 13, begin_date: '01.03.2027', end_date: '31.05.2027' },
] };
const scope = { groupId: '401', academicYearId: '14', session: 'synthetic', revision: '1' };
function fixture() {
  const schedule = [9,10,11,12].map(month => ({ id: month, date: [2026,month,1] }));
  let id = 0;
  const marks = [19,28,85,7].flatMap((n,i) => Array.from({length:n}, (_,j) => ({ id: ++id, schedule_lesson_id: i+9, student_profile_id: i===3 ? j%5+1 : j<4 && i===0 ? 99 : j%26+1, name: j%2 ? '4/5' : '5', weight: 2, hidden:j%3===0 })));
  return { schedule, marks, studentProfiles: Array.from({length:26},(_,i)=>({id:i+1})),
    finalMarks: Array.from({length:26},(_,i)=>({ id:i+1, student_profile_id:i+1, periodKey:11 })),
    averageMarks: [{student_profile_id:1,periodKey:11,value:4.7},{student_profile_id:1,periodKey:12,value:5}],
    attendances: [{student_profile_id:1,date:'01.11.2026',reason:'other'},{student_profile_id:1,date:'01.12.2026',reason:'sick'}],
    medicalRecommendations: [{student_profile_id:1,date:'2026-11-01',type:'SICK'},{student_profile_id:1,date:'2026-12-01',type:'O'}],
    lessonComments: [{student_id:1,schedule_lesson_id:11,comment:'synthetic'},{student_id:1,schedule_lesson_id:12,comment:'synthetic PE'}] };
}
function engine(data=fixture()) {
  const engine = new PeriodEngine({ dictionary, scope, finalPeriodId: row=>row.periodKey, averagePeriodId:row=>row.periodKey });
  engine.replace({ scope, data, evidence: Object.fromEntries(Object.keys(data).map(k=>[k,{complete:true,from:'2026-09-01',to:'2027-05-31'}])) });
  return engine;
}
test('139 research records retain multiple and hidden entries, switch without modifying cache',()=>{
 const e=engine();e.select(11); const first=e.snapshot();
 assert.equal(first.data.marks.length,128); assert.equal(first.unmapped.marks.length,4);
 assert.equal(first.data.marks.length+first.unmapped.marks.length,132);assert.equal(first.data.finalMarks.length,26);
 assert.equal(first.status,'unmapped');e.select(12);const second=e.snapshot();assert.equal(second.data.marks.length,7);assert.equal(second.data.marks.filter(row=>row.hidden).length,3);
 assert.equal(new Set(second.data.marks.map(x=>x.student_profile_id)).size,5);assert.equal(second.data.finalMarks.length,0);
 e.select(11);assert.deepEqual(plain(e.snapshot()),plain(first));
});
test('dates are strict calendar days and inclusive boundaries follow lessons, not mark creation date',()=>{
 assert.equal(calendarDate('31.02.2026'),null);assert.equal(calendarDate('2026-02-29'),null);
 const d=fixture();d.schedule=[{id:1,date:[2026,11,30]},{id:2,date:[2026,12,1]}];
 d.marks=[{id:1,schedule_lesson_id:1,student_profile_id:1,date:'2026-12-01'}, {id:2,schedule_lesson_id:2,student_profile_id:1}];
 d.lessonComments=[];const e=engine(d);e.select(11);assert.equal(e.snapshot().data.marks[0].id,1);e.select(12);assert.equal(e.snapshot().data.marks[0].id,2);
});
test('all dated categories and denominator schedule use the same period',()=>{
 const e=engine();e.select(12);const s=e.snapshot();assert.equal(s.data.schedule.length,1);
 assert.equal(s.data.attendances[0].reason,'sick');assert.equal(s.data.medicalRecommendations[0].type,'O');
 assert.equal(s.data.lessonComments[0].comment,'synthetic PE');assert.equal(s.data.averageMarks[0].value,5);
});
test('empty selected period remains valid and unknown selection never falls back to year',()=>{
 const e=engine();assert.throws(()=>e.snapshot(),/PERIOD_UNKNOWN/);e.select(13);assert.equal(e.snapshot().data.marks.length,0);
 assert.throws(()=>e.select(900),/PERIOD_UNKNOWN/);assert.throws(()=>e.snapshot(),/PERIOD_UNKNOWN/);
});
test('stale scope, incomplete coverage and period change reject capture',()=>{
 const e=engine();e.select(11);const token=e.token();e.select(12);assert.throws(()=>e.snapshot(token),/PERIOD_CHANGED/);
 const d=fixture();assert.throws(()=>e.replace({scope:{...scope,revision:'2'},data:d,evidence:{}}),/CACHE_STALE/);
 assert.throws(()=>e.snapshot(),/DATA_INCOMPLETE/);
 e.replace({scope,data:d,evidence:{}});assert.throws(()=>e.snapshot(),/DATA_INCOMPLETE/);
});
test('missing lesson, unresolved final period and invalid dates cannot disappear silently',()=>{
 const d=fixture();d.marks.push({id:900,schedule_lesson_id:999,student_profile_id:1});const e=engine(d);e.select(12);
 assert.throws(()=>e.snapshot(),/LESSON_UNKNOWN/);
 const a=fixture();a.finalMarks[0].periodKey=null;const f=engine(a);f.select(12);assert.throws(()=>f.snapshot(),/FINAL_PERIOD_UNKNOWN/);
});
test('quarter, half year and year boundaries come from dictionary, independent of names',()=>{
 for(const name of ['Четверть','Полугодие','Учебный год']) {
  const e=new PeriodEngine({dictionary:{id:5,periods:[{id:9,name,begin_date:'01.09.2026',end_date:'31.08.2027'}]},scope});
  e.select(9);assert.equal(e.token().periodId,'9');
 }
 assert.throws(()=>new PeriodEngine({dictionary:{id:5,periods:[{id:9,begin_date:'31.02.2026',end_date:'31.08.2027'}]},scope}),/PERIOD_DICTIONARY/);
});

test('existing grade and illness calculations consume the projection with period denominator', async()=>{
 const {loadModule}=await import('../helpers/vm.mjs');
 const core=loadModule('class-auto-loader.js',{expose:['averageForStudent','attendanceForStudent']}).exposed;
 const oldDictionary={id:5,periods:[{id:1,begin_date:'01.09.2020',end_date:'30.11.2020'},{id:2,begin_date:'01.12.2020',end_date:'28.02.2021'}]};
 const d={studentProfiles:[{id:1}],schedule:[{id:1,date:[2020,11,30]},{id:2,date:[2020,12,1]}],
 marks:[{id:1,student_profile_id:1,schedule_lesson_id:1,name:'5',weight:2},{id:2,student_profile_id:1,schedule_lesson_id:2,name:'2',weight:1}],
 attendances:[{student_profile_id:1,date:'30.11.2020'}],medicalRecommendations:[{student_profile_id:1,date:'2020-11-30',type:'SICK'},{student_profile_id:1,date:'2020-12-01',type:'O'}]};
 const e=new PeriodEngine({dictionary:oldDictionary,scope});
 e.replace({scope,data:d,evidence:Object.fromEntries(Object.keys(d).map(k=>[k,{complete:true,from:'2020-09-01',to:'2021-02-28'}]))});
 e.select(1);const a=e.snapshot().data;
 assert.equal(core.averageForStudent(a.marks,'1').avg,5);
 const stats=core.attendanceForStudent(a.attendances,'1',a.schedule.length,a.medicalRecommendations,['2020-11-30']);
 assert.equal(stats.percent,100);assert.equal(stats.illnessAbsences,1);
 e.select(2);const b=e.snapshot().data;assert.equal(core.averageForStudent(b.marks,'1').avg,2);
 assert.equal(core.attendanceForStudent(b.attendances,'1',b.schedule.length,b.medicalRecommendations,['2020-12-01']).percent,0);
});

test('confirmed nested final_marks use attestation_period_id and cannot leak other terms',()=>{
 const d=fixture();d.studentProfiles[0].final_marks=[{attestation_period_id:11,value:5},{attestation_period_id:12,value:4}];
 const e=new PeriodEngine({dictionary,scope});e.replace({scope,data:d,evidence:Object.fromEntries(Object.keys(d).map(k=>[k,{complete:true,from:'2026-09-01',to:'2027-05-31'}]))});
 // The separate synthetic finals use an explicit adapter in engine(); omit them here.
 const clean={...d};delete clean.finalMarks;delete clean.averageMarks;
 e.replace({scope,data:clean,evidence:Object.fromEntries(Object.keys(clean).map(k=>[k,{complete:true,from:'2026-09-01',to:'2027-05-31'}]))});
 e.select(12);assert.deepEqual(plain(e.snapshot().data.studentProfiles[0].final_marks),[{attestation_period_id:12,value:4}]);
});
test('VJE adapter requires complete interval evidence and projects without changing raw sources',()=>{
 const {projectVirtual}=context.__MESH_PERIOD_ENGINE__;const d=fixture();delete d.finalMarks;delete d.averageMarks;
 d.marks=d.marks.filter(row=>row.student_profile_id!==99);
 const sources=Object.fromEntries(Object.entries(d).map(([k,data])=>[k,{data,status:data.length?'nonempty':'empty',completenessMethod:'total'}]));
 const ctx={required:Object.keys(d),period:{from:'2026-09-01',to:'2027-05-31'},sources:Object.fromEntries(Object.keys(d).map(k=>[k,{fetchRange:{from:'2026-09-01',to:'2027-05-31'}}]))};
 const args={selection:{periodId:12},dictionary,sources,context:ctx,scope};const r=projectVirtual(args);
 assert.equal(r.sources.marks.data.length,7);assert.equal(sources.marks.data.length,135);
 ctx.sources.schedule.fetchRange.from='2026-12-02';assert.throws(()=>projectVirtual(args),/DATA_INCOMPLETE/);
 assert.throws(()=>projectVirtual({...args,selection:null}),/PERIOD_UNKNOWN/);
});

test('VJE rejects a selection from another dictionary or academic year',()=>{
 const {projectVirtual}=context.__MESH_PERIOD_ENGINE__;
 const args={selection:{dictionaryId:902,periodId:12,academicYearId:14},dictionary,sources:{},context:{required:[],sources:{}},scope};
 assert.throws(()=>projectVirtual(args),/VJE_PERIOD_DICTIONARY_MISMATCH/);
 assert.throws(()=>projectVirtual({...args,selection:{dictionaryId:901,periodId:12,academicYearId:15}}),/VJE_PERIOD_SCOPE_MISMATCH/);
});
test('VJE coverage uses fetchRange independently of legacy period alias',()=>{
 const {projectVirtual}=context.__MESH_PERIOD_ENGINE__;const d=fixture();
 delete d.finalMarks;delete d.averageMarks;d.marks=d.marks.filter(row=>row.student_profile_id!==99);
 const sources=Object.fromEntries(Object.entries(d).map(([k,data])=>[k,{data,status:data.length?'nonempty':'empty',completenessMethod:'total'}]));
 const fetchRange={from:'2026-09-01',to:'2027-05-31'};
 const ctx={required:Object.keys(d),fetchRange,sources:Object.fromEntries(Object.keys(d).map(k=>[k,{fetchRange}]))};
 const result=projectVirtual({selection:{dictionaryId:901,periodId:12,academicYearId:14},dictionary,sources,context:ctx,scope});
 assert.equal(result.data.marks.length,7);assert.equal(result.data.lessonComments.length,1);
});
test('coverage rejects malformed required sources even with a complete flag',()=>{
 const e=engine();e.select(12);const data=fixture();data.studentProfiles=null;
 e.replace({scope,data,evidence:Object.fromEntries(Object.keys(data).map(k=>[k,{complete:true,from:'2026-09-01',to:'2027-05-31'}]))});
 assert.throws(()=>e.snapshot(),/DATA_INCOMPLETE/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {mkdir,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {loadModule} from '../helpers/vm.mjs';
const ctx=vm.createContext({structuredClone});
vm.runInContext(readFileSync(new URL('../../src/period-engine.js',import.meta.url),'utf8'),ctx);
const core=ctx.__MESH_PERIOD_ENGINE__;
class Today extends Date {constructor(...a){super(...(a.length?a:['2026-12-15T12:00:00Z']));}}
const dict={id:901,periods:[{id:11,begin_date:'01.09.2026',end_date:'30.11.2026'},{id:12,begin_date:'01.12.2026',end_date:'28.02.2027'}]};
function annual(){return {raw:{dictionary:dict},urls:{medicalRecommendations:'synthetic'},
 schedule:Array.from({length:32},(_,i)=>({id:200001+i,date:[2026,i<24?10:12,i<24?i+1:i-23]})),
 marks:Array.from({length:32},(_,i)=>({id:i+1,group_id:401,student_profile_id:1,schedule_lesson_id:200001+i,name:i<24?'2':'5'})),
 studentProfiles:[{id:1,short_name:'Вымышленный ученик'}],
 attendances:[{student_profile_id:1,date:'01.12.2026'}],
 medicalRecommendations:[{student_profile_id:1,date:'2026-12-01',type:'SICK'},{student_profile_id:1,date:'2026-12-01',type:'SICK'},{student_profile_id:1,date:'2026-10-01',type:'SICK'}]};}
const comments=loadModule('marks-api-bridge.js').window.__MESH_HELPER_LESSON_COMMENTS__;
test('actual teacher navigation path: annual API -> selected 8 of 32 lessons -> real XLSX, comments and illness',async()=>{
 let batch={status:'done'}, saved;const blobs=[];let requestedLessons;
 const api=annual();const wb=loadModule('class-workbook.js').window.__MESH_HELPER_CLASS_WORKBOOK__;
 const values={};
 const loaded=loadModule('class-auto-loader.js',{expose:['resumeIfRunning'],
 window:{__MESH_HELPER_API__:api,__MESH_HELPER_MARKS__:{loadedAt:1},__MESH_HELPER_JOURNAL_META__:()=>({subject:'Физическая культура'}),
 __MESH_HELPER_LESSON_COMMENTS__:{...comments,capture:async(subject,options)=>{assert.equal(subject,'Физическая культура');requestedLessons=options.lessonIds;return {status:'partial',byStudent:{1:[{text:'Синтетическое освобождение',count:1}]}};}},
 __MESH_HELPER_CLASS_WORKBOOK__:{...wb,downloadWorkbook:(_n,s,o)=>blobs.push(wb.buildWorkbookBlob(s,o))}},
 location:{pathname:'/teacher/study-process/journal/grade/401'},
 globals:{__MESH_PERIOD_ENGINE__:core,Date:Today,setTimeout:fn=>{queueMicrotask(fn);return 1;}},
 chrome:{runtime:{sendMessage:(message,cb)=>{if(message.type==='start'){assert.equal(message.exportKind,'subject');batch={status:'running',mode:'background',queue:message.journals,currentIndex:0,results:{},exportKind:'subject'};}cb?.({ok:true});}},storage:{local:{get:(k,cb)=>cb({[k]:k==='meshHelperClassBatch'?batch:values[k]}),set:(v,cb)=>{if(v.meshHelperClassBatch){batch=v.meshHelperClassBatch;saved=structuredClone(batch);}Object.assign(values,v);cb?.();},remove:(_k,cb)=>{batch=null;cb();}},sync:{get:(_k,cb)=>cb({})}}}});
 await Promise.resolve();
 await loaded.window.__MESH_HELPER_CLASS_AUTO_LOADER__.startAllClassesInBackground([{id:'401',text:'5-Тест',classLabel:'5-Тест'}]);
 await loaded.exposed.resumeIfRunning();
 assert.equal(saved.results['401'].heldLessons,8);assert.equal(saved.results['401'].marks.length,8);
 assert.equal(saved.results['401'].selectedPeriod.id,'12');assert.equal(requestedLessons.length,8);
 assert.equal(blobs.length,1);
 await mkdir(new URL('../artifacts/period-repair/',import.meta.url),{recursive:true});
 const file=new URL('../artifacts/period-repair/teacher-current-period.xlsx',import.meta.url);await writeFile(file,Buffer.from(await blobs[0].arrayBuffer()));
 const rows=JSON.parse(execFileSync('python3',['-c',`
import zipfile,xml.etree.ElementTree as E,json,sys
n={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(sys.argv[1]) as z:
 assert z.testzip() is None
 for f in z.namelist():
  if f.endswith(('.xml','.rels')): E.fromstring(z.read(f))
 sheet=E.fromstring(z.read('xl/worksheets/sheet2.xml'))
 print(json.dumps([[ ''.join(c.itertext()) for c in r.findall('s:c',n)] for r in sheet.findall('.//s:row',n)]))
`,file.pathname],{encoding:'utf8'}));
 assert.equal(rows[0][9],'Н по болезни');assert.equal(rows[0][10],'Комментарии');
 assert.equal(rows[1][4],'8');assert.equal(rows[1][5],'1');assert.equal(rows[1][6],'12.5%');assert.equal(rows[1][9],'1');
 assert.match(rows[1][10],/Синтетическое освобождение/);assert.doesNotMatch(rows[1][2],/2/);
});
test('missing medical response is unavailable; observed empty is zero; only visible lesson dates count',()=>{
 const api=annual();const a=loadModule('class-auto-loader.js',{window:{__MESH_HELPER_API__:api},globals:{Date:Today}}).window.__MESH_HELPER_CLASS_AUTO_LOADER__;
 assert.equal(a.illnessForLessons('1',new Set(['200025'])),1);
 api.medicalRecommendations=[];assert.equal(a.illnessForLessons('1',new Set(['200025'])),0);
 delete api.urls.medicalRecommendations;assert.equal(a.illnessForLessons('1',new Set(['200025'])),'Данные недоступны');
});
test('current-journal CSV contains an independent illness column and preserves escaping',async()=>{
 const {fakeRow}=await import('../helpers/vm.mjs');const row=fakeRow(1,[{lessonId:200025,values:['Н']}]);
 const query=row.querySelector;row.querySelector=s=>s==='span[title]'?{getAttribute:()=> '=Вымышленный; "ученик"'}:query(s);
 const api=annual();const service=loadModule('class-auto-loader.js',{window:{__MESH_HELPER_API__:api},globals:{Date:Today}}).window.__MESH_HELPER_CLASS_AUTO_LOADER__;
 const blobs=[];
 const a=loadModule('hybrid-counter.js',{expose:['downloadCsv'],window:{__MESH_HELPER_CLASS_AUTO_LOADER__:service},
 document:{querySelectorAll:s=>s==='tr'?[row]:[],body:{appendChild(){}},createElement:()=>({click(){},remove(){}})},
 globals:{URL:class extends URL{static createObjectURL(blob){blobs.push(blob);return 'blob:synthetic';}static revokeObjectURL(){}}}});
 await a.exposed.downloadCsv('all');const text=await blobs[0].text();
 await writeFile(new URL('../artifacts/period-repair/current-journal.csv',import.meta.url),text);
 const parsed=JSON.parse(execFileSync('python3',['-c',`import csv,io,json,sys; print(json.dumps(list(csv.reader(io.StringIO(sys.stdin.read().lstrip('\\ufeff')),delimiter=';'))))`],{input:text,encoding:'utf8'}));
 assert.equal(parsed[1][parsed[0].indexOf('Н по болезни')],'1');
 assert.equal(parsed[1][parsed[0].indexOf('Кол-во Н')],'1');
 assert.equal(parsed[1][parsed[0].indexOf('ФИО')],`'=Вымышленный; "ученик"`);
 delete api.urls.medicalRecommendations;await a.exposed.downloadCsv('all');assert.match(await blobs[1].text(),/Данные недоступны/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
const read = file => readFileSync(new URL('../../experiments/virtual-journal-research/' + file, import.meta.url), 'utf8');
function fixture() {
  const values = {}, tabs = { removed: [], updated: [] };
  let handler, nextTab = 17;
  const storage = { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])])),
    set: async next => Object.assign(values, structuredClone(next)), remove: async keys => (Array.isArray(keys) ? keys : [keys]).forEach(key => delete values[key]) };
  function restart() {
    const ctx = vm.createContext({ crypto: webcrypto, Date, URL, structuredClone, importScripts() {}, chrome: {
      storage: { local: storage, sync: { get: async () => ({}) } },
      runtime: { getURL: name => 'chrome-extension://research/' + name, onMessage: { addListener: fn => { handler = fn; } } },
      tabs: { query: async () => [{ id: 1 }], sendMessage: async () => ({ queue: ['401', '402'].map(id => ({ id, text: 'PRIVATE_SUBJECT_SENTINEL' })) }),
        create: async () => ({ id: nextTab++ }), update: async (id, info) => tabs.updated.push({ id, ...info }), remove: async id => tabs.removed.push(id), onRemoved: { addListener() {} } },
    } });
    vm.runInContext(read('comparison-model.js'), ctx); vm.runInContext(read('worker.js'), ctx);
  }
  restart();
  const rpc = (type, fields = {}, id = 17, group = '401') => new Promise(resolve => handler({ source: 'mesh-research', type, ...fields },
    { tab: { id }, url: type.startsWith('calculate-') ? 'chrome-extension://research/research/calculate.html' : 'https://school.mos.ru/teacher/study-process/journal/grade/' + group }, resolve));
  return { values, tabs, restart, rpc };
}
const snap = () => ({ status: 'research-candidate', durationMs: 1, period: { from: '2020-09-01', to: '2020-09-30' },
  data: { students: [{ id: '4010', name: 'PRIVATE_PUPIL_SENTINEL' }], marks: [], attendances: [], schedule: [], medicalRecommendations: [] }, details: {} });

test('controller locks one queue, resumes across worker restart, uses separate storage, and completes A/B without working export', async () => {
  const f = fixture(); const started = await f.rpc('start', { limit: 2 });
  assert.equal(started.ok, true);
  assert.equal(f.values.meshResearchBatch.mode, 'research');
  assert.ok(Object.keys(f.values).every(key => key.startsWith('meshResearch')));
  assert.equal((await f.rpc('attach', { origin: 1 })).phase, 'A');
  await f.rpc('snapshot', { runId: started.runId, phase: 'A', index: 0, groupId: '401', snapshot: snap() });
  f.values.meshResearchBatch.currentIndex = 1;
  await f.rpc('attach', { origin: 2 }, 17, '402');
  await f.rpc('snapshot', { runId: started.runId, phase: 'A', index: 1, groupId: '402', snapshot: snap() }, 17, '402');
  assert.equal(f.values.meshResearchPrivate.phase, 'B');
  f.restart();
  assert.equal((await f.rpc('attach', { origin: 3 })).phase, 'B');
  const next = await f.rpc('snapshot', { runId: started.runId, phase: 'B', index: 0, groupId: '401', snapshot: snap() });
  assert.equal(next.next.item.id, '402');
  await f.rpc('snapshot', { runId: started.runId, phase: 'B', index: 1, groupId: '402', snapshot: snap() }, 17, '402');
  assert.equal(f.values.meshResearchPrivate.phase, 'calculation');
  const calculator = f.values.meshResearchPrivate.calcTabId;
  assert.equal((await f.rpc('calculate-ready', {}, calculator)).ok, true);
  await f.rpc('calculate-complete', { runId: started.runId, tables: { A: [[{ value: 'PRIVATE_TABLE_SENTINEL' }], [{ value: 'PRIVATE_TABLE_SENTINEL' }]], B: [[{ value: 'PRIVATE_TABLE_SENTINEL' }], [{ value: 'PRIVATE_TABLE_SENTINEL' }]] } }, calculator);
  const report = await f.rpc('report', { runId: started.runId });
  assert.equal(report.status, 'completed');
  assert.equal(report.modes.A.documents, 2);
  assert.equal(report.modes.B.documents, 1);
  assert.equal(report.periodConsistency, 'matched');
  assert.equal(report.journals[0].categories.students.status, 'observed-match');
  assert.equal(report.verifiedWorkingExport, false);
  assert.equal(JSON.stringify(report).includes('PRIVATE_'), false);
  assert.equal(f.tabs.updated.length, 3); // initial A, initial B, then local calculation page
  assert.deepEqual(f.tabs.removed, [17, 18]);
  assert.equal((await f.rpc('report', { runId: 'stale' })).status, 'unavailable');
});

test('denied access from an owned tab immediately terminates the whole run; other tab cannot stop it', async () => {
  const f = fixture(), start = await f.rpc('start', { limit: 2 });
  await f.rpc('denied', { runId: start.runId }, 999);
  assert.equal(f.values.meshResearchPrivate.status, 'running');
  await f.rpc('denied', { runId: start.runId });
  assert.equal(f.values.meshResearchPrivate.status, 'error');
  assert.deepEqual(Array.from(f.values.meshResearchReport.reasons), ['RESEARCH_ACCESS_DENIED']);
  assert.equal(f.values.meshResearchPrivate.B.length, 0);
  assert.equal(f.values.meshResearchBatch, undefined);
});

test('unexpected document reload in B stops research, and a new start cannot return a previous success', async () => {
  const f = fixture(), start = await f.rpc('start', { limit: 1 });
  await f.rpc('attach', { origin: 1 });
  await f.rpc('snapshot', { runId: start.runId, phase: 'A', index: 0, groupId: '401', snapshot: snap() });
  await f.rpc('attach', { origin: 2 });
  await f.rpc('attach', { origin: 3 });
  assert.equal(f.values.meshResearchPrivate.status, 'error');
  assert.ok(f.values.meshResearchReport.reasons.includes('RESEARCH_DOCUMENT_RELOADED'));
  const fresh = await f.rpc('start', { limit: 1 });
  assert.notEqual(fresh.runId, start.runId);
  assert.equal(f.values.meshResearchReport.status, 'running');
  assert.equal(f.values.meshResearchReport.journals[0].categories.marks.status, 'unavailable');
});

test('an incomplete baseline snapshot advances research without manufacturing an A result', async () => {
  const f=fixture(), start=await f.rpc('start',{limit:2});
  f.values.meshResearchBatch.status='error'; f.values.meshResearchBatch.errorMessage='ATTENDANCE_PAGINATION_INCOMPLETE';
  await f.rpc('snapshot',{runId:start.runId,phase:'A',index:0,groupId:'401',snapshot:{status:'unavailable',baselineCaptureFailed:true,data:{},issues:['RESEARCH_BASELINE_CAPTURE_INCOMPLETE']}});
  assert.equal(f.values.meshResearchBatch.status,'running'); assert.equal(f.values.meshResearchBatch.currentIndex,1);
  assert.ok(f.tabs.updated.at(-1).url.includes('/402?'));
  assert.equal(f.values.meshResearchPrivate.A[0].data.marks,undefined);
});

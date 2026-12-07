import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadModule, plain } from '../helpers/vm.mjs';

const modelCode = readFileSync(new URL('../../src/virtual-journal-model.js', import.meta.url), 'utf8');
function model() {
  const context = vm.createContext({ crypto: webcrypto, Date, performance, structuredClone, setTimeout, clearTimeout });
  vm.runInContext(modelCode, context);
  return context.__MESH_VIRTUAL_JOURNAL_MODEL__;
}
const api = model();
let request = 0;
function data(groupId) {
  const student = Number(groupId) * 10;
  return {
    studentProfiles: [{ id: student, short_name: 'Вымышленный А' }, { id: student + 1, short_name: 'Вымышленный Б' }],
    marks: [{ id: student, group_id: Number(groupId), student_profile_id: student, schedule_lesson_id: 200001, name: '4', weight: 3 }],
    attendances: [{ id: student, student_profile_id: student, date: '01.09.2020' }],
    schedule: [{ id: 200001, group_id: Number(groupId), date: [2020, 9, 1] }],
    medicalRecommendations: [{ student_profile_id: student, date: '2020-09-01', type: 'SICK' }],
  };
}
function packet(context, kind, records, extra = {}) {
  return {
    runId: context.runId, operationId: context.operationId, requestId: 'synthetic-' + (++request),
    kind, scope: { groupIds: [context.groupId], page: 1, perPage: 100, subjectId: '501' },
    status: 200, parsed: true, payload: records, total: records.length, ...extra,
  };
}
function complete(store, context, overrides = {}) {
  const sources = { ...data(context.groupId), ...overrides };
  for (const kind of api.requiredKinds) store.accept(packet(context, kind, sources[kind]));
  store.confirm(context, context.groupId);
  return sources;
}
function core() { return loadModule('class-auto-loader.js', { expose: ['buildVirtualResult'] }).exposed; }

test('A → B → C uses sequential native-switch facade within one document and isolated snapshots', async () => {
  const store = new api.IsolatedJournalStore('run-sequential');
  const results = [];
  const selected = [];
  let exports = 0;
  let active = 0;
  const report = api.newRun(3);
  const collector = new api.VirtualCollector({
    store, activate: async () => {}, readiness: new api.DataReadinessController(store, 20),
    switcher: { async select(groupId) {
      active++; assert.equal(active, 1);
      selected.push(groupId); complete(store, store.current); active--;
      return groupId;
    } },
    capture: async (item, sources) => core().buildVirtualResult(item, sources, null),
    save: async (_item, _ctx, _sources, result) => results.push(result),
    exportFile: async () => { exports++; },
  });
  await collector.run(['401', '402', '403'].map(id => ({ id, text: 'Тестовый предмет' })), { report });
  assert.deepEqual(selected, ['401', '402', '403']);
  assert.deepEqual(results.map(result => result.students.length), [2, 2, 2]);
  assert.equal(exports, 1);
  assert.equal(report.status, 'completed');
});

test('A → B → A creates a fresh operation and rejects late responses for the first visit', () => {
  const store = new api.IsolatedJournalStore('run-repeat');
  const first = store.begin('401'); complete(store, first);
  const old = store.snapshot(first);
  const second = store.begin('402'); complete(store, second);
  assert.equal(store.accept(packet(first, 'marks', data('401').marks)), 'late');
  assert.equal(store.current, second);
  const revisit = store.begin('401');
  assert.notEqual(revisit.operationId, first.operationId);
  assert.equal(revisit.sources.marks.data.length, 0);
  complete(store, revisit, { marks: [] });
  assert.equal(store.snapshot(revisit).marks.data.length, 0);
  assert.equal(old.marks.data.length, 1);
  assert.equal(store.lateResponses, 1);
});

for (const kind of ['studentProfiles', 'marks', 'attendances']) {
  test(`${kind} cannot mix groups or inherit a previous visit's data`, () => {
    const store = new api.IsolatedJournalStore('run-' + kind);
    const first = store.begin('401'); complete(store, first); store.snapshot(first);
    const next = store.begin('402');
    assert.equal(store.accept(packet(first, kind, data('401')[kind])), 'late');
    assert.equal(next.sources[kind].data.length, 0);
    const wrongScope = packet(next, kind, data('401')[kind], { scope: { groupIds: ['401'] } });
    assert.equal(store.accept(wrongScope), 'ambiguous');
    assert.equal(next.sources[kind].data.length, 0);
  });
}

test('complete profiles retain pupils without marks and a completely mark-free journal', () => {
  const store = new api.IsolatedJournalStore('run-empty');
  const context = store.begin('401');
  complete(store, context, { marks: [] });
  const result = core().buildVirtualResult({ text: 'Тестовый предмет' }, store.snapshot(context), null);
  assert.equal(result.students.length, 2);
  assert.equal(result.marks.length, 0);
});

test('multiple and weighted marks for one pupil and lesson remain distinct', () => {
  const store = new api.IsolatedJournalStore('run-stacks');
  const context = store.begin('401');
  const marks = [...data('401').marks, { ...data('401').marks[0], id: 4011, name: '5' }];
  complete(store, context, { marks });
  const result = core().buildVirtualResult({ text: 'Тестовый предмет' }, store.snapshot(context), null);
  assert.equal(result.marks.length, 2);
  assert.equal(result.marks[0].weight, 3);
  assert.equal(result.students.length, 2);
});

test('pagination needs an explicit total and contiguous pages; short and missing-total pages stay partial', () => {
  const store = new api.IsolatedJournalStore('run-pages');
  const context = store.begin('401');
  const rows = data('401').studentProfiles;
  store.accept(packet(context, 'studentProfiles', rows.slice(0, 1), { total: null }));
  assert.equal(context.sources.studentProfiles.status, 'partial');
  store.accept(packet(context, 'studentProfiles', rows.slice(1), {
    total: 2, scope: { groupIds: ['401'], page: 2, perPage: 1 },
  }));
  assert.equal(context.sources.studentProfiles.status, 'error'); // page-size drift is an error
  const fresh = store.begin('401');
  store.accept(packet(fresh, 'studentProfiles', rows.slice(1), {
    total: 2, scope: { groupIds: ['401'], page: 2, perPage: 1 },
  }));
  assert.equal(fresh.sources.studentProfiles.status, 'partial');
  store.accept(packet(fresh, 'studentProfiles', rows.slice(0, 1), {
    total: 2, scope: { groupIds: ['401'], page: 1, perPage: 1 },
  }));
  assert.equal(fresh.sources.studentProfiles.status, 'nonempty');
  assert.equal(fresh.sources.studentProfiles.data.length, 2);
});

test('retry replaces a page; duplicate delivery of a request does not accumulate records', () => {
  const store = new api.IsolatedJournalStore('run-retry');
  const context = store.begin('401');
  const first = packet(context, 'marks', data('401').marks);
  store.accept(first);
  assert.equal(store.accept(first), 'duplicate');
  store.accept(packet(context, 'marks', [{ ...data('401').marks[0], name: '5' }]));
  assert.equal(context.sources.marks.data.length, 1);
  assert.equal(context.sources.marks.data[0].name, '5');
});

test('unscoped empty responses are partial, errors differ, 401/403 terminate readiness', async () => {
  const store = new api.IsolatedJournalStore('run-access');
  const context = store.begin('401'); store.confirm(context, '401');
  store.accept(packet(context, 'attendances', [], { scope: { groupIds: [] }, total: 0 }));
  assert.equal(context.sources.attendances.status, 'partial');
  store.accept(packet(context, 'marks', [], { status: 403 }));
  await assert.rejects(new api.DataReadinessController(store, 2).wait(context), { code: 'VJE_ACCESS_DENIED' });
});

test('missing responses and partial coverage produce an explicit timeout without a snapshot', async () => {
  const store = new api.IsolatedJournalStore('run-timeout');
  const context = store.begin('401'); store.confirm(context, '401');
  await assert.rejects(new api.DataReadinessController(store, 1).wait(context), { code: 'VJE_DATA_INCOMPLETE' });
  assert.equal(context.sources.marks.status, 'timeout');
  assert.throws(() => store.snapshot(context), { code: 'VJE_DATA_INCOMPLETE' });
});

test('new run rejects previous-run packets and requires independent journal identity confirmation', () => {
  const first = new api.IsolatedJournalStore('run-old');
  const context = first.begin('401');
  const next = new api.IsolatedJournalStore('run-new');
  const current = next.begin('401');
  assert.equal(next.accept(packet(context, 'marks', data('401').marks)), 'foreign');
  assert.throws(() => next.confirm(current, '999'), { code: 'VJE_JOURNAL_MAPPING_UNCONFIRMED' });
  assert.notEqual(api.newRun(1).runId, api.newRun(1).runId);
});

test('stop during readiness aborts collection and prevents export', async () => {
  const store = new api.IsolatedJournalStore('run-stop');
  const context = store.begin('401'); store.confirm(context, '401');
  const controller = new AbortController();
  const waiting = new api.DataReadinessController(store, 100).wait(context, controller.signal);
  controller.abort();
  await assert.rejects(waiting, { code: 'VJE_STOPPED' });
  let exported = false;
  const collector = new api.VirtualCollector({
    store, activate: async () => {}, switcher: {}, readiness: {}, capture() {}, save() {},
    exportFile: async () => { exported = true; },
  });
  await assert.rejects(collector.run([{ id: '401' }], { signal: controller.signal, report: api.newRun(1) }), { code: 'VJE_STOPPED' });
  assert.equal(exported, false);
});

test('unavailable journal fails the run without exporting a partial report', async () => {
  const store = new api.IsolatedJournalStore('run-unavailable');
  let exported = false;
  const collector = new api.VirtualCollector({
    store, activate: async () => {},
    switcher: { select: async () => { throw api.codeError('VJE_SWITCH_UNAVAILABLE'); } },
    exportFile: async () => { exported = true; },
  });
  await assert.rejects(collector.run([{ id: '401' }], { report: api.newRun(1) }), { code: 'VJE_SWITCH_UNAVAILABLE' });
  assert.equal(exported, false);
});

test('unscoped comments are bound only by proven mark lesson IDs and preserve duplicate comment records', () => {
  const store = new api.IsolatedJournalStore('run-comments');
  const context = store.begin('401');
  const comments = [{ id: 1, student_id: 4010, schedule_lesson_id: 200001, comment: 'Вымышленный текст' },
    { id: 1, student_id: 4010, schedule_lesson_id: 200001, comment: 'Вымышленный текст' }];
  assert.equal(store.accept(packet(context, 'lessonComments', comments,
    { scope: { groupIds: [], lessonIds: ['200001'] } })), 'pending');
  complete(store, context);
  context.required.push('lessonComments');
  assert.equal(store.state(context).status, 'ready');
  assert.equal(store.snapshot(context).lessonComments.data.length, 2);
});

test('medical matching without group ID requires exact full roster and the proven period', () => {
  const store = new api.IsolatedJournalStore('run-medical');
  const context = store.begin('401');
  store.accept(packet(context, 'marks', data('401').marks, {
    scope: { groupIds: ['401'], dateFrom: '2020-09-01', dateTo: '2020-09-30' },
  }));
  store.accept(packet(context, 'studentProfiles', data('401').studentProfiles));
  const result = store.accept(packet(context, 'medicalRecommendations', data('401').medicalRecommendations, {
    scope: { groupIds: [], studentIds: ['4010', '4011'], dateFrom: '2020-09-01', dateTo: '2020-09-30' },
  }));
  assert.equal(result, 'nonempty');
  const ambiguous = store.accept(packet(context, 'medicalRecommendations', [], {
    scope: { groupIds: [], studentIds: ['4010'], dateFrom: '2020-09-01', dateTo: '2020-09-30' },
  }));
  assert.equal(ambiguous, 'ambiguous');
});

test('wrong pupil membership and prototype-like source names cannot make a report ready', () => {
  const store = new api.IsolatedJournalStore('run-validation');
  const context = store.begin('401');
  complete(store, context, { attendances: [{ student_profile_id: 99999 }] });
  assert.equal(store.state(context).code, 'VJE_STUDENT_MISMATCH');
  assert.equal(store.accept(packet(context, '__proto__', [])), 'unsupported');
  assert.equal({}.status, undefined);
});

test('shared calendar dictionaries stay separate from pupil sources', () => {
  const store = new api.IsolatedJournalStore('run-dictionary');
  const context = store.begin('401');
  store.accept(packet(context, 'periods', [], { payload: { id: 55, periods: [] }, scope: { dictionaryId: '55' } }));
  assert.equal(store.shared.size, 1);
  assert.equal(context.sources.studentProfiles.data.length, 0);
});

test('readiness includes in-flight required requests and refuses new required requests after a snapshot', () => {
  const store = new api.IsolatedJournalStore('run-flight');
  const context = store.begin('401');
  const waiting = packet(context, 'marks', data('401').marks);
  store.start(waiting);
  complete(store, context);
  assert.equal(store.state(context).status, 'waiting');
  assert.equal(store.sourceDiagnostics().marks.inFlightRequests, 1);
  assert.ok(store.issues().some(issue => issue.code === 'VJE_REQUESTS_PENDING' && issue.source === 'marks'));
  store.accept(waiting);
  assert.equal(store.state(context).status, 'ready');
  store.snapshot(context);
  const next = packet(context, 'marks', data('401').marks, { startedAt: context.sealedAt + 1 });
  assert.equal(store.start(next), 'late');
  assert.equal(store.failure, 'VJE_POST_SNAPSHOT_REQUEST');
});

test('filter drift and unknown request parameters cannot silently combine response pages', () => {
  const store = new api.IsolatedJournalStore('run-filter');
  const context = store.begin('401');
  store.accept(packet(context, 'marks', data('401').marks, { scope: { groupIds: ['401'], filters: { with_non_numeric_entries: ['true'] } } }));
  store.accept(packet(context, 'marks', data('401').marks, { scope: { groupIds: ['401'], filters: { with_non_numeric_entries: ['false'] } } }));
  assert.equal(context.sources.marks.error, 'VJE_FILTER_CHANGED');
  const fresh = store.begin('401');
  assert.equal(store.accept(packet(fresh, 'marks', [], { scope: { groupIds: ['401'], unrecognizedParameters: true } })), 'ambiguous');
  assert.equal(fresh.sources.marks.status, 'partial');
});

test('absence of a completeness proof has a specific blocker, distinct from an absent response', async () => {
  const store = new api.IsolatedJournalStore('run-no-total');
  const context = store.begin('401');
  store.confirm(context, '401');
  store.accept(packet(context, 'marks', [], { total: null }));
  await assert.rejects(new api.DataReadinessController(store, 1).wait(context), { code: 'VJE_PAGINATION_UNCONFIRMED' });
  assert.equal(context.sources.marks.status, 'partial');
  assert.equal(context.sources.studentProfiles.status, 'timeout');
});

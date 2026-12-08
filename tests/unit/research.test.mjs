import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { build, coreAdapter, calcAdapter, hookAdapter, domAdapter, switcherAdapter } from '../../experiments/virtual-journal-research/build.mjs';
import { loadModule, plain } from '../helpers/vm.mjs';
const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
function context() {
  const ctx = vm.createContext({ performance, structuredClone, setTimeout, clearTimeout });
  vm.runInContext(read('src/virtual-journal-model.js'), ctx);
  vm.runInContext(read('experiments/virtual-journal-research/comparison-model.js'), ctx);
  return { ctx, model: ctx.__MESH_RESEARCH_MODEL__, vje: ctx.__MESH_VIRTUAL_JOURNAL_MODEL__ };
}
const { model, vje } = context();
const period = { from: '2020-09-01', to: '2020-09-30' };
const data = { students: [{ id: '4010', name: 'PRIVATE_PUPIL_SENTINEL' }], marks: [{ id: 1, student_profile_id: 4010, name: '5', weight: 3 }],
  attendances: [], schedule: [{ id: 200001 }], medicalRecommendations: [{ student_profile_id: 4010, type: 'PRIVATE_MEDICAL_SENTINEL' }],
  lessonComments: [{ student_id: 4010, schedule_lesson_id: 200001, comment: 'PRIVATE_COMMENT_SENTINEL' }],
  commentExport: [{ id: 4010, text: 'PRIVATE_COMMENT_SENTINEL', count: 1 }], calculations: [{ id: 4010, average: { avg: 5, count: 3 } }],
  dom: [{ id: 4010, hybrid: { gradeCount: 2 } }], stacked: [{ id: 4010, count: 1 }], domFinals: [{ id: 4010, final: 5 }], studentProfiles: [{ id: 4010, final_marks: ['PRIVATE_FINAL_SENTINEL'] }] };
const snapshot = overrides => ({ status: 'research-candidate', period, data: structuredClone(data), details: {}, durationMs: 100, ...overrides });

test('research report compares locally but cannot return private values, IDs, comments, medical data or record hashes', () => {
  const report = model.report({ runId: 'research-uuid', startedAt: 1, status: 'completed', queue: [{ id: '401', text: 'PRIVATE_SUBJECT_SENTINEL' }], A: [snapshot()], B: [snapshot()], observationMs: 30000 });
  assert.equal(report.journals[0].categories.marks.status, 'observed-match');
  assert.equal(report.verifiedWorkingExport, false);
  assert.equal(report.completenessProvenByEquality, false);
  const text = JSON.stringify(report);
  assert.equal(text.includes('PRIVATE_'), false);
  assert.equal(text.includes('"4010"'), false);
  assert.equal(text.includes('student_profile_id'), false);
  assert.equal(text.includes('hash'), false);
});
for (const category of Object.keys(data)) test(`research detects a ${category} difference without leaking its contents`, () => {
  const a = snapshot(), b = snapshot(); b.data[category].push({ secret: 'PRIVATE_CHANGED_SENTINEL' });
  const result = model.compare(a, b, 1);
  assert.equal(result.categories[category].status, 'different');
  assert.equal(result.categories[category].onlyB, 1);
  assert.equal(JSON.stringify(result).includes('PRIVATE_'), false);
});

test('same records in a different order match; duplicate/hidden and weighted records retain their multiplicity and fields', () => {
  assert.equal(model.difference(data.marks, [...data.marks].reverse()).status, 'observed-match');
  assert.equal(model.difference([...data.marks, ...data.marks], data.marks).onlyA, 1);
  assert.equal(model.difference(data.marks, [{ ...data.marks[0], weight: 1 }]).status, 'different');
  assert.equal(model.difference([{ ...data.marks[0], hidden: true }], [{ ...data.marks[0], hidden: false }]).status, 'different');
});

test('missing data is unavailable, an empty successful source is not inferred, different or unknown periods are not comparable', () => {
  const a = snapshot(), b = snapshot(); delete b.data.medicalRecommendations;
  assert.equal(model.compare(a, b, 1).categories.medicalRecommendations.status, 'unavailable');
  assert.equal(model.difference([], []).status, 'observed-match');
  b.period = { from: '2020-08-01', to: '2020-09-30' };
  assert.equal(model.compare(a, b, 1).categories.marks.status, 'not-comparable');
  b.period = {};
  assert.equal(model.compare(a, b, 1).period, 'unconfirmed');
});

let req = 0;
function packet(ctx, kind, extra = {}) { return { runId: ctx.runId, operationId: ctx.operationId, requestId: 'request-' + ++req, kind,
  scope: { groupIds: [ctx.groupId], page: 1, perPage: 300 }, status: 200, parsed: true, total: 1,
  payload: [{ id: 1, student_profile_id: 4010 }], ...extra }; }

test('research keeps observing every source and same-source failure after the first latched adapter error', () => {
  const ledger = new model.Ledger(vje, 'research'); const ctx = ledger.begin('401');
  ledger.accept(packet(ctx, 'marks', { pagination: { headers: { pages: true }, pages: null, invalidHeaders: ['pages'] } }));
  ledger.accept(packet(ctx, 'marks', { scope: { groupIds: ['401'], unrecognizedParameters: true, unrecognizedParameterNames: ['future_filter'] } }));
  ledger.accept(packet(ctx, 'attendances'));
  const result = ledger.snapshot();
  assert.ok(result.issues.includes('VJE_PAGINATION_HEADER_INVALID'));
  assert.ok(result.pool.attendances);
  const safe = result.observations.marks.map(model.sourceSummary);
  assert.ok(safe.some(d => d.error === 'VJE_PAGINATION_HEADER_INVALID'));
  assert.ok(safe.some(d => d.unknownParameters.includes('future_filter')));
});

test('research quarantine does not assign ambiguous responses; A → B → A and late responses remain isolated', () => {
  const ledger = new model.Ledger(vje, 'research'); const first = ledger.begin('401');
  ledger.accept(packet(first, 'marks'));
  const old = packet(first, 'medicalRecommendations');
  const second = ledger.begin('402'); ledger.accept(old);
  ledger.accept(packet(second, 'medicalRecommendations', { scope: { groupIds: [], page: 1, perPage: 300 } }));
  assert.equal(ledger.snapshot().pool.medicalRecommendations, undefined);
  assert.equal(ledger.store.lateResponses, 1);
  ledger.begin('401'); assert.equal(ledger.snapshot().pool.marks, undefined);
});

test('access denial is fatal even if ambiguous, late or after a prior nonfatal error', () => {
  const ledger = new model.Ledger(vje, 'research'); const ctx = ledger.begin('401');
  ledger.accept(packet(ctx, 'marks', { scope: { groupIds: [] } })); ledger.begin('402');
  assert.throws(() => ledger.accept(packet(ctx, 'marks', { status: 403 })), { code: 'RESEARCH_ACCESS_DENIED' });
  assert.equal(ledger.accessDenied, true);
});

test('build adapters preserve the original A resume/calculation bodies and bounded instrumented virtual switcher', () => {
  const original = read('src/class-auto-loader.js'), adapted = coreAdapter(original);
  const resume = original.slice(original.indexOf('  async function resumeIfRunning()'), original.indexOf('  window.__MESH_HELPER_CLASS_AUTO_LOADER__'));
  assert.ok(adapted.includes(resume));
  for (const name of ['averageForStudent', 'attendanceForStudent', 'possibleFinal']) {
    const start = original.indexOf('  function ' + name), end = original.indexOf('\n  function ', start + 5);
    assert.ok(adapted.includes(original.slice(start, end)));
  }
  assert.equal(adapted.includes('    exportCsv,'), false);
  assert.equal(adapted.includes('\n  resumeIfRunning();'), false);
  const calc = calcAdapter(original);
  for (const name of ['exportWorkbook', 'exportAllClassesWorkbook']) {
    const start = original.indexOf('  async function ' + name), end = original.indexOf('\n  function ', start + 5);
    assert.ok(calc.includes(original.slice(start, end)));
  }
  assert.ok(calc.includes('downloadWorkbook: (_filename, sheets)'));
  const engine = read('src/virtual-journal-engine.js');
  const expected = engine.slice(engine.indexOf('    target(groupId)'), engine.indexOf('    async select(groupId'))
    .replaceAll('if (error.code === "VJE_STOPPED") throw error;', 'if (error.code !== "VJE_SWITCH_UNAVAILABLE") throw error;');
  assert.ok(switcherAdapter(engine).includes(expected));
  assert.ok(switcherAdapter(engine).includes('setInterval(check, 100)'));
  assert.ok(switcherAdapter(engine).includes("this.trace.phase='route'"));
  assert.equal(domAdapter(read('src/hybrid-counter.js')).includes('new MutationObserver'), false);
});

test('A research hook preserves baseline legacy messages and fetch arguments; B keeps operation tags', async () => {
  const original = read('src/marks-api-hook.js'), modified = hookAdapter(original);
  async function run(code, mode) {
    const posts = [], calls = [], listeners = new Map();
    const location = { origin: 'https://school.mos.ru' };
    const win = { location, addEventListener: (name, fn) => listeners.set(name, fn), dispatchEvent() {},
      postMessage: value => posts.push(value), fetch: async (...args) => {
        calls.push(args); return { status: 200, headers: { get: key => key === 'x-total-count' ? '1' : null }, clone: () => ({ json: async () => data.marks }) };
      } };
    vm.runInContext(code, vm.createContext({ window: win, performance, location, URL,
      document: { querySelectorAll: () => [] }, CustomEvent: class {}, console, setTimeout, clearTimeout }));
    if (mode) listeners.get('message')({ source: win, origin: location.origin, data: { source: 'mesh-helper-vje', type: 'context', version: 1,
      runId: 'research', operationId: 'operation', groupId: '401', enabled: true, researchMode: mode } });
    const init = { credentials: 'include' };
    await win.fetch('/api/ej/core/teacher/v1/marks?group_ids=401', init); await Promise.resolve();
    return { posts, calls, init };
  }
  const baseline = await run(original), a = await run(modified, 'A'), b = await run(modified, 'B');
  const legacy = result => plain(result.posts.filter(p => ['marks-response', 'api-response'].includes(p.type)).map(({ at, ...p }) => p));
  assert.deepEqual(legacy(a), legacy(baseline));
  assert.equal(a.calls.length, 1); assert.equal(b.calls.length, 1);
  assert.equal(a.calls[0][1], a.init);
  assert.ok(a.posts.some(p => p.type === 'response'));
  assert.equal(a.posts.filter(p => p.type === 'marks-response').at(-1).virtual, undefined);
  assert.equal(b.posts.filter(p => p.type === 'marks-response').at(-1).virtual.groupIds[0], '401');
});

test('research build is separate and preserves production manifest and reviewed runtime hashes', async () => {
  const before = read('manifest.json');
  const output = await build('/tmp/mesh-research-unit');
  const manifest = JSON.parse(readFileSync(output + '/manifest.json'));
  assert.equal(read('manifest.json'), before);
  assert.deepEqual(manifest.permissions, JSON.parse(before).permissions);
  assert.deepEqual(manifest.content_security_policy, JSON.parse(before).content_security_policy);
  assert.equal(manifest.content_scripts.some(g => g.js.includes('src/class-auto-loader.js')), false);
  assert.equal(manifest.background.service_worker, 'research/worker.js');
  assert.equal(manifest.content_scripts.flatMap(g => g.js).some(p => /panel-shell|admin-collector/.test(p)), false);
});

test('different native filter sets cannot silently become compatible results, and values stay private', () => {
  const a = snapshot({ filters: { marks: ['PRIVATE_FILTER_A'] } }), b = snapshot({ filters: { marks: ['PRIVATE_FILTER_B'] } });
  const result = model.compare(a, b, 1);
  assert.equal(result.categories.marks.status, 'not-comparable');
  assert.equal(result.sources.marks.filters, 'different');
  assert.equal(JSON.stringify(result).includes('PRIVATE_'), false);
});

test('shared dictionaries stay separate and their failures are observed without polluting pupil sources', () => {
  const ledger = new model.Ledger(vje, 'research'); const ctx = ledger.begin('401');
  ledger.accept(packet(ctx, 'periods', { scope: { dictionaryId: '51' }, payload: { id: 51, periods: [] } }));
  ledger.accept(packet(ctx, 'attestationPeriods', { scope: { dictionaryId: '52' }, payload: {}, status: 500 }));
  const result = ledger.snapshot();
  assert.equal(result.pool.periods, undefined);
  assert.equal(result.details.periods.mappingStatus, 'shared');
  assert.ok(result.issues.includes('RESEARCH_SHARED_SOURCE_UNCONFIRMED'));
});

test('candidate rows with a foreign pupil cannot enter a known complete roster', () => {
  const ledger = new model.Ledger(vje, 'research'); const ctx = ledger.begin('401');
  ledger.accept(packet(ctx, 'studentProfiles', { payload: [{ id: 4010 }] }));
  ledger.accept(packet(ctx, 'marks', { payload: [{ id: 1, student_profile_id: 9999 }] }));
  const result = ledger.snapshot();
  assert.equal(result.pool.marks, undefined);
  assert.ok(result.issues.includes('RESEARCH_STUDENT_RELATION_UNCONFIRMED'));
});

test('period equality is checked across the entire locked queue, not merely each A/B pair', () => {
  const first = snapshot(), second = snapshot({ period: { from: '2020-08-01', to: '2020-08-31' } });
  const r = model.report({ runId: 'research', status: 'completed', startedAt: 1, queue: [{}, {}], A: [first, second], B: [first, second] });
  assert.equal(r.periodConsistency, 'different');
  assert.equal(r.assessment, 'not-comparable');
  assert.equal(r.journals[0].categories.marks.status, 'not-comparable');
});

test('research-only HTTP observer sees an unknown API failure without parsing body or copying URL', async () => {
  const posts = []; let reads = 0;
  const location = { origin: 'https://school.mos.ru' };
  class Xhr {
    constructor() { this.status = 500; this.listeners = {}; }
    open() {} send() {} addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    get responseText() { reads++; return 'PRIVATE_BODY_SENTINEL'; }
  }
  const win = { location, XMLHttpRequest: Xhr, addEventListener() {}, dispatchEvent() {}, postMessage: value => posts.push(value),
    fetch: async () => ({ status: 500, clone() { reads++; throw Error('body must not be read'); } }) };
  vm.runInContext(hookAdapter(read('src/marks-api-hook.js')), vm.createContext({ window: win, URL, location, performance,
    CustomEvent: class {}, document: { querySelectorAll: () => [] }, console, setTimeout, clearTimeout }));
  await win.fetch('/api/ej/unknown?private=PRIVATE_VALUE_SENTINEL');
  const xhr = new Xhr(); xhr.open('GET', '/api/ej/unknown?private=PRIVATE_VALUE_SENTINEL'); xhr.send(); for (const fn of xhr.listeners.load || []) fn.call(xhr);
  assert.equal(reads, 0);
  assert.equal(posts.filter(p => p.source === 'mesh-research-http-status').length, 2);
  assert.equal(JSON.stringify(posts).includes('PRIVATE_'), false);
  assert.equal(JSON.stringify(posts).includes('/api/'), false);
});

test('an already-installed MAIN hook is reported as a conflict, rather than silently pretending research capture works', () => {
  const posts = [], win = { __meshHelperMarksHookInstalled: true, postMessage: value => posts.push(value) };
  vm.runInContext(hookAdapter(read('src/marks-api-hook.js')), vm.createContext({ window: win, location: { origin: 'https://school.mos.ru' } }));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].source, 'mesh-research-conflict');
});

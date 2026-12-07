import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { loadModule, plain } from '../helpers/vm.mjs';
const sandbox = vm.createContext({ performance, structuredClone, setTimeout, clearTimeout });
vm.runInContext(readFileSync(new URL('../../src/virtual-journal-model.js', import.meta.url), 'utf8'), sandbox);
const api = sandbox.__MESH_VIRTUAL_JOURNAL_MODEL__;
let sequence = 0;
const headers = (pages = 1, pageSize = 300) => ({ pages, pageSize, totalEntries: null, totalCount: null,
  headers: { pages: true, pageSize: true, totalEntries: false, totalCount: false }, invalidHeaders: [] });
function fixture(confirmed = false) {
  // Synthetic policy evidence only; real engine passes no confirmation options.
  const store = new api.IsolatedJournalStore('medical-run', { confirmedPageCountKinds: confirmed ? ['medicalRecommendations'] : [] });
  const current = store.begin('401'); store.confirm(current, '401');
  return { store, current };
}
function packet(f, count = 224, pagination = headers(), extra = {}) {
  return { runId: f.current.runId, operationId: f.current.operationId, requestId: 'medical-' + ++sequence,
    kind: 'medicalRecommendations', status: 200, parsed: true, pagination,
    scope: { groupIds: ['401'], page: 1, perPage: 1000 },
    payload: Array.from({ length: count }, (_, n) => ({ id: n + 1, student_profile_id: 4010 })), ...extra };
}
function basics(f) {
  const data = { marks: [{ id: 1, group_id: 401, student_profile_id: 4010 }], studentProfiles: [{ id: 4010 }, { id: 4011 }], attendances: [], schedule: [] };
  for (const [kind, payload] of Object.entries(data)) f.store.accept(packet(f, 0, null, {
    kind, payload, total: payload.length, scope: { groupIds: ['401'], page: 1, perPage: 1000,
      dateFrom: '2020-09-01', dateTo: '2020-09-30' },
  }));
}

test('production medical 1000 → 300 / 224 is unconfirmed, without either reproduced false error or an invented total', () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f)), 'partial');
  const d = f.store.sourceDiagnostics().medicalRecommendations;
  assert.equal(d.error, null);
  assert.equal(d.requestedPageSize, 1000);
  assert.equal(d.effectivePageSize, 300);
  assert.equal(d.expectedRecords, null);
  assert.equal(d.receivedRecords, 224);
  assert.equal(d.completenessStatus, 'unconfirmed');
  assert.equal(d.completenessReason, 'PAGES_SEMANTICS_UNCONFIRMED');
  assert.equal(f.current.sources.medicalRecommendations.total, null);
});

test('trusted synthetic Pages contract supports complete-by-pages, without storing a total', () => {
  const f = fixture(true); basics(f);
  assert.equal(f.store.accept(packet(f)), 'nonempty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'complete-by-pages');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessMethod, 'pages');
  assert.equal(f.store.state().status, 'ready');
  assert.equal(f.store.snapshot(f.current).medicalRecommendations.total, null);
});

test('multi-page proof requires all declared pages, contiguous numbering, fixed filters and a bounded final page', () => {
  const f = fixture(true), p = headers(3, 2);
  const send = (page, ids) => f.store.accept(packet(f, 0, p, {
    scope: { groupIds: ['401'], page, perPage: 1000, filters: { start_date: ['2020-09-01'] } },
    payload: ids.map(id => ({ id, student_profile_id: 4010 })),
  }));
  assert.equal(send(3, [5]), 'partial');
  assert.equal(send(1, [1, 2]), 'partial');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'incomplete');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessReason, 'MISSING_PAGES');
  assert.equal(send(2, [3, 4]), 'nonempty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'complete-by-pages');
});

for (const [label, count, p, expected] of [
  ['oversized body', 301, headers(), 'VJE_PAGE_RECORD_COUNT_MISMATCH'],
  ['short intermediate page', 1, headers(2, 2), 'VJE_PAGE_RECORD_COUNT_MISMATCH'],
  ['zero Pages but records', 1, headers(0), 'VJE_PAGE_RECORD_COUNT_MISMATCH'],
  ['conflicting totals', 2, { ...headers(), totalEntries: 2, totalCount: 3,
    headers: { pages: true, pageSize: true, totalEntries: true, totalCount: true } }, 'VJE_TOTAL_HEADERS_CONFLICT'],
]) test(`medical pagination rejects ${label}`, () => {
  const f = fixture(true);
  assert.equal(f.store.accept(packet(f, count, p)), 'error');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.error, expected);
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'error');
});

for (const pages of [0, 1]) test(`explicit empty medical page, Pages=${pages}, distinguishes page proof from zero total`, () => {
  const f = fixture(true);
  assert.equal(f.store.accept(packet(f, 0, headers(pages))), 'empty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.expectedRecords, null);
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'complete-by-pages');
});

test('no pagination headers remains unconfirmed and incoming packets cannot assert page semantics', () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f, 0, null, { pagesAreTotal: true, confirmedPageCountKinds: ['medicalRecommendations'] })), 'partial');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'unconfirmed');
  const g = fixture(); // an independent packet claim, without page-size drift from the previous request
  assert.equal(g.store.accept(packet(g, 224, headers(), { pagesAreTotal: true })), 'partial');
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.completenessReason, 'PAGES_SEMANTICS_UNCONFIRMED');
});

test('both requested and effective page sizes must remain consistent between pages', () => {
  const f = fixture(true), p = headers(2, 2);
  f.store.accept(packet(f, 2, p));
  assert.equal(f.store.accept(packet(f, 1, p, { scope: { groupIds: ['401'], page: 2, perPage: 500 } })), 'error');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.error, 'VJE_REQUESTED_PAGE_SIZE_CHANGED');
});

test('in-flight requests postpone page completeness and are not bypassed by complete page counts', () => {
  const f = fixture(true); basics(f);
  const retry = packet(f);
  f.store.start(retry);
  f.store.accept(packet(f));
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'incomplete');
  assert.equal(f.store.state().status, 'waiting');
  f.store.accept(retry);
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'complete-by-pages');
  assert.equal(f.store.state().status, 'ready');
});

test('late medical A cannot enter B; complete pagination cannot assign an ambiguous medical response', () => {
  const f = fixture(true), old = packet(f);
  f.store.begin('402');
  assert.equal(f.store.accept(old), 'late');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.receivedRecords, 0);
  const g = fixture(true); basics(g);
  assert.equal(g.store.accept(packet(g, 224, headers(), { scope: { groupIds: [], page: 1, perPage: 1000,
    studentIds: ['4010'], dateFrom: '2020-09-01', dateTo: '2020-09-30' } })), 'ambiguous');
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.mappingReason, 'ROSTER_PERIOD_UNCONFIRMED');
  assert.equal(g.store.state().status, 'waiting');
});

test('normalized medical dates bind the complete roster and exact marks period; changed period is rejected', () => {
  const f = fixture(true); basics(f);
  assert.equal(f.store.accept(packet(f, 224, headers(), { scope: { groupIds: [], page: 1, perPage: 1000,
    studentIds: ['4010', '4011'], dateFrom: '2020-09-01', dateTo: '2020-09-30' } })), 'nonempty');
  const g = fixture(true); basics(g);
  assert.equal(g.store.accept(packet(g, 224, headers(), { scope: { groupIds: ['401'], page: 1, perPage: 1000,
    dateFrom: '2020-08-01', dateTo: '2020-09-30' } })), 'ambiguous');
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.mappingReason, 'MEDICAL_PERIOD_MISMATCH');
});

test('X-Total-Count retains its independent complete-by-total evidence when the server caps page size', () => {
  const f = fixture();
  const p = { ...headers(), totalCount: 224, headers: { ...headers().headers, totalCount: true } };
  assert.equal(f.store.accept(packet(f, 224, p)), 'nonempty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'complete-by-total');
});

async function hookProbe(transport, query, payload = []) {
  const posts = [];
  class Xhr {
    constructor() { this.listeners = {}; this.status = 200; this.responseText = JSON.stringify(payload); }
    open() {} send() {} getResponseHeader(name) { return ({ pages: '1', pagesize: '300' })[name.toLowerCase()] ?? null; }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  }
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: {
    XMLHttpRequest: Xhr,
    fetch: async () => ({ status: 200, headers: { get: name => ({ pages: '1', pagesize: '300' })[name.toLowerCase()] ?? null }, clone: () => ({ json: async () => payload }) }),
    postMessage: value => posts.push(value),
  } });
  loaded.listeners.get('message')({ source: loaded.window, origin: 'https://school.mos.ru', data: {
    source: 'mesh-helper-vje', type: 'context', version: 1, enabled: true,
    runId: 'medical-run', operationId: 'medical-operation', groupId: '401',
  } });
  const url = '/api/ej/core/teacher/v1/emias_medical_recommendations?page=1&per_page=1000&' + query;
  if (transport === 'fetch') { await loaded.window.fetch(url); await Promise.resolve(); }
  else { const xhr = new Xhr(); xhr.open('GET', url); xhr.send(); for (const fn of xhr.listeners.load || []) fn.call(xhr); }
  return posts.find(p => p.type === 'response');
}

for (const transport of ['fetch', 'XHR']) test(`${transport} normalizes medical start_date/end_date, names unknown parameters without values`, async () => {
  const p = await hookProbe(transport, 'start_date=01.09.2020&end_date=2020-09-30&student_profile_ids=4010,4011');
  assert.equal(p.scope.unrecognizedParameters, false);
  assert.equal(p.scope.dateFrom, '2020-09-01');
  assert.equal(p.scope.dateTo, '2020-09-30');
  assert.equal(p.scope.dateIssue, null);
  assert.deepEqual(plain(p.scope.filters.start_date), ['2020-09-01']);
  const unknown = await hookProbe(transport, 'start_date=2020-09-01&end_date=2020-09-30&future_filter=synthetic-secret-never-copy');
  assert.equal(unknown.scope.unrecognizedParameters, true);
  assert.deepEqual(plain(unknown.scope.unrecognizedParameterNames), ['future_filter']);
  assert.equal(JSON.stringify(unknown).includes('synthetic-secret-never-copy'), false);
  const f = fixture();
  f.store.accept({ ...unknown, runId: f.current.runId, operationId: f.current.operationId });
  assert.deepEqual(plain(f.store.sourceDiagnostics().medicalRecommendations.unknownParameters), ['future_filter']);
});

for (const [dates, issue] of [
  ['start_date=2020-02-31&end_date=2020-09-30', 'INVALID_DATE_PARAMETERS'],
  ['start_date=2020-09-01', 'INCOMPLETE_DATE_PARAMETERS'],
  ['start_date=2020-09-01&start_at=2020-08-01&end_date=2020-09-30', 'CONFLICTING_DATE_PARAMETERS'],
]) test(`medical date validation: ${issue}`, async () => {
  const p = await hookProbe('fetch', dates);
  assert.equal(p.scope.dateIssue, issue);
  const f = fixture();
  assert.equal(f.store.accept({ ...p, operationId: f.current.operationId }), 'ambiguous');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.mappingReason, issue);
});

test('page proof cannot combine different filters or duplicate records across pages', () => {
  const f = fixture(true), p = headers(2, 2);
  f.store.accept(packet(f, 2, p, { scope: { groupIds: ['401'], page: 1, perPage: 1000, filters: { academic_year_id: ['1'] } } }));
  assert.equal(f.store.accept(packet(f, 1, p, { scope: { groupIds: ['401'], page: 2, perPage: 1000, filters: { academic_year_id: ['2'] } } })), 'error');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.error, 'VJE_FILTER_CHANGED');
  const g = fixture(true);
  g.store.accept(packet(g, 2, p));
  g.store.accept(packet(g, 2, p, { scope: { groupIds: ['401'], page: 2, perPage: 1000 } }));
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'incomplete');
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.completenessReason, 'DUPLICATE_RECORDS');
});

test('unknown parameter names are bounded and sanitized independently of their secret-like values', async () => {
  const p = await hookProbe('fetch', 'start_date=2020-09-01&end_date=2020-09-30&student_profile_ids%5B%5D=synthetic-private-value&bad.name=synthetic-private-value');
  assert.deepEqual(plain(p.scope.unrecognizedParameterNames), ['student_profile_ids[]', 'unsupported_name']);
  assert.equal(JSON.stringify(p).includes('synthetic-private-value'), false);
  const many = await hookProbe('fetch', Array.from({ length: 30 }, (_, n) => `future_field_${n}=synthetic-private-value`).join('&'));
  assert.equal(many.scope.unrecognizedParameterNames.length, 20);
  assert.equal(many.scope.unknownParametersTruncated, true);
});

test('equivalent medical date formats do not create false filter drift; valid leap dates are normalized', async () => {
  const f = fixture(); basics(f);
  const common = 'group_ids=401&';
  for (const dates of ['start_date=01.09.2020&end_date=30.09.2020', 'start_date=2020-09-01&end_date=2020-09-30']) {
    const p = await hookProbe('fetch', common + dates);
    assert.equal(f.store.accept({ ...p, operationId: f.current.operationId, requestId: 'dates-' + ++sequence }), 'partial');
    assert.equal(f.store.sourceDiagnostics().medicalRecommendations.error, null);
  }
  const leap = await hookProbe('fetch', 'start_date=29.02.2020&end_date=01.03.2020');
  assert.equal(leap.scope.dateFrom, '2020-02-29');
  assert.equal(leap.scope.dateIssue, null);
});

test('response structure is required before a trusted page-count contract can prove completeness', () => {
  const f = fixture(true);
  assert.equal(f.store.accept(packet(f, 0, headers(), { payload: [null] })), 'error');
  const d = f.store.sourceDiagnostics().medicalRecommendations;
  assert.equal(d.completenessStatus, 'error');
  assert.equal(d.completenessReason, 'VJE_RESPONSE_SHAPE');
  assert.equal(d.receivedRecords, 0);
});

test('medical responses with dates wait for the marks period instead of binding to timing alone', () => {
  const f = fixture(true);
  const p = packet(f, 224, headers(), { scope: { groupIds: ['401'], page: 1, perPage: 1000,
    dateFrom: '2020-09-01', dateTo: '2020-09-30' } });
  assert.equal(f.store.accept(p), 'pending');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.mappingStatus, 'pending');
  basics(f);
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.mappingStatus, 'matched');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'complete-by-pages');
  assert.equal(f.store.state().status, 'ready');
});

test('an unconfirmed Pages contract waits for deadline, distinguished from an early primary failure', async () => {
  const f = fixture(); basics(f); f.store.accept(packet(f));
  await assert.rejects(new api.DataReadinessController(f.store, 1).wait(f.current), error => {
    assert.equal(error.code, 'VJE_PAGINATION_UNCONFIRMED');
    assert.equal(error.deadline, true);
    assert.ok(error.issues.some(i => i.reason === 'PAGES_SEMANTICS_UNCONFIRMED'));
    return true;
  });
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'unconfirmed');
});

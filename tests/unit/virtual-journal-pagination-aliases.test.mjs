import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { loadModule, plain } from '../helpers/vm.mjs';
const sandbox = vm.createContext({ performance, structuredClone, setTimeout, clearTimeout });
vm.runInContext(readFileSync(new URL('../../src/virtual-journal-model.js', import.meta.url), 'utf8'), sandbox);
const api = sandbox.__MESH_VIRTUAL_JOURNAL_MODEL__;
const keys = ['pages', 'pageSize', 'totalEntries', 'totalCount', 'totalEntriesPlain', 'page', 'perPage'];
const meta = values => ({ ...Object.fromEntries(keys.map(key => [key, null])), ...values,
  headers: Object.fromEntries(keys.map(key => [key, values[key] != null])), invalidHeaders: [] });
const medical = (total = 276) => meta({ page: 1, pages: 1, pageSize: 300, perPage: 300, totalEntriesPlain: total });
let sequence = 0;
function fixture() { const store = new api.IsolatedJournalStore('aliases-run'); const current = store.begin('401'); store.confirm(current, '401'); return { store, current }; }
function packet(f, count = 276, pagination = medical(), extra = {}) {
  return { runId: f.current.runId, operationId: f.current.operationId, requestId: 'aliases-' + ++sequence,
    kind: 'medicalRecommendations', status: 200, parsed: true, pagination,
    payload: Array.from({ length: count }, (_, n) => ({ id: n + 1, student_profile_id: 4010 })),
    scope: { groupIds: ['401'], page: 1, perPage: 1000 }, ...extra };
}

test('confirmed medical Page/Pages/Pagesize/Per-Page/Total-Entries gives explicit total proof for 276 records', () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f)), 'nonempty');
  const d = f.store.sourceDiagnostics().medicalRecommendations;
  assert.equal(d.completenessStatus, 'complete-by-total');
  assert.equal(d.completenessMethod, 'total');
  assert.equal(d.expectedRecords, 276);
  assert.equal(d.receivedRecords, 276);
  assert.equal(d.requestedPageSize, 1000);
  assert.equal(d.effectivePageSize, 300);
  assert.equal(d.requestedPage, 1);
  assert.equal(d.responsePage, 1);
  assert.equal(d.headers.totalEntriesPlain, true);
  assert.equal(d.headerValues.perPage, 300);
  assert.deepEqual(plain(d.totalHeaderSources), ['Total-Entries']);
  assert.equal(d.pagesSemanticsConfirmed, false); // explicit total does not require the Pages-only policy
});

for (const name of ['totalEntriesPlain', 'totalEntries', 'totalCount']) test(`total proof via ${name}, using Per-Page without Pagesize`, () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f, 2, meta({ page: 1, pages: 1, perPage: 300, [name]: 2 }))), 'nonempty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.effectivePageSize, 300);
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'complete-by-total');
});

test('all three consistent total aliases and both size aliases agree', () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f, 276, meta({ ...medical(), totalEntries: 276, totalCount: 276 }))), 'nonempty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.totalHeaderSources.length, 3);
});

for (const [a, b] of [['totalEntriesPlain', 'totalEntries'], ['totalEntriesPlain', 'totalCount'], ['totalEntries', 'totalCount']]) {
  test(`conflicting total aliases ${a}/${b} stop collection`, () => {
    const f = fixture();
    assert.equal(f.store.accept(packet(f, 2, meta({ page: 1, pages: 1, perPage: 300, [a]: 2, [b]: 3 }))), 'error');
    assert.equal(f.store.sourceDiagnostics().medicalRecommendations.error, 'VJE_TOTAL_HEADERS_CONFLICT');
  });
}

for (const [label, p, count, scope, code] of [
  ['size aliases disagree', meta({ page: 1, pages: 1, pageSize: 300, perPage: 200, totalEntriesPlain: 276 }), 276, {}, 'VJE_PAGE_SIZE_HEADERS_CONFLICT'],
  ['Page disagrees with request', meta({ page: 2, pages: 2, perPage: 300, totalEntriesPlain: 600 }), 300, {}, 'VJE_PAGE_HEADER_MISMATCH'],
  ['Page is zero', meta({ page: 0, pages: 1, perPage: 300, totalEntriesPlain: 0 }), 0, {}, 'VJE_PAGINATION_HEADER_INVALID'],
  ['Page exceeds Pages', meta({ page: 2, pages: 1, perPage: 300, totalEntriesPlain: 276 }), 276, { page: 2 }, 'VJE_PAGE_OUT_OF_RANGE'],
  ['body is short', medical(), 275, {}, 'VJE_PAGE_RECORD_COUNT_MISMATCH'],
  ['plain total is invalid', meta({ page: 1, pages: 1, perPage: 300, totalEntriesPlain: -1 }), 0, {}, 'VJE_PAGINATION_HEADER_INVALID'],
]) test(`new headers reject ${label}`, () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f, count, p, { scope: { groupIds: ['401'], page: 1, perPage: 1000, ...scope } })), 'error');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.error, code);
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'error');
});

for (const pages of [0, 1]) test(`Total-Entries=0 and Page=1/Pages=${pages} prove an empty result`, () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f, 0, meta({ page: 1, pages, perPage: 300, totalEntriesPlain: 0 }))), 'empty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.expectedRecords, 0);
});

test('multi-page total alias needs all response pages, with consistent effective size and total', () => {
  const f = fixture();
  const p = meta({ page: 2, pages: 2, perPage: 2, totalEntriesPlain: 3 });
  assert.equal(f.store.accept(packet(f, 0, p, { scope: { groupIds: ['401'], page: 2, perPage: 1000 }, payload: [{ id: 3, student_profile_id: 4010 }] })), 'partial');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessReason, 'MISSING_PAGES');
  assert.equal(f.store.accept(packet(f, 2, meta({ page: 1, pages: 2, perPage: 2, totalEntriesPlain: 3 }))), 'nonempty');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.receivedPages, 2);
});

test('Page can supply a missing request page, but cannot create missing earlier pages', () => {
  const f = fixture();
  assert.equal(f.store.accept(packet(f, 1, meta({ page: 2, pages: 2, perPage: 1, totalEntriesPlain: 2 }), {
    scope: { groupIds: ['401'], perPage: 1000 },
  })), 'partial');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessReason, 'MISSING_PAGES');
});

test('new aliases do not waive medical ownership, late response isolation, or absent-total proof', () => {
  const f = fixture(); const old = packet(f);
  assert.equal(f.store.accept({ ...old, scope: { groupIds: ['402'], page: 1, perPage: 1000 } }), 'ambiguous');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.receivedRecords, 0);
  f.store.begin('402');
  assert.equal(f.store.accept(old), 'late');
  const g = fixture();
  assert.equal(g.store.accept(packet(g, 224, meta({ page: 1, pages: 1, perPage: 300 }))), 'partial');
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.expectedRecords, null);
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.completenessStatus, 'unconfirmed');
});

for (const transport of ['fetch', 'XHR']) test(`${transport} captures new headers without exposing raw invalid values or unrelated headers`, async () => {
  const posts = [], reads = [], payload = Array.from({ length: 276 }, (_, n) => ({ id: n + 1, student_profile_id: 4010 }));
  const values = { page: '1', pages: '1', pagesize: '300', 'per-page': '300', 'total-entries': '276', authorization: 'synthetic-private-value' };
  const get = name => { reads.push(name.toLowerCase()); return values[name.toLowerCase()] ?? null; };
  class Xhr {
    constructor() { this.status = 200; this.responseText = JSON.stringify(payload); this.listeners = {}; }
    open() {} send() { return 'native-send'; } getResponseHeader(name) { return get(name); }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  }
  const native = { status: 200, headers: { get }, clone: () => ({ json: async () => payload }) };
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: {
    fetch: async () => native, XMLHttpRequest: Xhr, postMessage: value => posts.push(value),
  } });
  loaded.listeners.get('message')({ source: loaded.window, origin: 'https://school.mos.ru', data: {
    source: 'mesh-helper-vje', type: 'context', version: 1, enabled: true,
    runId: 'aliases-run', operationId: 'operation-aliases', groupId: '401',
  } });
  const url = '/api/ej/core/teacher/v1/emias_medical_recommendations?group_ids=401&page=1&per_page=1000';
  async function send() {
    if (transport === 'fetch') { assert.equal(await loaded.window.fetch(url), native); await Promise.resolve(); }
    else { const xhr = new Xhr(); xhr.open('GET', url); assert.equal(xhr.send(), 'native-send'); for (const fn of xhr.listeners.load || []) fn.call(xhr); }
    return posts.filter(p => p.type === 'response').at(-1);
  }
  const result = await send();
  assert.equal(result.pagination.totalEntriesPlain, 276);
  assert.equal(result.pagination.perPage, 300);
  assert.equal(result.pagination.page, 1);
  assert.equal(result.total, 276);
  assert.equal(reads.includes('authorization'), false);
  assert.equal(JSON.stringify(result).includes('synthetic-private-value'), false);
  const f = fixture();
  assert.equal(f.store.accept({ ...result, operationId: f.current.operationId }), 'nonempty');
  values['total-entries'] = 'synthetic-invalid-raw-value';
  const invalid = await send();
  assert.equal(invalid.pagination.totalEntriesPlain, null);
  assert.ok(invalid.pagination.invalidHeaders.includes('totalEntriesPlain'));
  assert.equal(JSON.stringify(invalid).includes('synthetic-invalid-raw-value'), false);
});

test('consistent totals can switch aliases between pages, but a changed total still fails', () => {
  const f = fixture();
  f.store.accept(packet(f, 2, meta({ page: 1, pages: 2, perPage: 2, totalEntriesPlain: 3 })));
  assert.equal(f.store.accept(packet(f, 0, meta({ page: 2, pages: 2, pageSize: 2, totalCount: 3 }), {
    scope: { groupIds: ['401'], page: 2, perPage: 1000 }, payload: [{ id: 3, student_profile_id: 4010 }],
  })), 'nonempty');
  const g = fixture();
  g.store.accept(packet(g, 2, meta({ page: 1, pages: 2, perPage: 2, totalEntriesPlain: 3 })));
  assert.equal(g.store.accept(packet(g, 0, meta({ page: 2, pages: 2, perPage: 2, totalEntriesPlain: 4 }), {
    scope: { groupIds: ['401'], page: 2, perPage: 1000 }, payload: [{ id: 3, student_profile_id: 4010 }, { id: 4, student_profile_id: 4010 }],
  })), 'error');
  assert.equal(g.store.sourceDiagnostics().medicalRecommendations.error, 'VJE_TOTAL_CHANGED');
});

test('duplicates across pages cannot satisfy Total-Entries', () => {
  const f = fixture();
  f.store.accept(packet(f, 2, meta({ page: 1, pages: 2, perPage: 2, totalEntriesPlain: 3 })));
  assert.equal(f.store.accept(packet(f, 0, meta({ page: 2, pages: 2, perPage: 2, totalEntriesPlain: 3 }), {
    scope: { groupIds: ['401'], page: 2, perPage: 1000 }, payload: [{ id: 2, student_profile_id: 4010 }],
  })), 'partial');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.completenessReason, 'DUPLICATE_RECORDS');
  assert.equal(f.store.sourceDiagnostics().medicalRecommendations.receivedRecords, 2);
});

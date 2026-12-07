import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { loadModule, plain } from '../helpers/vm.mjs';

const context = vm.createContext({ crypto: webcrypto, Date, performance, structuredClone, setTimeout, clearTimeout });
vm.runInContext(readFileSync(new URL('../../src/virtual-journal-model.js', import.meta.url), 'utf8'), context);
const api = context.__MESH_VIRTUAL_JOURNAL_MODEL__;
const flags = { pages: false, pageSize: false, totalEntries: false, totalCount: false };
const metadata = (values = {}) => ({ ...Object.fromEntries(Object.keys(flags).map(k => [k, null])),
  ...values, headers: Object.fromEntries(Object.keys(flags).map(k => [k, values[k] != null])), invalidHeaders: [] });
const mesh = (total, size = 300, pages = Math.ceil(total / size) || 1) => metadata({ pages, pageSize: size, totalEntries: total });
let sequence = 0;
function fixture() {
  const store = new api.IsolatedJournalStore('pagination-run');
  const current = store.begin('401'); store.confirm(current, '401');
  return { store, current };
}
const rows = count => Array.from({ length: count }, (_, i) => ({ id: i + 1 }));
function packet(current, payload, pagination, extra = {}) {
  return { runId: current.runId, operationId: current.operationId, requestId: 'page-' + ++sequence,
    kind: 'marks', status: 200, parsed: true, payload, pagination,
    scope: { groupIds: ['401'], page: 1, perPage: pagination?.pageSize ?? 300 }, ...extra };
}
function accept(f, count, p = mesh(count), extra) { return f.store.accept(packet(f.current, rows(count), p, extra)); }

test('confirmed MESH marks contract: Pages=1, Pagesize=300, total entries=65, no X-Total-Count', () => {
  const f = fixture();
  assert.equal(accept(f, 65), 'nonempty');
  assert.equal(f.current.sources.marks.total, 65);
  assert.equal(f.current.sources.marks.data.length, 65);
  const d = plain(f.store.sourceDiagnostics().marks);
  assert.equal(d.expectedRecords, 65);
  assert.equal(d.receivedRecords, 65);
  assert.equal(d.expectedPages, 1);
  assert.equal(d.pageSize, 300);
  assert.equal(d.mappingStatus, 'matched');
  assert.equal(d.paginationStatus, 'complete');
  assert.deepEqual(d.headers, { pages: true, pageSize: true, totalEntries: true, totalCount: false, totalEntriesPlain: false, page: false, perPage: false });
});

for (const pages of [0, 1]) test(`explicit zero entries with Pages=${pages} is empty, not missing`, () => {
  const f = fixture();
  assert.equal(accept(f, 0, mesh(0, 300, pages)), 'empty');
  assert.equal(f.store.sourceDiagnostics().marks.paginationStatus, 'complete');
});

test('out-of-order multi-page responses need every page, exact page lengths and total distinct records', () => {
  const f = fixture(), p = mesh(5, 2);
  assert.equal(f.store.accept(packet(f.current, [{ id: 5 }], p, { scope: { groupIds: ['401'], page: 3, perPage: 2 } })), 'partial');
  assert.equal(f.store.sourceDiagnostics().marks.paginationReason, 'MISSING_PAGES');
  assert.equal(accept(f, 2, p), 'partial');
  assert.equal(f.store.accept(packet(f.current, [{ id: 3 }, { id: 4 }], p, { scope: { groupIds: ['401'], page: 2, perPage: 2 } })), 'nonempty');
  assert.equal(f.store.sourceDiagnostics().marks.receivedPages, 3);
  assert.equal(f.current.sources.marks.data.length, 5);
});

test('page retry replaces records and duplicate IDs across pages cannot prove completeness', () => {
  const f = fixture(), p = mesh(4, 2);
  accept(f, 2, p);
  const second = packet(f.current, [{ id: 2 }, { id: 3 }], p, { scope: { groupIds: ['401'], page: 2, perPage: 2 } });
  assert.equal(f.store.accept(second), 'partial');
  assert.equal(f.store.accept(second), 'duplicate');
  assert.equal(f.store.sourceDiagnostics().marks.paginationReason, 'DUPLICATE_RECORDS');
  assert.equal(f.store.accept({ ...second, requestId: 'retry-' + ++sequence, payload: [{ id: 3 }, { id: 4 }] }), 'nonempty');
});

for (const [label, p, count, extra, code] of [
  ['two totals disagree', metadata({ pages: 1, pageSize: 300, totalEntries: 65, totalCount: 66 }), 65, {}, 'VJE_TOTAL_HEADERS_CONFLICT'],
  ['page count disagrees with total', mesh(65, 300, 2), 65, {}, 'VJE_PAGE_COUNT_MISMATCH'],
  ['last page has too few records', mesh(65), 64, {}, 'VJE_PAGE_RECORD_COUNT_MISMATCH'],
  ['empty body with nonzero total', mesh(1), 0, {}, 'VJE_PAGE_RECORD_COUNT_MISMATCH'],
  ['records beyond zero total', mesh(0), 1, {}, 'VJE_PAGE_RECORD_COUNT_MISMATCH'],
  ['requested page exceeds Pages', mesh(65), 65, { scope: { groupIds: ['401'], page: 2, perPage: 300 } }, 'VJE_PAGE_OUT_OF_RANGE'],
  ['invalid header', { ...mesh(65), pages: null, invalidHeaders: ['pages'] }, 65, {}, 'VJE_PAGINATION_HEADER_INVALID'],
  ['zero pages for nonempty response', mesh(65, 300, 0), 65, {}, 'VJE_PAGE_COUNT_MISMATCH'],
  ['zero page size', metadata({ pages: 1, pageSize: 0, totalEntries: 65 }), 65, {}, 'VJE_PAGINATION_HEADER_INVALID'],
  ['unsafe total count', metadata({ totalCount: Number.MAX_SAFE_INTEGER + 1 }), 65, {}, 'VJE_PAGINATION_HEADER_INVALID'],
]) test(`contradictory pagination: ${label}`, () => {
  const f = fixture();
  assert.equal(accept(f, count, p, extra), 'error');
  assert.equal(f.current.sources.marks.error, code);
  assert.equal(f.store.mappingErrors, 0);
  assert.equal(f.store.sourceDiagnostics().marks.paginationStatus, 'error');
});

test('metadata changes across pages fail without mixing a new result set', () => {
  const f = fixture(); accept(f, 2, mesh(4, 2));
  assert.equal(accept(f, 2, mesh(5, 2)), 'error');
  assert.equal(f.current.sources.marks.error, 'VJE_TOTAL_CHANGED');
});

test('X-Total-Count still works alone or alongside consistent MESH headers', () => {
  for (const p of [metadata({ totalCount: 2 }), metadata({ pages: 1, pageSize: 300, totalEntries: 2, totalCount: 2 })]) {
    const f = fixture(); assert.equal(accept(f, 2, p), 'nonempty');
  }
});

test('missing totals and incomplete MESH headers stay partial per source; no inheritance from marks', () => {
  const f = fixture(); accept(f, 2);
  assert.equal(f.store.accept(packet(f.current, [], metadata(), { kind: 'attendances' })), 'partial');
  assert.equal(f.store.sourceDiagnostics().attendances.paginationReason, 'TOTAL_HEADER_MISSING');
  assert.equal(f.store.sourceDiagnostics().attendances.headers.pages, false);
  const g = fixture();
  assert.equal(accept(g, 2, metadata({ totalEntries: 2 })), 'partial');
  assert.equal(g.store.sourceDiagnostics().marks.paginationReason, 'MESH_HEADERS_INCOMPLETE');
});

test('mapping and pagination blockers are independent and both survive deadline diagnostics', async () => {
  const f = fixture();
  f.store.accept(packet(f.current, rows(2), metadata(), { scope: { groupIds: ['402'], page: 1, perPage: 300 } }));
  const d = plain(f.store.sourceDiagnostics().marks);
  assert.equal(d.mappingStatus, 'ambiguous');
  assert.equal(d.mappingReason, 'GROUP_MISMATCH');
  assert.equal(d.paginationReason, 'TOTAL_HEADER_MISSING');
  assert.equal(d.receivedRecords, 0); // unassigned response is not accepted as current journal data
  assert.equal(d.lastResponseRecords, 2);
  await assert.rejects(new api.DataReadinessController(f.store, 1).wait(f.current), error => {
    assert.equal(error.code, 'VJE_READINESS_UNCONFIRMED');
    assert.ok(error.issues.some(i => i.category === 'mapping' && i.source === 'marks'));
    assert.ok(error.issues.some(i => i.category === 'pagination' && i.source === 'marks'));
    return true;
  });
  assert.equal(f.store.mappingErrors, 1);
  assert.equal(JSON.stringify(d).includes('401'), false);
});

test('unknown query parameters and malformed headers are both diagnosed without recording parameter values', () => {
  const f = fixture();
  accept(f, 2, { ...mesh(2), pages: null, invalidHeaders: ['pages'] }, {
    scope: { groupIds: ['401'], unrecognizedParameters: true },
  });
  const d = f.store.sourceDiagnostics().marks;
  assert.equal(d.mappingReason, 'UNRECOGNIZED_QUERY_PARAMETERS');
  assert.equal(d.paginationReason, 'VJE_PAGINATION_HEADER_INVALID');
  assert.equal(f.store.issues().filter(i => i.source === 'marks').length, 2);
});

test('historical mapping counter cannot relabel a current pagination-only blocker', async () => {
  const f = fixture();
  f.store.accept(packet(f.current, [], metadata(), { scope: { groupIds: ['402'] } }));
  f.store.accept(packet(f.current, [], metadata()));
  assert.equal(f.store.mappingErrors, 1);
  assert.equal(f.store.sourceDiagnostics().marks.mappingStatus, 'matched');
  await assert.rejects(new api.DataReadinessController(f.store, 1).wait(f.current), { code: 'VJE_PAGINATION_UNCONFIRMED' });
});

for (const transport of ['fetch', 'XHR']) test(`${transport} reads only seven pagination headers, preserves native result, and feeds the MESH contract to the model`, async () => {
  const posts = [], reads = [], payload = rows(65);
  const values = { pages: '1', pagesize: '300', 'x-pagination-total-entries': '65' };
  const get = name => { reads.push(name.toLowerCase()); return values[name.toLowerCase()] ?? null; };
  class Xhr {
    constructor() { this.listeners = {}; this.status = 200; this.responseText = JSON.stringify(payload); }
    open() {} send() { return 'native-send'; }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    getResponseHeader(name) { return get(name); }
    emit() { for (const fn of this.listeners.load || []) fn.call(this); }
  }
  const nativeResponse = { status: 200, headers: { get }, clone: () => ({ json: async () => payload }) };
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: {
    fetch: async () => nativeResponse, XMLHttpRequest: Xhr, postMessage: value => posts.push(value),
  } });
  loaded.listeners.get('message')({ source: loaded.window, origin: 'https://school.mos.ru', data: {
    source: 'mesh-helper-vje', type: 'context', version: 1, enabled: true,
    runId: 'pagination-run', operationId: 'operation-page', groupId: '401',
  } });
  const url = '/api/ej/core/teacher/v1/marks?group_ids=401&page=1&per_page=300';
  if (transport === 'fetch') { assert.equal(await loaded.window.fetch(url), nativeResponse); await Promise.resolve(); }
  else { const xhr = new Xhr(); xhr.open('GET', url); assert.equal(xhr.send(), 'native-send'); xhr.emit(); }
  const result = posts.find(p => p.type === 'response');
  assert.equal(result.pagination.totalEntries, 65);
  assert.equal(result.pagination.headers.totalCount, false);
  assert.deepEqual(reads.sort(), ['pages', 'pagesize', 'x-pagination-total-entries', 'x-total-count', 'total-entries', 'page', 'per-page'].sort());
  const f = fixture();
  assert.equal(f.store.accept({ ...result, runId: f.current.runId, operationId: f.current.operationId }), 'nonempty');
  values.pages = 'synthetic-invalid-header-never-copy';
  if (transport === 'fetch') { await loaded.window.fetch(url); await Promise.resolve(); }
  else { const xhr = new Xhr(); xhr.open('GET', url); xhr.send(); xhr.emit(); }
  const malformed = posts.filter(p => p.type === 'response').at(-1);
  assert.ok(malformed.pagination.invalidHeaders.includes('pages'));
  assert.equal(malformed.pagination.pages, null);
  assert.equal(JSON.stringify(malformed.pagination).includes('synthetic-invalid-header-never-copy'), false);
  values.pages = '1';
  if (transport === 'fetch') {
    nativeResponse.clone = () => ({ json: async () => { throw Error('synthetic JSON'); } });
    await loaded.window.fetch(url); await Promise.resolve(); await Promise.resolve();
  } else {
    const xhr = new Xhr(); xhr.responseText = 'invalid-json'; xhr.open('GET', url); xhr.send(); xhr.emit();
  }
  const invalidJSON = posts.filter(p => p.type === 'response').at(-1);
  assert.equal(invalidJSON.parsed, false);
  assert.equal(invalidJSON.pagination.headers.totalEntries, true);
});


for (const transport of ['fetch', 'XHR']) test(`OFF leaves ${transport} pagination headers unread`, async () => {
  const posts = [];
  let reads = 0;
  class Xhr {
    constructor() { this.listeners = {}; this.status = 200; this.responseText = '[]'; }
    open() {} send() {}
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    getResponseHeader() { reads++; return '0'; }
  }
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: {
    fetch: async () => ({ status: 200, headers: { get() { reads++; return '0'; } }, clone: () => ({ json: async () => [] }) }),
    XMLHttpRequest: Xhr, postMessage: value => posts.push(value),
  } });
  const url = '/api/ej/core/teacher/v1/marks?group_ids=401';
  if (transport === 'fetch') { await loaded.window.fetch(url); await Promise.resolve(); }
  else { const xhr = new Xhr(); xhr.open('GET', url); xhr.send(); for (const fn of xhr.listeners.load || []) fn.call(xhr); }
  assert.equal(reads, 0);
  assert.equal(posts.some(p => p.source === 'mesh-helper-vje'), false);
});


test('a record ownership error does not hide a contradictory pagination header', () => {
  const f = fixture();
  const p = { ...mesh(1), pages: null, invalidHeaders: ['pages'] };
  assert.equal(f.store.accept(packet(f.current, [{ id: 1, group_id: 402 }], p)), 'error');
  const d = f.store.sourceDiagnostics().marks;
  assert.equal(d.mappingReason, 'RECORD_GROUP_MISMATCH');
  assert.equal(d.paginationReason, 'VJE_PAGINATION_HEADER_INVALID');
  assert.equal(d.receivedRecords, 0);
  assert.ok(f.store.issues().some(i => i.category === 'mapping'));
  assert.ok(f.store.issues().some(i => i.category === 'pagination'));
});


test('server-declared effective size can differ from requested size without invalidating a total proof', () => {
  for (const requested of [100, 1000]) {
    const f = fixture();
    assert.equal(accept(f, 65, mesh(65), { scope: { groupIds: ['401'], page: 1, perPage: requested } }), 'nonempty');
    const d = f.store.sourceDiagnostics().marks;
    assert.equal(d.requestedPageSize, requested);
    assert.equal(d.effectivePageSize, 300);
    assert.equal(d.completenessStatus, 'complete-by-total');
  }
});

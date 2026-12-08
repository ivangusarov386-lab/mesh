import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

// VM integration only. The fixture emulates the native application's requests,
// not a real session, browser extension installation or production API.
for (const mode of ['legacy', 'mesh', 'mixed-blockers', 'early-error', 'medical-total']) test(`actual engine/hook/bridge/exporter: ${mode}, one worker-created document`, { timeout: 5000 }, async () => {
  const values = { meshHelperVirtualJournalEnabled: true };
  const changed = [];
  const runtime = [];
  const tabs = { created: 0, updated: 0, removed: [] };
  const source = file => readFileSync(new URL('../../src/' + file, import.meta.url), 'utf8');
  const storage = {
    get(keys, callback) {
      const result = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) result[key] = structuredClone(values[key]);
      if (callback) queueMicrotask(() => callback(result));
      else return Promise.resolve(result);
    },
    set(next, callback) {
      const changes = {};
      for (const [key, value] of Object.entries(next)) {
        changes[key] = { oldValue: values[key], newValue: structuredClone(value) };
        values[key] = structuredClone(value);
      }
      queueMicrotask(() => { for (const listener of changed) listener(changes, 'local'); callback?.(); });
      return Promise.resolve();
    },
  };
  const worker = vm.createContext({
    crypto: webcrypto, Date, performance, structuredClone, setTimeout, clearTimeout,
    importScripts() {},
    __MESH_HELPER_PERFORMANCE__: { begin: async () => null, navigation: async () => {} },
    chrome: {
      runtime: { onMessage: { addListener: fn => runtime.push(fn) } },
      storage: { local: storage },
      tabs: {
        create: async () => { tabs.created++; return { id: 17 }; },
        update: async () => { tabs.updated++; },
        remove: async id => { tabs.removed.push(id); },
      },
    },
  });
  vm.runInContext(source('virtual-journal-model.js'), worker);
  vm.runInContext(source('background.js'), worker);
  const queue = ['401', '402', '403'].map(id => ({ id, text: 'Тестовый предмет', classLabel: '5-Тест' }));
  await worker.startBackgroundBatch(queue, 'subject');
  assert.equal(values.meshHelperVirtualJournalDiagnostic.status, 'starting');
  assert.equal(values.meshHelperClassBatch.performanceRunId, undefined);

  const events = new Map(), started = new Set(), packets = [];
  let open = false, calls = 0, deferA;
  const location = { origin: 'https://school.mos.ru', pathname: '/teacher/study-process/journal/grade/401', search: '' };
  const nativeData = groupId => ({
    marks: [{ id: Number(groupId), group_id: Number(groupId), student_profile_id: Number(groupId) * 10, schedule_lesson_id: 200001, name: '4', weight: 3 }],
    student_profiles: [{ id: Number(groupId) * 10, short_name: 'Вымышленный А' }, { id: Number(groupId) * 10 + 1, short_name: 'Вымышленный Б' }],
    attendances: [],
    schedule_items: [{ id: 200001, group_id: Number(groupId), date: [2020, 9, 1] }],
    emias_medical_recommendations: mode === 'medical-total' ? Array.from({ length: 276 }, (_, n) => ({ id: Number(groupId) * 1000 + n, student_profile_id: Number(groupId) * 10 })) : [],
    average_marks_overall: [],
  });
  const doc = vm.createContext({
    crypto: webcrypto, Date, URL, URLSearchParams, AbortController, structuredClone, Blob, TextEncoder,
    performance: { timeOrigin: performance.timeOrigin, now: () => performance.now() },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    MutationObserver: class { observe() {} disconnect() {} },
    location, console: { log() {}, warn() {} },
    chrome: {
      runtime: {
        getURL: name => 'chrome-extension://synthetic/' + name,
        sendMessage(message, callback) { for (const listener of runtime) listener(message, { tab: { id: 17 } }, callback); },
      },
      storage: { local: storage, sync: { get: (_keys, callback) => callback({}) }, onChanged: { addListener: fn => changed.push(fn) } },
    },
    document: {
      hidden: true, readyState: 'complete', documentElement: {}, head: { appendChild() {} },
      createElement: () => ({ dataset: {} }),
      addEventListener() {},
      querySelector: selector => selector.includes('selectSingleChoiseOptionText') ? { click() { open = true; } } : null,
      querySelectorAll: selector => {
        if (!open || !selector.includes('-listItemBox')) return [];
        const groupId = /leftControlHeadSelectGroup-(\d+)-listItemBox/.exec(selector)?.[1];
        return groupId ? [{
          isConnected: true, getAttribute: () => null, getClientRects: () => [{}],
          click() {
            location.pathname = '/teacher/study-process/journal/grade/' + groupId;
            open = false;
            if (groupId === '402') deferA?.();
            nativeLoad(groupId);
          },
        }] : [];
      },
    },
  });
  doc.window = doc;
  doc.addEventListener = (name, fn) => { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); };
  doc.removeEventListener = (name, fn) => events.get(name)?.delete(fn);
  doc.dispatchEvent = event => { for (const listener of [...events.get(event.type) || []]) listener(event); };
  doc.postMessage = function(data) {
    const senderWindow = this;
    packets.push(data);
    queueMicrotask(() => {
      const event = { type: 'message', data: structuredClone(data), source: senderWindow, origin: location.origin };
      for (const listener of [...events.get('message') || []]) listener(event);
      if (data.type === 'context-ready' && !started.has('401')) nativeLoad('401');
    });
  };
  doc.fetch = async urlText => {
    calls++;
    const url = new URL(urlText, location.origin);
    const groupId = url.searchParams.get('group_ids');
    const kind = url.pathname.split('/').at(-1);
    const payload = nativeData(groupId)[kind];
    if (mode === 'early-error' && kind === 'schedule_items') await new Promise(() => {}); // unfinished native request at primary failure
    if (kind === 'average_marks_overall' && groupId === '401') await new Promise(resolve => { deferA = resolve; });
    const headers = mode === 'medical-total' && kind === 'emias_medical_recommendations' ? {
      page: '1', pages: '1', pagesize: '300', 'per-page': '300', 'total-entries': String(payload.length),
    } : mode === 'early-error' && kind === 'emias_medical_recommendations' ? { pages: 'invalid' } : kind === 'marks' && mode !== 'legacy' ? {
      pages: '1', pagesize: '300', 'x-pagination-total-entries': String(payload.length),
    } : mode === 'mixed-blockers' && kind === 'attendances' ? {} : { 'x-total-count': String(payload.length) };
    return { status: 200, headers: { get: name => headers[name.toLowerCase()] ?? null }, clone: () => ({ json: async () => structuredClone(payload) }) };
  };
  function nativeLoad(groupId) {
    if (started.has(groupId)) return;
    started.add(groupId);
    for (const kind of Object.keys(nativeData(groupId))) {
      if (kind === 'average_marks_overall' && groupId !== '401') continue;
      const base = kind === 'schedule_items' ? 'plan' : 'core';
      const unknown = mode === 'mixed-blockers' && kind === 'marks' ? '&fixture_unknown_parameter=true' : '';
      const requestedSize = mode === 'medical-total' && kind === 'emias_medical_recommendations' ? 1000 : 300;
      void doc.fetch(`/api/ej/${base}/teacher/v1/${kind}?group_ids=${groupId}&page=1&per_page=${requestedSize}${unknown}`);
    }
  }
  for (const file of ['virtual-journal-model.js', 'virtual-journal-engine.js', 'marks-api-bridge.js', 'marks-api-hook.js', 'class-workbook.js']) {
    vm.runInContext(source(file), doc);
  }
  if (mode === 'mixed-blockers') {
    const Parent = doc.__MESH_VIRTUAL_JOURNAL_MODEL__.DataReadinessController;
    doc.__MESH_VIRTUAL_JOURNAL_MODEL__.DataReadinessController = class extends Parent {
      constructor(store) { super(store, 10); } // test-only deadline; production remains 30 seconds
    };
  }
  const workbooks = [];
  const workbook = doc.__MESH_HELPER_CLASS_WORKBOOK__;
  doc.__MESH_HELPER_CLASS_WORKBOOK__ = {
    ...workbook, downloadWorkbook: (_name, sheets, options) => workbooks.push(workbook.buildWorkbookBlob(sheets, options)),
  };
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  runtime.push(message => { if (message.type === 'virtual-complete') finish(); });
  changed.push(changes => {
    if (changes.meshHelperVirtualJournalDiagnostic?.newValue?.status === 'error') finish();
  });
  vm.runInContext(source('class-auto-loader.js'), doc);
  await finished;

  if (mode === 'early-error') {
    const report = values.meshHelperVirtualJournalDiagnostic;
    assert.equal(report.primaryError, 'VJE_PAGINATION_HEADER_INVALID');
    assert.equal(workbooks.length, 0);
    assert.equal(report.sourceDetails.schedule.inFlightRequests, 1);
    assert.ok(report.issues.some(i => i.source === 'schedule' && i.code === 'VJE_REQUESTS_PENDING' && i.role === 'interrupted-by-stop'));
    assert.equal(report.errors.includes('VJE_REQUESTS_PENDING'), false);
    assert.equal(report.errors.includes('VJE_RESPONSE_TIMEOUT'), false);
    assert.equal(JSON.stringify(report).includes('Вымышленный'), false);
    return;
  }
  if (mode === 'mixed-blockers') {
    const report = values.meshHelperVirtualJournalDiagnostic;
    assert.equal(workbooks.length, 0);
    assert.equal(report.status, 'error');
    assert.ok(report.errors.includes('VJE_READINESS_UNCONFIRMED'));
    assert.ok(report.errors.includes('VJE_MAPPING_UNCONFIRMED'));
    assert.ok(report.errors.includes('VJE_PAGINATION_UNCONFIRMED'));
    assert.equal(report.sourceDetails.marks.paginationStatus, 'complete');
    assert.equal(report.sourceDetails.marks.mappingReason, 'UNRECOGNIZED_QUERY_PARAMETERS');
    assert.equal(report.sourceDetails.marks.receivedRecords, 0);
    assert.equal(report.sourceDetails.marks.lastResponseRecords, 1);
    assert.equal(report.sourceDetails.attendances.mappingStatus, 'matched');
    assert.equal(report.sourceDetails.attendances.paginationReason, 'TOTAL_HEADER_MISSING');
    assert.ok(report.issues.some(i => i.category === 'mapping' && i.source === 'marks'));
    assert.ok(report.issues.some(i => i.category === 'pagination' && i.source === 'attendances'));
    assert.equal(report.journals[0].sourceDetails.marks.mappingReason, 'UNRECOGNIZED_QUERY_PARAMETERS');
    assert.equal(JSON.stringify(report).includes('Вымышленный'), false);
    assert.equal(JSON.stringify(report).includes('200001'), false);
    return;
  }
  assert.equal(values.meshHelperVirtualJournalDiagnostic.sourceDetails.marks.paginationStatus, 'complete');
  assert.equal(values.meshHelperVirtualJournalDiagnostic.sourceDetails.marks.headers.totalEntries, mode !== 'legacy');
  if (mode === 'medical-total') {
    const d = values.meshHelperVirtualJournalDiagnostic.sourceDetails.medicalRecommendations;
    assert.equal(d.completenessStatus, 'complete-by-total');
    assert.equal(d.expectedRecords, 276);
    assert.equal(d.receivedRecords, 276);
    assert.equal(d.requestedPageSize, 1000);
    assert.equal(d.effectivePageSize, 300);
    assert.equal(d.responsePage, 1);
    assert.equal(d.headerValues.totalEntriesPlain, 276);
    assert.equal(values.meshHelperClassBatch.results['401'].medicalRecommendations.length, 276);
  }
  assert.equal(tabs.created, 1);
  assert.equal(tabs.updated, 0);
  assert.equal(calls, 16); // only fixture-initiated native requests
  assert.equal(workbooks.length, 1);
  assert.equal(values.meshHelperVirtualJournalDiagnostic.status, 'completed');
  assert.equal(values.meshHelperVirtualJournalDiagnostic.documentLoads, 1);
  assert.equal(values.meshHelperVirtualJournalResults.operations.length, 3);
  assert.equal(values.meshHelperClassBatch.results['401'].students.length, 2);
  assert.equal(values.meshHelperClassBatch.results['402'].marks[0].student_profile_id, 4020);
  assert.ok(values.meshHelperVirtualJournalDiagnostic.lateResponses >= 1);
  assert.equal(doc.__MESH_HELPER_API__.studentProfiles.length, 2);
  assert.equal(doc.__MESH_HELPER_API__.studentProfiles[0].id, 4030);
  assert.equal(JSON.stringify(values.meshHelperVirtualJournalDiagnostic).includes('Вымышленный'), false);
  assert.equal(JSON.stringify(values.meshHelperVirtualJournalDiagnostic).includes('200001'), false);
  assert.equal(packets.filter(packet => packet.source === 'mesh-helper-vje' && packet.type === 'request-start').length, 16);
});

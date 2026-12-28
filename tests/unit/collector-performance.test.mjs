import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { loadModule, plain } from '../helpers/vm.mjs';

const script = readFileSync(new URL('../../src/collector-performance.js', import.meta.url), 'utf8');
const enabledKey = 'meshHelperTeacherPerformanceEnabled';
const reportKey = 'meshHelperTeacherPerformanceReport';
const batchKey = 'meshHelperClassBatch';

function worker(storage = {}) {
  const handlers = [];
  let at = 100000;
  const chrome = {
    runtime: { id: 'synthetic-extension', onMessage: { addListener: fn => handlers.push(fn) } },
    storage: { local: {
      async get(key) { return { [key]: structuredClone(storage[key]) }; },
      async set(value) { Object.assign(storage, structuredClone(value)); },
    } },
    tabs: { create: async () => ({ id: 17 }), update: async () => {}, remove: async () => {} },
  };
  const context = vm.createContext({ chrome, performance: { timeOrigin: 100000, now: () => at - 100000 } });
  vm.runInContext(script, context);
  return { context, chrome, handlers, storage, api: context.__MESH_HELPER_PERFORMANCE__, time: value => { at = value; } };
}
function event(key, journal = 1, overrides = {}) {
  return { key, journal, phase: 'wait_api', kind: 'schedule', outcome: 'timeout', startAt: 100000, endAt: 112000, ...overrides };
}

test('diagnostics default off and administrative batches never create a teacher report', async () => {
  const a = worker();
  assert.equal(await a.api.begin(3), null);
  assert.equal(a.storage[reportKey], undefined);
  a.storage[enabledKey] = true;
  a.context.importScripts = () => {};
  vm.runInContext(readFileSync(new URL('../../src/background.js', import.meta.url), 'utf8'), a.context);
  await a.context.startBackgroundBatch([{ id: '999999', text: 'Вымышленный предмет' }], 'admin', 'meshHelperAdminBatch');
  assert.equal(a.storage[reportKey], undefined);
});

test('serialized writes, duplicate chunks and worker restart preserve a unified anonymous timeline', async () => {
  const storage = { [enabledKey]: true };
  const a = worker(storage);
  const runId = await a.api.begin(3);
  await Promise.all([
    a.api.append(runId, [event('first'), event('first')]),
    a.api.append(runId, [event('second', 2)]),
  ]);
  assert.equal(storage[reportKey].rows.length, 2);
  const restarted = worker(storage);
  await restarted.api.append(runId, [event('third', 3)]);
  const table = await restarted.api.table();
  assert.equal(table.length, 3);
  assert.equal(table[0].startMs, 0);
  assert.equal(table[0].durationMs, 12000);
  assert.equal('key' in table[0], false);
  assert.equal(await restarted.api.append('obsolete-run', [event('ignored')]), false);
});

test('diagnostic storage projects allowlisted fields and rejects arbitrary text and response payloads', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  await a.api.append(runId, [
    event('safe', 1, { medicalRecord: 'PRIVATE', url: 'https://private', studentId: 123456789, token: 'SECRET' }),
    event('bad-kind', 1, { kind: 'PRIVATE' }),
    event('bad-outcome', 1, { outcome: 'SECRET' }),
  ]);
  const json = JSON.stringify(a.storage[reportKey]);
  for (const privateValue of ['PRIVATE', 'SECRET', 'https://private', '123456789']) assert.equal(json.includes(privateValue), false);
  assert.equal(a.storage[reportKey].rows.length, 1);
});

test('navigation and stop are persisted before the worker tab can close', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(2);
  const batch = { performanceRunId: runId, currentIndex: 1 };
  await a.api.navigation(batch, 1);
  a.time(115000);
  await a.api.stop(batch);
  assert.equal(a.storage[reportKey].rows[0].journal, 2);
  assert.equal(a.storage[reportKey].rows[0].phase, 'navigate_request');
  assert.equal(a.storage[reportKey].status, 'stopped');
});

function waits(initialApi = {}, sourceStates = {}) {
  let at = 0;
  const timers = [];
  const spans = [];
  const perf = {
    now: () => at,
    state: kind => sourceStates[kind] || 'not-observed',
    span: (...args) => spans.push(args),
    timer: (...args) => spans.push(args),
  };
  const loaded = loadModule('class-auto-loader.js', {
    expose: ['waitForMarks', 'waitForApiKind'],
    window: { __MESH_HELPER_API__: initialApi, __MESH_HELPER_PERFORMANCE__: perf },
    globals: { setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; } },
  });
  return { ...loaded, timers, spans, time: value => { at = value; } };
}

test('an earlier successful empty response retains the original fallback wait and remains distinguishable', async () => {
  const a = waits({ studentProfiles: [] }, { studentProfiles: 'empty' });
  const wait = a.exposed.waitForApiKind('studentProfiles');
  assert.deepEqual(a.timers.map(timer => timer.delay), [4000]);
  a.time(6200);
  a.timers[0].callback();
  await wait;
  assert.equal(a.spans[0][0], 'timer_timeout');
  assert.equal(a.spans[0][4], true);
  assert.equal(a.spans[1][2], 'timeout');
  assert.equal(a.spans[1][4].responseState, 'empty');
});

test('empty event starts the original grace interval; a later fallback firing is marked ignored', async () => {
  const a = waits({}, { schedule: 'empty' });
  const wait = a.exposed.waitForApiKind('schedule', 12000);
  a.time(100);
  a.listeners.get('mesh-helper-api-updated')({ detail: { kind: 'schedule' } });
  assert.deepEqual(a.timers.map(timer => timer.delay), [12000, 1200]);
  a.time(2000);
  a.timers[1].callback();
  await wait;
  assert.equal(a.spans.find(row => row[0] === 'wait_api')[2], 'grace');
  a.time(13000);
  a.timers[0].callback();
  assert.equal(a.spans.at(-1)[0], 'timer_timeout');
  assert.equal(a.spans.at(-1)[4], false);
});

test('marks retain 15000 ms timeout and absence differs from an observed empty source', async () => {
  const a = waits();
  const wait = a.exposed.waitForMarks();
  assert.equal(a.timers[0].delay, 15000);
  a.time(16000);
  a.timers[0].callback();
  assert.equal(await wait, false);
  assert.equal(a.spans[1][2], 'timeout');
  assert.equal(a.spans[1][4].responseState, 'not-observed');
});

test('parallel source waits retain wall-clock maximum rather than serial total', async () => {
  const a = waits();
  const waiting = Promise.all(['studentProfiles', 'attendances', 'schedule', 'medicalRecommendations']
    .map(kind => a.exposed.waitForApiKind(kind, kind === 'schedule' ? 12000 : 4000)));
  for (const timer of a.timers.slice().sort((x, y) => x.delay - y.delay)) {
    a.time(timer.delay);
    timer.callback();
  }
  await waiting;
  const stages = a.spans.filter(row => row[0] === 'wait_api');
  assert.equal(stages.length, 4);
  assert.equal(Math.max(...a.timers.map(timer => timer.delay)), 12000);
  assert.ok(stages.every(row => row[3] === 0));
});

function page(a, { enabled = true, readDeferred = false } = {}) {
  const handlers = {};
  const observers = [];
  let at = 100200;
  let storageCallback;
  const chrome = {
    runtime: {
      id: 'synthetic-extension',
      sendMessage(message, callback) {
        const handler = a.handlers[0];
        handler(message, { id: 'synthetic-extension' }, callback);
      },
    },
    storage: {
      local: {
        get(keys, callback) {
          const values = {};
          for (const key of Array.isArray(keys) ? keys : [keys]) values[key] = a.storage[key];
          if (callback) {
            if (readDeferred) storageCallback = () => callback(values);
            else queueMicrotask(() => callback(values));
          } else return Promise.resolve(values);
        },
      },
      onChanged: { addListener: fn => { handlers.storage = fn; } },
    },
  };
  a.storage[enabledKey] = enabled;
  const context = vm.createContext({
    chrome, URL,
    location: { pathname: '/teacher/study-process/journal/grade/999999' },
    document: { hidden: true, readyState: 'complete', addEventListener: (key, fn) => { handlers[key] = fn; } },
    performance: {
      timeOrigin: 100000, now: () => at - 100000,
      getEntriesByType: () => [{ domContentLoadedEventEnd: 100, loadEventEnd: 150 }],
    },
    PerformanceObserver: class {
      constructor(fn) { this.callback = fn; observers.push(this); }
      observe() {}
      disconnect() {}
    },
  });
  context.window = context;
  context.addEventListener = (key, fn) => { handlers[key] = fn; };
  vm.runInContext(script, context);
  return { api: context.__MESH_HELPER_PERFORMANCE__, context, observers, handlers,
    read: () => storageCallback(), time: value => { at = value; } };
}

test('page resource timing and bridge statuses survive closure without storing URLs or medical data', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  a.storage[batchKey] = { status: 'running', currentIndex: 0, performanceRunId: runId, queue: [{ id: '999999' }] };
  const b = page(a);
  await b.api.ready;
  b.api.response('medicalRecommendations', [{ student_name: 'PRIVATE', medical: 'PRIVATE' }], 1, 100100);
  b.observers[0].callback({ getEntries: () => [{
    name: 'https://school.mos.ru/api/ej/core/teacher/v1/emias_medical_recommendations?profile_id=PRIVATE',
    initiatorType: 'fetch', startTime: 50, responseEnd: 125, responseStatus: 200,
  }] });
  b.api.event('run_finish', 'batch', 'completed');
  assert.equal(await b.api.flush(), true);
  assert.equal(a.storage[reportKey].status, 'completed');
  const restarted = worker(a.storage);
  const table = await restarted.api.table();
  const network = table.find(row => row.phase === 'network');
  assert.equal(network.startMs, 50);
  assert.equal(network.endMs, 125);
  assert.equal(network.httpStatus, 200);
  assert.equal(network.visibility, 'hidden');
  const receipt = table.find(row => row.phase === 'response_processed');
  assert.equal(receipt.responseState, 'nonempty');
  assert.equal(JSON.stringify(a.storage[reportKey]).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(a.storage[reportKey]).includes('999999'), false);
});

test('early empty response is preserved across asynchronous diagnostic initialization', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  a.storage[batchKey] = { status: 'running', currentIndex: 0, performanceRunId: runId, queue: [{ id: '999999' }] };
  const b = page(a, { readDeferred: true });
  b.api.response('studentProfiles', [], 0, 100150);
  b.read();
  await b.api.ready;
  assert.equal(b.api.state('studentProfiles'), 'empty');
  await b.api.flush();
  assert.equal(a.storage[reportKey].rows.find(row => row.phase === 'response_processed').responseState, 'empty');
});

test('failed diagnostic write can be retried without duplicate rows or loss of queued rows', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  a.storage[batchKey] = { status: 'running', currentIndex: 0, performanceRunId: runId, queue: [{ id: '999999' }] };
  const b = page(a);
  await b.api.ready;
  b.api.event('collector_resume');
  const originalSet = a.chrome.storage.local.set;
  a.chrome.storage.local.set = async () => { throw Error('synthetic quota'); };
  assert.equal(await b.api.flush(), false);
  a.chrome.storage.local.set = originalSet;
  assert.equal(await b.api.flush(), true);
  assert.equal(a.storage[reportKey].rows.filter(row => row.phase === 'collector_resume').length, 1);
});

test('switching diagnostics off stops page logging; disabled page does not install an observer', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  a.storage[batchKey] = { status: 'running', currentIndex: 0, performanceRunId: runId, queue: [{ id: '999999' }] };
  const b = page(a);
  await b.api.ready;
  b.handlers.storage({ [enabledKey]: { newValue: false } }, 'local');
  assert.equal(b.api.active, false);
  const c = page(a, { enabled: false });
  await c.api.ready;
  c.api.response('marks', [], 0, 100100);
  assert.equal(c.observers.length, 0);
  assert.equal(c.api.active, false);
});

test('bridge uses raw response shape for diagnostics without changing its stored marks contract', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  a.storage[batchKey] = { status: 'running', currentIndex: 0, performanceRunId: runId, queue: [{ id: '999999' }] };
  const b = page(a);
  await b.api.ready;
  const bridge = loadModule('marks-api-bridge.js', { window: { __MESH_HELPER_PERFORMANCE__: b.api } });
  bridge.listeners.get('message')({
    source: bridge.window,
    data: { source: 'mesh-helper-marks-hook', type: 'marks-response',
      url: '/api/ej/core/teacher/v1/marks', payload: { unsupported: 'PRIVATE' } },
  });
  assert.equal(bridge.window.__MESH_HELPER_API__.marks.length, 0);
  assert.equal(b.api.state('marks'), 'unrecognized');
  b.api.response('marks', { data: { items: [] } }, 0, 100000);
  assert.equal(b.api.state('marks'), 'empty');
  await b.api.flush();
  assert.equal(JSON.stringify(a.storage[reportKey]).includes('PRIVATE'), false);
});

test('XLSX measurement preserves returned results and records failures without swallowing them', async () => {
  const spans = [];
  let flushes = 0;
  const perf = { now: () => 1, active: true, span: (...args) => spans.push(args), flush: async () => { flushes++; } };
  const core = loadModule('class-auto-loader.js', { expose: ['measuredXlsx'], window: { __MESH_HELPER_PERFORMANCE__: perf } }).exposed;
  const result = { ok: true, synthetic: true };
  assert.equal(await core.measuredXlsx(async () => result), result);
  await assert.rejects(core.measuredXlsx(async () => { throw Error('synthetic'); }), /synthetic/);
  assert.deepEqual(spans.map(row => row[2]), ['completed', 'error']);
  assert.equal(flushes, 2);
});

test('buffer cap is reported and prevents an incomplete trace from being marked completed', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  for (let chunk = 0; chunk < 20; chunk++) {
    await a.api.append(runId, Array.from({ length: 1000 }, (_, i) => event(`row-${chunk}-${i}`)));
  }
  await a.api.append(runId, [event('finish', 1, { phase: 'run_finish', outcome: 'completed' })]);
  assert.equal(a.storage[reportKey].rows.length, 20000);
  assert.equal(a.storage[reportKey].truncated, true);
  assert.equal(a.storage[reportKey].status, 'running');
});

test('events from another working tab are rejected for a background teacher run', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  a.storage[batchKey] = { performanceRunId: runId, mode: 'background', tabId: 7 };
  const accepted = await new Promise(resolve => {
    a.handlers[0]({ source: 'mesh-helper-performance', action: 'append', runId, rows: [event('wrong-tab')] },
      { id: 'synthetic-extension', tab: { id: 8 } }, resolve);
  });
  assert.equal(accepted.ok, false);
  assert.equal(a.storage[reportKey].rows.length, 0);
});

test('disabling after completion preserves the finished report instead of marking it stopped', async () => {
  const a = worker({ [enabledKey]: true });
  const runId = await a.api.begin(1);
  a.storage[batchKey] = { status: 'running', currentIndex: 0, performanceRunId: runId, queue: [{ id: '999999' }] };
  const b = page(a);
  await b.api.ready;
  b.api.event('run_finish', 'batch', 'completed');
  await b.api.flush();
  b.handlers.storage({ [enabledKey]: { newValue: false } }, 'local');
  assert.equal(a.storage[reportKey].status, 'completed');
  assert.equal(a.storage[reportKey].rows.some(row => row.outcome === 'stopped'), false);
  await a.api.append(runId, [event('late-stop', 1, { phase: 'run_finish', outcome: 'stopped' })]);
  assert.equal(a.storage[reportKey].status, 'completed');
});

test('successful cached empty source uses the same grace as an empty event instead of fallback timeout', async()=>{
 const a=waits({schedule:[],urls:{schedule:'synthetic-success'}},{schedule:'empty'});
 const wait=a.exposed.waitForApiKind('schedule',12000);
 assert.deepEqual(a.timers.map(t=>t.delay),[1200]);
 a.time(1200);a.timers[0].callback();await wait;
 assert.equal(a.spans.find(row=>row[0]==='wait_api')[2],'cached');
});
test('summary identifies collector and retains missing stages as null; page load uses navigation interval',async()=>{
 const a=worker({[enabledKey]:true});const id=await a.api.begin(1);
 await a.api.append(id,[event('nav',1,{phase:'navigation',kind:'page',startAt:100000,endAt:100000}),
 event('load',1,{phase:'page_load',kind:'page',startAt:101000,endAt:101000}),event('api'),
 event('export',0,{phase:'xlsx',kind:'xlsx',startAt:112000,endAt:112010})]);
 const s=plain(await a.api.summary());assert.equal(s[1].collector,'teacher-navigation');
 assert.equal(s[1].pageLoadMs,1000);assert.equal(s[1].apiWaitMs.schedule,12000);
 assert.equal(s[1].commentsMs,null);assert.equal(s[0].exportMs,10);
});

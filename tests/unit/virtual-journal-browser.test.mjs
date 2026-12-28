import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { loadModule } from '../helpers/vm.mjs';

const modelCode = readFileSync(new URL('../../src/virtual-journal-model.js', import.meta.url), 'utf8');
const periodCode = readFileSync(new URL('../../src/period-engine.js', import.meta.url), 'utf8');
const engineCode = readFileSync(new URL('../../src/virtual-journal-engine.js', import.meta.url), 'utf8');
function contextMessage(groupId, operationId) {
  return { source: 'mesh-helper-vje', type: 'context', version: 1, enabled: true,
    runId: 'synthetic-run', operationId, groupId };
}
function configureHook(loaded, groupId, operationId) {
  loaded.listeners.get('message')({ source: loaded.window, origin: 'https://school.mos.ru', data: contextMessage(groupId, operationId) });
}
function response(payload) {
  return { status: 200, headers: { get: name => name.toLowerCase() === "x-total-count" ? String(payload.length) : null }, clone: () => ({ json: async () => payload }) };
}

test('fetch captures operation and query scope at initiation, including a late A response after switching to B', async () => {
  const calls = [];
  const posts = [];
  const pending = [];
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: {
    fetch: (...args) => { calls.push(args); return new Promise(resolve => pending.push(resolve)); },
    postMessage: value => posts.push(value),
  } });
  configureHook(loaded, '401', 'operation-a');
  const first = loaded.window.fetch('/api/ej/core/teacher/v1/marks?group_ids=401&page=1&per_page=300',
    { headers: { authorization: 'synthetic-private-value' } });
  configureHook(loaded, '402', 'operation-b');
  const second = loaded.window.fetch('/api/ej/core/teacher/v1/marks?group_ids=402&page=1&per_page=300');
  pending[1](response([{ id: 2 }]));
  await second; await Promise.resolve();
  pending[0](response([{ id: 1 }]));
  await first; await Promise.resolve();
  const packets = posts.filter(value => value.source === 'mesh-helper-vje' && value.type === 'response');
  assert.equal(calls.length, 2);
  assert.deepEqual(packets.map(value => value.operationId), ['operation-b', 'operation-a']);
  assert.deepEqual(packets.map(value => value.scope.groupIds[0]), ['402', '401']);
  assert.equal(JSON.stringify(packets).includes('synthetic-private-value'), false);
  assert.equal('url' in packets[0], false);
});

test('403 and JSON errors are observable while the original fetch result stays intact', async () => {
  const posts = [];
  const denied = { status: 403 };
  let nativeResult = denied;
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: {
    fetch: async () => nativeResult, postMessage: value => posts.push(value),
  } });
  configureHook(loaded, '401', 'operation-denied');
  assert.equal(await loaded.window.fetch('/api/ej/core/teacher/v1/marks?group_ids=401'), denied);
  const packet = posts.find(value => value.type === 'response');
  assert.equal(packet.status, 403);
  assert.equal(packet.parsed, false);
  nativeResult = { status: 200, headers: { get: () => null }, clone: () => ({ json: async () => { throw Error("synthetic JSON"); } }) };
  assert.equal(await loaded.window.fetch('/api/ej/core/teacher/v1/marks?group_ids=401'), nativeResult);
  await Promise.resolve(); await Promise.resolve();
  const invalid = posts.filter(value => value.type === 'response').at(-1);
  assert.equal(invalid.status, 200);
  assert.equal(invalid.parsed, false);
});

test('OFF produces no virtual response and preserves fetch mutation arguments', async () => {
  const posts = [];
  const calls = [];
  const result = response([]);
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: {
    fetch: async (...args) => { calls.push(args); return result; }, postMessage: value => posts.push(value),
  } });
  const init = { method: 'PUT', body: 'synthetic-body' };
  assert.equal(await loaded.window.fetch('/api/ej/core/teacher/v1/marks/1', init), result);
  await Promise.resolve();
  assert.equal(calls[0][1], init);
  assert.equal(posts.some(value => value.source === 'mesh-helper-vje'), false);
});

test('XHR context is captured at send and reused XHR listeners cannot attribute B payload to A', () => {
  const posts = [];
  class Xhr {
    constructor() { this.listeners = {}; this.status = 200; this.responseText = '[]'; this.sends = 0; }
    open() {}
    send() { this.sends++; }
    getResponseHeader(name) { return name.toLowerCase() === 'x-total-count' ? '0' : null; }
    addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
    emit(name) { for (const callback of this.listeners[name] || []) callback.call(this); }
  }
  const loaded = loadModule('marks-api-hook.js', { globals: { performance }, window: { XMLHttpRequest: Xhr, postMessage: value => posts.push(value) } });
  configureHook(loaded, '401', 'operation-a');
  const xhr = new Xhr();
  xhr.open('GET', '/api/ej/core/teacher/v1/marks?group_ids=401'); xhr.send();
  configureHook(loaded, '402', 'operation-b');
  xhr.open('GET', '/api/ej/core/teacher/v1/marks?group_ids=402'); xhr.send(); xhr.emit('load');
  const packets = posts.filter(value => value.type === 'response');
  assert.equal(xhr.sends, 2);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].operationId, 'operation-b');
});

function browser(mode, hidden, method = 'direct') {
  const triggerKey = 'leftControlHeadSelectGroup-selectSingleChoiseOptionText';
  const optionKey = 'leftControlHeadSelectGroup-402-listItemBox';
  const containerKey = 'leftControlHeadSelectGroup-selectSharedContainer';
  const location = { pathname: '/teacher/study-process/journal/grade/401', origin: 'https://school.mos.ru' };
  let open = false, available = method === 'direct', clicks = 0, scrollTop = 0;
  const timers = new Set();
  const attr = key => Object.fromEntries((mode === 'old' ? ['data-test-component'] :
    mode === 'new' ? ['data-test-id'] : ['data-test-id', 'data-test-component']).map(name => [name, key]));
  const matches = (key, selector) => Object.keys(attr(key)).some(name => selector.includes(`[${name}="${key}"]`));
  const option = { isConnected: true, getAttribute: name => attr(optionKey)[name] ?? null,
    getClientRects: () => [{}], click() { clicks++; location.pathname = '/teacher/study-process/journal/grade/402'; } };
  class Input {
    set value(value) { this.current = value; }
    get value() { return this.current; }
    dispatchEvent() { available = true; }
  }
  const input = new Input();
  const container = {
    clientHeight: 100, scrollHeight: 300,
    get scrollTop() { return scrollTop; },
    set scrollTop(value) { scrollTop = value; available = true; },
    querySelectorAll: selector => selector.startsWith('input') && method === 'search' ? [input] : [],
  };
  const context = vm.createContext({
    crypto: webcrypto, Date, URL, performance: { timeOrigin: 1, now: () => 10 }, structuredClone,
    location,
    document: {
      hidden, documentElement: {},
      querySelector: selector => matches(triggerKey, selector) ? { click() { open = true; } } : null,
      querySelectorAll: selector => matches(optionKey, selector) ? (open && available ? [option] : []) :
        matches(containerKey, selector) ? [container] : [],
    },
    chrome: { storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } } },
    MutationObserver: class { observe() {} disconnect() {} },
    HTMLInputElement: Input, Event: class {},
    getComputedStyle: () => ({ overflowY: 'auto' }),
    setTimeout(callback) { const key = {}; timers.add(key); queueMicrotask(() => { if (timers.has(key)) callback(); }); return key; },
    clearTimeout: key => timers.delete(key),
    console,
  });
  context.window = context; context.addEventListener = () => {}; context.removeEventListener = () => {};
  context.postMessage = () => {};
  vm.runInContext(periodCode, context); vm.runInContext(modelCode, context); vm.runInContext(engineCode, context);
  return { context, engine: context.__MESH_HELPER_VIRTUAL_ENGINE__, clicks: () => clicks, scrollTop: () => scrollTop };
}

for (const mode of ['old', 'new', 'both']) {
  for (const hidden of [false, true]) {
    test(`native-switch selector adapter ${mode}, hidden=${hidden}, keeps one document`, async () => {
      const fixture = browser(mode, hidden);
      const switcher = new fixture.engine.JournalSwitcher();
      assert.equal(await switcher.select('402', false), '402');
      assert.equal(fixture.clicks(), 1);
      assert.equal(fixture.context.performance.timeOrigin, 1);
    });
  }
}
for (const method of ['search', 'scroll']) {
  test(`switcher can discover exact group option via ${method} without fixed sleeps`, async () => {
    const fixture = browser('new', true, method);
    assert.equal(await new fixture.engine.JournalSwitcher().select('402', false, undefined, '5-Тест'), '402');
    assert.equal(fixture.clicks(), 1);
    if (method === 'scroll') assert.equal(fixture.scrollTop(), 100);
  });
}

test('a replaced document fails the switch and a stale run ID never returns the old diagnostic', async () => {
  const fixture = browser('new', false);
  const switcher = new fixture.engine.JournalSwitcher();
  fixture.context.performance.timeOrigin = 2;
  await assert.rejects(switcher.select('402', false), { code: 'VJE_DOCUMENT_RELOADED' });
  assert.equal((await fixture.engine.diagnostic('obsolete-run')).status, 'unavailable');
  assert.equal((await fixture.engine.diagnostic()).status, 'unavailable');
});

test('restarted service worker closes only the matching completed virtual tab from persisted state', async () => {
  const saved = { meshHelperClassBatch: {
    status: 'done', virtualRun: { runId: 'synthetic-run' }, tabId: 17,
  } };
  const removed = [];
  function restart() {
    const handlers = [];
    const context = vm.createContext({
      importScripts() {},
      __MESH_HELPER_PERFORMANCE__: {},
      chrome: {
        runtime: { onMessage: { addListener: fn => handlers.push(fn) } },
        storage: { local: { get: async key => ({ [key]: saved[key] }) } },
        tabs: { remove: async id => { removed.push(id); } },
      },
    });
    vm.runInContext(readFileSync(new URL('../../src/background.js', import.meta.url), 'utf8'), context);
    return handlers[0];
  }
  restart();
  const handler = restart();
  await new Promise(resolve => handler({ source: 'mesh-helper-background', type: 'virtual-complete', runId: 'wrong' },
    { tab: { id: 17 } }, resolve));
  assert.equal(removed.length, 0);
  await new Promise(resolve => handler({ source: 'mesh-helper-background', type: 'virtual-complete', runId: 'synthetic-run' },
    { tab: { id: 17 } }, resolve));
  assert.deepEqual(removed, [17]);
});

test('legacy view resets only under ON and ignores late or unscoped packets after an SPA switch', () => {
  let current = null;
  const loaded = loadModule('marks-api-bridge.js', { window: {
    __MESH_HELPER_VIRTUAL_ENGINE__: { context: () => current },
  } });
  const send = (payload, virtual) => loaded.listeners.get('message')({
    source: loaded.window,
    data: { source: 'mesh-helper-marks-hook', type: 'marks-response',
      url: '/api/ej/core/teacher/v1/marks', payload, ...(virtual ? { virtual } : {}) },
  });
  const a = { runId: 'run', operationId: 'a', groupId: '401' };
  const b = { runId: 'run', operationId: 'b', groupId: '402' };
  send([{ id: 1 }]); send([{ id: 2 }]); // old accumulation OFF is preserved
  assert.equal(loaded.window.__MESH_HELPER_API__.marks.length, 2);
  current = a;
  send([{ id: 3 }], { ...a, groupIds: ['401'] });
  assert.equal(loaded.window.__MESH_HELPER_API__.marks.length, 1);
  current = b;
  send([{ id: 4 }], { ...a, groupIds: ['401'] });
  assert.equal(loaded.window.__MESH_HELPER_API__.marks.length, 0);
  send([{ id: 5 }], { ...b, groupIds: [] });
  assert.equal(loaded.window.__MESH_HELPER_API__.marks.length, 0);
  send([{ id: 6 }], { ...b, groupIds: ['402'] });
  assert.equal(loaded.window.__MESH_HELPER_API__.marks[0].id, 6);
});


test('bootstrap attaches only its owned working tab and rechecks storage after pending registration', async () => {
  for (const owned of [true, false]) {
    const report = { runId: 'run', documentLoads: 0, firstDocumentOrigin: null };
    const batch = { status: 'running', currentIndex: 0, mode: 'background',
      virtualRun: { runId: 'run' }, queue: [{ id: '401' }] };
    let attaches = 0, reads = 0, saved = 0;
    const handlers = new Map(), storageHandlers = new Set();
    const context = vm.createContext({
      document: {documentElement:{}, addEventListener(){}},
      MutationObserver: class {observe(){} disconnect(){}},
      crypto: webcrypto, Date, URL, structuredClone, performance: { timeOrigin: 1, now: () => 10 },
      setTimeout, clearTimeout, console,
      location: { pathname: '/teacher/study-process/journal/grade/401', origin: 'https://school.mos.ru' },
      chrome: {
        runtime: { sendMessage(message, callback) {
          if (message.type === 'virtual-attach') { attaches++; callback(attaches === 1 ? { pending: true } : { ok: owned }); }
        } },
        storage: {
          local: {
            get: async keys => {
              reads++;
              if (Array.isArray(keys)) return { meshHelperClassBatch: batch, meshHelperVirtualJournalEnabled: true };
              if (keys === 'meshHelperClassBatch') return { [keys]: { ...batch, tabId: 17 } };
              return { [keys]: report };
            },
            set: async () => { saved++; },
          },
          onChanged: { addListener: fn => storageHandlers.add(fn), removeListener: fn => storageHandlers.delete(fn) },
        },
      },
    });
    context.window = context;
    context.addEventListener = (name, fn) => { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(fn); };
    context.removeEventListener = (name, fn) => handlers.get(name)?.delete(fn);
    context.postMessage = function(message) {
      if (message.type !== 'context') return;
      const event = { source: this, origin: 'https://school.mos.ru', data: { ...message, type: 'context-ready' } };
      queueMicrotask(() => { for (const fn of handlers.get('message') || []) fn(event); });
    };
    vm.runInContext(periodCode, context); vm.runInContext(modelCode, context); vm.runInContext(engineCode, context);
    // The owner write happened before listener registration; no onChanged event arrives.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attaches, 2);
    assert.ok(reads >= 2);
    assert.equal(saved, owned ? 1 : 0);
    assert.equal(context.__MESH_HELPER_VIRTUAL_ENGINE__.context()?.groupId ?? null, owned ? '401' : null);
  }
});

test('stop report is persisted before the working tab closes and cannot replace a newer run', async () => {
  const fixture = browser('new', false);
  let report = { runId: 'run', status: 'running', startedAt: 1, errors: [] };
  let writes = 0;
  fixture.context.chrome.storage.local.get = async () => ({ meshHelperVirtualJournalDiagnostic: report });
  fixture.context.chrome.storage.local.set = async next => { report = next.meshHelperVirtualJournalDiagnostic; writes++; };
  await fixture.engine.recordStop({ virtualRun: { runId: 'old-run' } });
  assert.equal(writes, 0);
  await fixture.engine.recordStop({ virtualRun: { runId: 'run' } });
  assert.equal(writes, 1);
  assert.equal(report.status, 'stopped');
  assert.deepEqual(Array.from(report.errors), ['VJE_STOPPED']);
  report.status = 'running';
  fixture.context.chrome.storage.local.set = async () => { throw Error('synthetic quota'); };
  fixture.context.console = { warn() {} };
  await assert.doesNotReject(fixture.engine.recordStop({ virtualRun: { runId: 'run' } }));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { loadModule } from '../helpers/vm.mjs';
const read = file => readFileSync(new URL('../../src/' + file, import.meta.url), 'utf8');

test('legacy A waits for the pending second attendance page instead of the first GRACE timer', async () => {
  const timers = [], state = { observed: true, complete: false, pending: 1, status: 'partial' };
  const a = loadModule('class-auto-loader.js', { expose: ['waitForApiKind'],
    location: { pathname: '/teacher/study-process/journal/grade/401' },
    window: { __MESH_HELPER_API__: { attendances: Array(300).fill({}) }, __MESH_HELPER_ATTENDANCE_PROGRESS__: { state: () => state } },
    globals: { setTimeout: (fn, delay) => { const t = { fn, delay }; timers.push(t); return t; }, clearTimeout: t => { if (t) t.cancelled = true; } },
  });
  let done = false; const result = a.exposed.waitForApiKind('attendances').then(r => { done = true; return r; });
  for (const t of timers.filter(t => t.delay === 1200 && !t.cancelled)) t.fn();
  await Promise.resolve(); assert.equal(done, false, '300/319 with page 2 in flight cannot finish');
  Object.assign(state, { complete: true, pending: 0, status: 'nonempty' });
  a.listeners.get('mesh-helper-attendance-progress')?.();
  for (const t of timers.filter(t => t.delay === 1200 && !t.cancelled)) t.fn();
  assert.equal((await result).ok, true);
});

test('legacy A explicitly fails an incomplete attendance timeout, while a confirmed empty source succeeds', async () => {
  for (const complete of [false, true]) {
    const timers = [];
    const a = loadModule('class-auto-loader.js', { expose: ['waitForApiKind'], location: { pathname: '/journal/grade/401' },
      window: { __MESH_HELPER_API__: { attendances: [] }, __MESH_HELPER_ATTENDANCE_PROGRESS__: { state: () => ({ observed: true, complete, status: complete ? 'empty' : 'partial', pending: complete ? 0 : 1 }) } },
      globals: { setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; } },
    });
    const wait = a.exposed.waitForApiKind('attendances');
    if (complete) a.listeners.get('mesh-helper-attendance-progress')?.();
    for (const timer of timers.filter(t => complete ? t.delay === 1200 : t.delay >= 4000)) timer.fn();
    const result = await wait;
    assert.equal(result?.ok, complete);
    if (!complete) assert.equal(result.code, 'ATTENDANCE_PAGINATION_INCOMPLETE');
  }
});

for (const transport of ['fetch', 'xhr']) test(`passive legacy attendance coverage uses ${transport} without VJE or additional requests`, async () => {
  const events = new Map(), posts = [], calls = [];
  class XHR {
    constructor() { this.events = {}; this.status = 200; this.responseText = JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ id: i + 1, student_profile_id: 4010 }))); }
    open() {} addEventListener(type, cb) { this.events[type] = cb; }
    getResponseHeader(key) { return ({ page: '1', pages: '2', pagesize: '300', 'per-page': '300', 'total-entries': '319' })[key] ?? null; }
    send() { calls.push('xhr'); this.events.load.call(this); }
  }
  const ctx = vm.createContext({ performance, structuredClone, URL, URLSearchParams, console, XMLHttpRequest: XHR,
    location: { origin: 'https://school.mos.ru', pathname: '/teacher/study-process/journal/grade/401', search: '' },
    document: { querySelectorAll: () => [], head: { appendChild() {} }, createElement: () => ({ dataset: {} }) },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    chrome: { runtime: { getURL: p => p } }, setTimeout() {}, clearTimeout() {},
    fetch: async () => { calls.push('fetch'); return { status: 200, headers: { get: key => ({ page: '1', pages: '1', pagesize: '300', 'total-entries': '1' })[key] ?? null }, clone: () => ({ json: async () => [{ id: 1, student_profile_id: 4010 }] }) }; },
  });
  ctx.window = ctx;
  ctx.addEventListener = (name, fn) => { if (!events.has(name)) events.set(name, []); events.get(name).push(fn); };
  ctx.dispatchEvent = e => { for (const fn of events.get(e.type) || []) fn(e); };
  ctx.postMessage = function(data) { posts.push(data); for (const fn of events.get('message') || []) fn({ source: this, origin: ctx.location.origin, data }); };
  vm.runInContext(read('virtual-journal-model.js'), ctx); vm.runInContext(read('marks-api-bridge.js'), ctx); vm.runInContext(read('marks-api-hook.js'), ctx);
  if (transport === 'fetch') { await ctx.fetch('/api/ej/core/teacher/v1/attendances?group_ids=401&page=1&per_page=1000'); await Promise.resolve(); }
  else { const xhr = new ctx.XMLHttpRequest(); xhr.open('GET', '/api/ej/core/teacher/v1/attendances?group_ids=401&page=1&per_page=1000'); xhr.send(); }
  assert.equal(calls.length, 1);
  assert.ok(posts.some(p => p.source === 'mesh-helper-attendance' && p.type === 'request-start'));
  const state = ctx.__MESH_HELPER_ATTENDANCE_PROGRESS__.state('401');
  assert.equal(state.observed, true);
  assert.equal(state.complete, transport === 'fetch');
  if (transport === 'xhr') {
    const second = new ctx.XMLHttpRequest();
    second.responseText = JSON.stringify(Array.from({ length: 19 }, (_, i) => ({ id: i + 301, student_profile_id: 4010 })));
    second.getResponseHeader = key => ({ page: '2', pages: '2', pagesize: '300', 'per-page': '300', 'total-entries': '319' })[key] ?? null;
    second.open('GET', '/api/ej/core/teacher/v1/attendances?group_ids=401&page=2&per_page=1000'); second.send();
    assert.equal(ctx.__MESH_HELPER_ATTENDANCE_PROGRESS__.state('401').complete, true);
    assert.equal(ctx.__MESH_HELPER_ATTENDANCE_PROGRESS__.capture('401').length,319);
    assert.equal(ctx.__MESH_HELPER_ATTENDANCE_PROGRESS__.capture('402'),null);
    assert.equal(calls.length, 2, 'only the two fixture-issued requests were sent');
  }
  assert.equal(ctx.__MESH_HELPER_ATTENDANCE_PROGRESS__.state('402').observed, false);
});

// The legacy API store may have changed or accumulated other groups; a proven
// page set must be the exact source of the guarded snapshot.
test('attendance capture prefers the scoped complete page set over a stale legacy array',()=>{
 const a=loadModule('class-auto-loader.js',{expose:['captureAttendances'],location:{pathname:'/journal/grade/401'},
  window:{__MESH_HELPER_API__:{attendances:[{id:999,student_profile_id:9990}]},__MESH_HELPER_ATTENDANCE_PROGRESS__:{capture:id=>id==='401'?[{id:1,student_profile_id:4010}]:null}}});
 assert.equal(a.exposed.captureAttendances()[0].student_profile_id,4010);
});

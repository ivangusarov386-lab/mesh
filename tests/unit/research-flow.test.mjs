import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { build } from '../../experiments/virtual-journal-research/build.mjs';
import { fakeRow } from '../helpers/vm.mjs';
const output = await build('/tmp/mesh-research-flow');
const read = file => readFileSync(output + '/' + file, 'utf8');

// Synthetic VM integration of the generated research build. Timers are virtualized;
// these durations are not a browser benchmark and no real MESH session is used.
for (const scenario of ['match', 'problems', 'access-denied', 'switch-unavailable', 'route-unconfirmed', 'real-contract']) test(`single local research cycle: ${scenario}`, { timeout: 5000 }, async () => {
  const values = {}, handlers = [], subscribers = [];
  const queue = (scenario==='real-contract'?['401','402','403']:['401','402']).map(id => ({ id, text: scenario==='real-contract'?'Физическая культура — Тестовый класс':'Физическая культура', classLabel: 'Тестовый класс' }));
  const navigation = { created: 0, full: [], switches: 0 }, apiCalls = [];
  let currentDoc, documentNumber = 0, worker, finish, nextTab = 17; const localDocuments = new Map();
  const completed = new Promise(resolve => { finish = resolve; });
  const storage = {
    get(keys, cb) {
      const result = Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])]));
      if (cb) queueMicrotask(() => cb(result)); else return Promise.resolve(result);
    },
    set(next, cb) {
      const changes = {};
      for (const [key, val] of Object.entries(next)) { changes[key] = { oldValue: values[key], newValue: structuredClone(val) }; values[key] = structuredClone(val); }
      queueMicrotask(() => {
        for (const { doc, fn } of subscribers) if (doc.live) fn(changes, 'local');
        cb?.();
        if (changes.meshResearchReport && ['completed', 'error', 'stopped'].includes(changes.meshResearchReport.newValue.status)) finish(changes.meshResearchReport.newValue);
      });
      return Promise.resolve();
    },
    remove(keys, cb) {
      const changes = {}; for (const key of Array.isArray(keys) ? keys : [keys]) { changes[key] = { oldValue: values[key], newValue: undefined }; delete values[key]; }
      queueMicrotask(() => { for (const { doc, fn } of subscribers) if (doc.live) fn(changes, 'local'); cb?.(); });
      return Promise.resolve();
    },
  };
  const rpc = (message, sender = {}) => new Promise(resolve => {
    for (const handler of handlers) if (handler(message, sender, resolve) === true) return;
    resolve({ ok: false });
  });
  const timers = new Set();
  function scaledTimer(doc, fn, delay) {
    const timer = setTimeout(() => { timers.delete(timer); if (doc.live) fn(); }, delay >= 900 ? 5 : delay);
    timers.add(timer); return timer;
  }
  worker = vm.createContext({ crypto: webcrypto, Date, URL, structuredClone, importScripts() {}, chrome: {
    runtime: { getURL: name => 'chrome-extension://research/' + name, onMessage: { addListener: fn => handlers.push(fn) } }, storage: { local: storage, sync: { get: async () => ({}) } },
    tabs: { query: async () => [{ id: 1 }], sendMessage: async () => ({ queue }),
      create: async () => { navigation.created++; return { id: nextTab++ }; },
      update: async (id, info) => { queueMicrotask(() => info.url.startsWith('chrome-extension://') ? loadCalculator(id) : loadDocument(info.url)); },
      remove: async id => { if (id === 17 && currentDoc) currentDoc.live = false; if (localDocuments.has(id)) localDocuments.get(id).live = false; }, onRemoved: { addListener() {} } },
  } });
  vm.runInContext(read('research/comparison-model.js'), worker); vm.runInContext(read('research/worker.js'), worker);
  function loadCalculator(id) {
    const doc = { live: true }; localDocuments.set(id, doc);
    const ctx = vm.createContext({ Date, URL, Blob, TextEncoder, structuredClone, console: { log() {}, warn() {}, error() {} },
      setTimeout: (fn, delay) => scaledTimer(doc, fn, delay), clearTimeout,
      location: { pathname: '/research/calculate.html', search: '', origin: 'chrome-extension://research' },
      document: { getElementById: () => ({ textContent: '' }) },
      chrome: { storage: { local: storage }, runtime: { sendMessage: message => rpc(message, { tab: { id }, url: 'chrome-extension://research/research/calculate.html' }) } },
    });
    ctx.window = ctx;
    for (const file of ['src/class-workbook.js', 'research/comments.js', 'research/calc-core.js', 'research/calculate.js']) vm.runInContext(read(file), ctx);
  }
  function nativeData(group) {
    const pupil = Number(group) * 10;
    if (scenario==='real-contract') {
      const index=Number(group)-401, roster=[34,28,23][index], marks=[99,23,37][index], lessons=[33,16,16][index];
      return {
        marks:Array.from({length:marks},(_,i)=>({id:pupil*100+i,group_id:Number(group),student_profile_id:pupil+i%roster,schedule_lesson_id:200001+i%lessons,name:'4',weight:1})),
        student_profiles:Array.from({length:roster},(_,i)=>({id:pupil+i,short_name:'PRIVATE_PUPIL_SENTINEL'})),
        attendances:Array.from({length:[319,147,86][index]},(_,i)=>({id:pupil*1000+i,student_profile_id:pupil+i%roster,date:'01.09.2020'})),
        schedule_items:Array.from({length:lessons},(_,i)=>({id:200001+i,date:[2020,9,1],group_id:Number(group)})),
        emias_medical_recommendations:Array.from({length:[224,276,195][index]},(_,i)=>({id:pupil*1000+i,student_profile_id:pupil+i%roster,type:'SICK',date:'2020-09-01'})),
        lesson_comments:Array.from({length:[67,21,0][index]},(_,i)=>({student_id:pupil+i%roster,schedule_lesson_id:200001+i%lessons,comment:'PRIVATE_COMMENT_SENTINEL'})),
      };
    }
    return {
      marks: [{ id: pupil, group_id: Number(group), student_profile_id: pupil, schedule_lesson_id: 200001, name: '4', weight: 1 },
        { id: pupil + 1, group_id: Number(group), student_profile_id: pupil, schedule_lesson_id: 200001, name: '5', weight: 3 }],
      student_profiles: [{ id: pupil, short_name: 'PRIVATE_PUPIL_SENTINEL' }, { id: pupil + 1, short_name: 'PRIVATE_SECOND_SENTINEL' }],
      attendances: [{ id: pupil, student_profile_id: pupil, date: '01.09.2020' }],
      schedule_items: [{ id: 200001, date: [2020, 9, 1], group_id: Number(group) }],
      emias_medical_recommendations: [{ id: pupil, student_profile_id: pupil + 1, type: 'SICK', date: '2020-09-01' }],
      lesson_comments: [{ id: pupil, student_id: pupil, schedule_lesson_id: 200001, comment: 'PRIVATE_COMMENT_SENTINEL' }],
    };
  }
  function loadDocument(url) {
    if (currentDoc) currentDoc.live = false;
    const target = new URL(url, 'https://school.mos.ru');
    const doc = { live: true, phase: values.meshResearchPrivate.phase }; currentDoc = doc;
    navigation.full.push(doc.phase);
    const events = new Map(), runtimeListeners = [], nativeStarted = new Set(), cache = {};
    let pathname = target.pathname, opened = false;
    const getGroup = () => pathname.match(/\/(\d+)$/)[1];
    const localData = group => cache[group] ||= nativeData(group);
    const store = { getState: () => ({ JR_GradeJournal: { journal: { lessonComments: {
      apiData: localData(getGroup()).lesson_comments, apiError: null, apiStatus: 'loaded',
    } } } }) };
    const rows = () => localData(getGroup()).student_profiles.map(profile => {
      const row = fakeRow(profile.id, [{ values: profile.id % 10 === 0 ? ['4'] : [], stacked: profile.id % 10 === 0 }, { average: true }, { final: true }]);
      row.children[1].innerText = profile.id % 10 === 0 ? '4,75' : '';
      row.children[2].innerText = profile.id % 10 === 0 ? '5' : '';
      const cell = row.children[0].mark;
      cell.getAttribute = name => ['data-test-id', 'data-test-component'].includes(name) ? `markCell-${profile.id}_200001_1` : '';
      cell['__reactFiber$synthetic'] = { memoizedProps: { value: { store } } };
      return row;
    });
    const location = { origin: 'https://school.mos.ru', search: target.search,
      get pathname() { return pathname; }, set pathname(value) { pathname = value; },
      set href(value) { queueMicrotask(() => loadDocument(new URL(value, location.origin).href)); } };
    const ctx = vm.createContext({ crypto: webcrypto, Date, URL, URLSearchParams, structuredClone, AbortController, Blob, TextEncoder,
      performance: { timeOrigin: performance.timeOrigin + ++documentNumber, now: () => performance.now() }, location,
      setTimeout: (fn, delay) => scaledTimer(doc, fn, delay), clearTimeout: key => { clearTimeout(key); timers.delete(key); },
      setInterval: () => 0, clearInterval() {}, console: { log() {}, warn() {}, error() {} },
      MutationObserver: class { observe() {} disconnect() {} }, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
      chrome: { runtime: { getURL: name => 'chrome-extension://research/' + name,
        onMessage: { addListener: fn => runtimeListeners.push(fn) },
        sendMessage: (message, callback) => rpc(message, { tab: { id: 17 }, url: location.origin + location.pathname }).then(callback) },
        storage: { local: storage, sync: { get: (_keys, callback) => callback({}) }, onChanged: { addListener: fn => subscribers.push({ doc, fn }) } } },
      document: { readyState: 'complete', hidden: false, documentElement: {}, head: { appendChild() {} }, createElement: () => ({ dataset: {} }),
        addEventListener() {}, querySelector: selector => selector.includes('selectSingleChoiseOptionText') ? { click() { opened = true; } } : null,
        querySelectorAll: selector => {
          if (selector === 'tr') return rows();
          if (selector.includes('markCell-')) return rows().map(row => row.children[0].mark);
          if (selector.includes('-listItemBox') && opened) {
            const group = /leftControlHeadSelectGroup-(\d+)-listItemBox/.exec(selector)?.[1];
            if (scenario === 'switch-unavailable' && doc.phase === 'B' && group === '402') return [];
            return group ? [{ isConnected: true, getAttribute: () => null, getClientRects: () => [{}], click() {
              opened = false; if (scenario!=='route-unconfirmed' && !(scenario==='real-contract'&&group!=='401')) pathname = '/teacher/study-process/journal/grade/' + group; navigation.switches++; nativeLoad(group);
            } }] : [];
          }
          return [];
        } },
    });
    ctx.window = ctx;
    ctx.addEventListener = (name, fn) => { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); };
    ctx.removeEventListener = (name, fn) => events.get(name)?.delete(fn);
    ctx.dispatchEvent = event => { for (const fn of [...events.get(event.type) || []]) fn(event); };
    ctx.postMessage = function(data) {
      const sender = this;
      queueMicrotask(() => {
        if (!doc.live) return;
        for (const fn of [...events.get('message') || []]) fn({ source: sender, origin: location.origin, data: structuredClone(data) });
        if (data.type === 'context-ready' && !nativeStarted.size) nativeLoad(getGroup());
      });
    };
    ctx.fetch = async text => {
      apiCalls.push(doc.phase);
      const url = new URL(text, location.origin), kind = url.pathname.split('/').at(-1);
      const group = url.searchParams.get('group_ids') || doc.requestGroup || getGroup();
      let payload = localData(group)[kind];
      const metadata=url.pathname.includes('/groups/');
      if (metadata) payload={id:Number(group),student_ids:localData(group).student_profiles.map(row=>row.id),student_count:localData(group).student_profiles.length,is_physical_culture_group:true,subject_name:'Физическая культура'};
      if (scenario==='real-contract'&&kind==='attendances') payload=payload.slice(url.searchParams.get('page')==='2'?300:0,url.searchParams.get('page')==='2'?319:300);
      if (scenario === 'problems' && doc.phase === 'B' && group === '401' && kind === 'marks') payload = payload.slice(0, 1);
      const denied = scenario === 'access-denied' && doc.phase === 'B' && kind === 'emias_medical_recommendations';
      const missingHeaders = scenario === 'problems' && doc.phase === 'B' && group === '401' && kind === 'emias_medical_recommendations';
      const badHeaders = scenario === 'problems' && doc.phase === 'B' && group === '402' && kind === 'schedule_items';
      let headers = missingHeaders ? {} : { page: '1', pages: badHeaders ? 'invalid' : '1', pagesize: '300', 'per-page': '300', 'total-entries': String(payload.length) };
      if (scenario==='real-contract') {
        if (metadata) headers={};
        if (kind==='student_profiles') headers={pages:'1',pagesize:'150'};
        if (kind==='schedule_items') headers={'x-pagination-total-entries':String(payload.length)};
        if (kind==='attendances') headers={page:url.searchParams.get('page'),pages:group==='401'?'2':'1',pagesize:'300','per-page':'300','total-entries':String(localData(group).attendances.length)};
      }
      return { status: denied ? 403 : 200, headers: { get: name => headers[name.toLowerCase()] ?? null }, clone: () => ({ json: async () => payload }) };
    };
    function nativeLoad(group) {
      if (nativeStarted.has(group)) return; nativeStarted.add(group); doc.requestGroup=group;
      if (scenario==='real-contract') void ctx.fetch(`/api/ej/plan/teacher/v1/groups/${group}`);
      for (const kind of Object.keys(localData(group))) {
        const base = kind === 'schedule_items' ? 'plan' : 'core';
        const dates = kind === 'marks' ? '&lesson_date_from=01.09.2020&lesson_date_to=30.09.2020' : '';
        const medical = kind === 'emias_medical_recommendations' ? `&student_profile_ids=${scenario==='real-contract'?localData(group).student_profiles.map(row=>row.id).join(','):Number(group)*10+','+(Number(group)*10+1)}&start_date=2020-09-01&end_date=2020-09-30` : '';
        const groupQuery = ['lesson_comments', 'emias_medical_recommendations'].includes(kind) ? '' : `&group_ids=${group}`;
        const lessons = kind === 'lesson_comments' ? '&schedule_lesson_ids='+(scenario==='real-contract'?localData(group).schedule_items.map(row=>row.id).join(','):'200001') : '';
        const unknown = scenario === 'problems' && doc.phase === 'B' && group === '401' && kind === 'emias_medical_recommendations' ? '&future_filter=PRIVATE_UNKNOWN_SENTINEL' : '';
        void ctx.fetch(`/api/ej/${base}/teacher/v1/${kind}?page=1&per_page=300${groupQuery}${dates}${medical}${lessons}${unknown}`);
        if (scenario==='real-contract'&&group==='401'&&kind==='attendances') void ctx.fetch(`/api/ej/${base}/teacher/v1/${kind}?page=2&per_page=300${groupQuery}`);
      }
    }
    for (const file of ['src/virtual-journal-model.js', 'research/comparison-model.js', 'research/switcher.js', 'research/agent.js', 'research/bridge.js', 'research/hook.js', 'src/class-workbook.js', 'research/dom.js', 'research/core.js']) vm.runInContext(read(file), ctx);
  }
  try {
    const started = await rpc({ source: 'mesh-research', type: 'start', limit: queue.length });
    assert.equal(started.ok, true);
    const report = await completed;
    assert.equal(JSON.stringify(report).includes('PRIVATE_'), false);
    assert.equal(JSON.stringify(report).includes('"4010"'), false);
    assert.equal(report.verifiedWorkingExport, false);
    assert.ok(Object.keys(values).every(key => key.startsWith('meshResearch')));
    if (scenario === 'access-denied') {
      assert.equal(report.status, 'error');
      assert.ok(report.reasons.includes('RESEARCH_ACCESS_DENIED'));
      assert.equal(report.modes.B.snapshots, 0);
      return;
    }
    assert.equal(report.status, 'completed');
    if (scenario === 'switch-unavailable') {
      assert.equal(report.modes.B.snapshots, 2);
      assert.equal(report.modes.B.documents, 1);
      assert.ok(report.journals[1].issues.includes('RESEARCH_SWITCH_UNAVAILABLE'));
      assert.equal(report.journals[1].categories.marks.status, 'unavailable');
      return;
    }
    if (scenario==='route-unconfirmed'||scenario==='real-contract') {
      assert.equal(report.modes.A.documents,queue.length); assert.equal(report.modes.B.documents,1);
      assert.equal(report.periodConsistency,'matched');
      for (const row of report.journals.slice(1)) {
        assert.equal(row.B.status,'research-api-only'); assert.equal(row.switch.B.code,'VJE_SWITCH_UNAVAILABLE');
        assert.equal(row.switch.B.phase,'route'); assert.equal(row.switch.B.clicked,true);
        assert.equal(row.switch.B.routeChanged,false); assert.equal(row.switch.B.apiGroupMatched,true);
        assert.equal(row.categories.dom.status,'unavailable');
        assert.equal(row.categories.marks.status,'observed-match');
      }
      if (scenario==='real-contract') {
        assert.equal(report.journals[0].categories.attendances.a,319); assert.equal(report.journals[0].categories.attendances.b,319);
        for (const row of report.journals) {
          assert.equal(row.sources.schedule.B.completeness,'complete-by-total');
          assert.equal(row.sources.studentProfiles.B.completeness,'unconfirmed');
          assert.equal(row.sources.medicalRecommendations.B.mapping,'matched');
          assert.equal(row.roster.B.sets,'matched'); assert.equal(row.roster.B.coverage,'unconfirmed-for-period');
          assert.equal(row.commentsApplicability.A.status,'applicable'); assert.equal(row.commentsApplicability.B.status,'applicable');
          assert.ok(row.issues.includes('RESEARCH_COMMENT_APPLICABILITY_MISMATCH'));
          assert.ok(Number.isFinite(row.responseTiming.B.lastRequiredResponseMs));
        }
        assert.equal(apiCalls.length,44); // 7 native sources * 3 journals * 2 modes + page 2 in each mode
      }
      return;
    }
    assert.equal(report.modes.A.documents, 2);
    assert.equal(report.modes.B.documents, 1);
    assert.equal(navigation.switches, 1);
    assert.equal(apiCalls.length, 24); // six fixture-issued native requests * two journals * two modes
    assert.equal(report.periodConsistency, 'matched');
    if (scenario === 'match') {
      for (const row of report.journals) for (const category of ['students', 'marks', 'attendances', 'schedule', 'medicalRecommendations', 'lessonComments', 'commentExport', 'calculations', 'finalTables', 'dom', 'stacked', 'domFinals']) {
        assert.equal(row.categories[category].status, 'observed-match', category);
      }
    } else {
      assert.equal(report.journals[0].categories.marks.status, 'different');
      assert.equal(report.journals[0].categories.medicalRecommendations.status, 'unavailable');
      assert.equal(report.journals[1].categories.schedule.status, 'unavailable');
      assert.ok(report.journals[0].sources.medicalRecommendations.observationsB.some(d => d.unknownParameters.includes('future_filter')));
      assert.ok(report.journals[1].sources.schedule.observationsB.some(d => d.error === 'VJE_PAGINATION_HEADER_INVALID'));
      assert.equal(report.modes.B.snapshots, 2); // neither unconfirmed source aborted the research cycle
      if (process.env.MESH_RESEARCH_REPORT_DIR) {
        const directory = path.resolve(process.env.MESH_RESEARCH_REPORT_DIR);
        assert.ok(directory.startsWith('/workspace/mesh-artifacts/'));
        await writeFile(path.join(directory, 'research-synthetic-comparison.json'), JSON.stringify({
          synthetic: true, environment: 'Node VM fixtures', timers: 'virtualized; not a browser benchmark', ...report,
        }, null, 2));
      }
    }
  } finally { for (const doc of localDocuments.values()) doc.live = false; if (currentDoc) currentDoc.live = false; for (const timer of timers) clearTimeout(timer); }
});

importScripts('comparison-model.js');
const model = globalThis.__MESH_RESEARCH_MODEL__;
const RUN = 'meshResearchPrivate', BATCH = 'meshResearchBatch', REPORT = 'meshResearchReport';
const SETTINGS = ['finalGradeRanges', 'classProblemAvg', 'classAbsencePercent', 'minGrades'];
let chain = Promise.resolve();
const serial = fn => { const task = chain.then(fn); chain = task.catch(() => {}); return task; };
const get = async () => (await chrome.storage.local.get(RUN))[RUN];
const url = id => 'https://school.mos.ru/teacher/study-process/journal/grade/' + id + '?logon_source=teacher_mentor_journals';
const publish = async run => chrome.storage.local.set({ [RUN]: run, [REPORT]: model.report(run) });
async function stop(run, reason) {
  if (!run || run.status !== 'running') return;
  run.status = reason === 'RESEARCH_STOPPED' ? 'stopped' : 'error'; run.reasons.push(reason); run.totalMs = Date.now() - run.startedAt;
  await chrome.storage.local.remove(BATCH); await publish(run);
  if (run.tabId != null) await chrome.tabs.remove(run.tabId).catch(() => {});
  if (run.calcTabId != null) await chrome.tabs.remove(run.calcTabId).catch(() => {});
}
async function start(limit) {
  const previous = await get();
  if (previous?.status === 'running') return { ok: false, code: 'RESEARCH_ALREADY_RUNNING', runId: previous.runId };
  const run = { runId: crypto.randomUUID(), startedAt: Date.now(), status: 'running', phase: 'preparing', index: 0,
    queue: [], A: [], B: [], documents: { A: [], B: [] }, timings: {}, reasons: [], observationMs: 30000, settingsStable: true };
  await publish(run);
  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    const found = await chrome.tabs.sendMessage(active?.id, { source: 'mesh-research', type: 'discover' });
    const seen = new Set();
    const queue = (found?.queue || []).filter(item => /^[1-9]\d*$/.test(String(item.id)) && Number.isSafeInteger(Number(item.id)) && !seen.has(String(item.id)) && seen.add(String(item.id)))
      .map(item => ({ id: String(item.id), text: String(item.text || '').slice(0, 300), classLabel: String(item.classLabel || '').slice(0, 100) }));
    if (!queue.length) throw Error('RESEARCH_NO_LIST');
    const maximum = Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 ? limit : 3;
    run.queue = queue.slice(0, maximum); run.settings = await chrome.storage.sync.get(SETTINGS);
    // Reserve identity before loading the first authenticated document.
    const tab = await chrome.tabs.create({ url: 'about:blank', active: true }); run.tabId = tab.id;
    run.phase = 'A'; run.phaseStartedAt = Date.now(); run.deadline = Date.now() + run.queue.length * 90000;
    await chrome.storage.local.set({ [BATCH]: { status: 'running', mode: 'research', startedAt: Date.now(),
      queue: run.queue.map(item => ({ ...item, status: 'pending' })), currentIndex: 0, results: {}, researchRunId: run.runId } });
    await publish(run); await chrome.tabs.update(tab.id, { url: url(run.queue[0].id) });
    return { ok: true, runId: run.runId, total: run.queue.length };
  } catch (error) {
    await stop(run, error?.message === 'RESEARCH_NO_LIST' ? 'RESEARCH_NO_LIST' : 'RESEARCH_START_UNAVAILABLE');
    return { ok: false, runId: run.runId, code: run.reasons.at(-1) };
  }
}
async function attach(message, sender) {
  const run = await get();
  if (run?.status !== 'running' || run.tabId !== sender.tab?.id) return { ok: false };
  const pathname = new URL(sender.url || sender.tab?.url).pathname;
  const id = pathname.match(/\/journal\/grade\/(\d+)\/?$/)?.[1];
  const ordinal = run.phase === 'A' ? run.queue.findIndex(item => item.id === id) : run.index;
  const batch = run.phase === 'A' ? (await chrome.storage.local.get(BATCH))[BATCH] : null;
  if (run.phase === 'A' && (batch?.researchRunId !== run.runId || batch.currentIndex !== ordinal)) {
    await stop(run, 'RESEARCH_ROUTE_UNCONFIRMED'); return { ok: false };
  }
  if (ordinal < 0 || run.queue[ordinal]?.id !== id) { await stop(run, 'RESEARCH_ROUTE_UNCONFIRMED'); return { ok: false }; }
  if (!Number.isFinite(message.origin)) return { ok: false };
  const documents = run.documents[run.phase];
  if (run.phase === 'B' && documents.length && !documents.includes(message.origin)) {
    await stop(run, 'RESEARCH_DOCUMENT_RELOADED'); return { ok: false };
  }
  if (!documents.includes(message.origin)) documents.push(message.origin);
  await publish(run);
  return { ok: true, runId: run.runId, phase: run.phase, index: ordinal, item: run.queue[ordinal], observationMs: run.observationMs, settings: run.settings };
}
async function snapshot(message, sender) {
  const run = await get();
  if (!run || run.status !== 'running' || sender.tab?.id !== run.tabId || message.runId !== run.runId || message.phase !== run.phase) return { ok: false };
  const index = message.index;
  if (!Number.isInteger(index) || index < 0 || index >= run.queue.length || message.groupId !== run.queue[index].id) return { ok: false };
  if (run.phase === 'B' && index !== run.index) return { ok: false };
  if (run[run.phase][index]) return { ok: true, duplicate: true };
  run[run.phase][index] = message.snapshot;
  if (run.phase === 'A') {
    if (run.A.filter(Boolean).length === run.queue.length) {
      run.timings.A = Date.now() - run.phaseStartedAt;
      run.phase = 'B'; run.index = 0; run.phaseStartedAt = Date.now();
      await chrome.storage.local.remove(BATCH); await publish(run);
      await chrome.tabs.update(run.tabId, { url: url(run.queue[0].id) });
    } else if (message.snapshot?.baselineCaptureFailed) {
      const batch=(await chrome.storage.local.get(BATCH))[BATCH];
      if (!batch || batch.researchRunId!==run.runId) return {ok:false};
      batch.status='running'; batch.currentIndex=index+1; delete batch.errorMessage;
      await chrome.storage.local.set({[BATCH]:batch}); await publish(run); await chrome.tabs.update(run.tabId,{url:url(run.queue[index+1].id)});
    } else await publish(run);
  } else {
    run.index++;
    if (run.index >= run.queue.length) {
      run.timings.B = Date.now() - run.phaseStartedAt; run.phase = 'calculation'; run.calculationStartedAt = Date.now();
      const calculator = await chrome.tabs.create({ url: 'about:blank', active: false }); run.calcTabId = calculator.id;
      await publish(run); await chrome.tabs.remove(run.tabId).catch(() => {});
      await chrome.tabs.update(run.calcTabId, { url: chrome.runtime.getURL('research/calculate.html') });
    } else await publish(run);
  }
  return { ok: true, next: run.status === 'running' && run.phase === 'B' ? { index: run.index, item: run.queue[run.index] } : null };
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.source !== 'mesh-research') return;
  serial(async () => {
    if (message.type === 'start') return start(message.limit);
    if (message.type === 'attach') return attach(message, sender);
    const run = await get();
    if (message.type === 'snapshot') return snapshot(message, sender);
    if (message.type === 'calculate-failure') {
      if (run?.status === 'running' && run.phase === 'calculation' && sender.tab?.id === run.calcTabId && sender.url === chrome.runtime.getURL('research/calculate.html')) await stop(run, 'RESEARCH_FINAL_CALC_UNAVAILABLE');
      return { ok: true };
    }
    if (message.type === 'calculate-ready') return { ok: run?.status === 'running' && run.phase === 'calculation' && sender.tab?.id === run.calcTabId && sender.url === chrome.runtime.getURL('research/calculate.html'), runId: run?.runId };
    if (message.type === 'calculate-complete') {
      if (run?.status !== 'running' || run.phase !== 'calculation' || sender.tab?.id !== run.calcTabId || sender.url !== chrome.runtime.getURL('research/calculate.html') || message.runId !== run.runId) return { ok: false };
      for (const mode of ['A', 'B']) for (const index of run.queue.keys()) if (run[mode][index]) {
        const tables = message.tables?.[mode]?.[index];
        if (Array.isArray(tables)) run[mode][index].data.finalTables = tables;
        else { run[mode][index].issues ||= []; run[mode][index].issues.push('RESEARCH_FINAL_CALC_UNAVAILABLE'); }
      }
      run.finalTableCalculationMs = Date.now() - run.calculationStartedAt;
      run.settingsStable = model.canonical(run.settings) === model.canonical(await chrome.storage.sync.get(SETTINGS));
      if (!run.settingsStable) run.reasons.push('RESEARCH_SETTINGS_CHANGED');
      run.status = 'completed'; run.totalMs = Date.now() - run.startedAt; await publish(run); await chrome.tabs.remove(run.calcTabId).catch(() => {});
      return { ok: true };
    }
    if (message.type === 'capture-gap') {
      if (run?.status === 'running' && run.tabId === sender.tab?.id && run.runId === message.runId) {
        const count=Number.isSafeInteger(message.count)&&message.count>=1&&message.count<=1000?message.count:1;
        const reason=['BEFORE_CONTEXT','NON_GET','UNCLASSIFIED_ROUTE','INVALID_SCOPE'].includes(message.reason)?message.reason:'UNCLASSIFIED';
        const phase=message.phase==='active'?'active':'before-context';
        run.captureGaps=(run.captureGaps||0)+count; run.captureGapReasons ||= {}; const key=reason+'/'+phase;
        run.captureGapReasons[key]=(run.captureGapReasons[key]||0)+count; await publish(run);
      }
      return { ok: true };
    }
    if (message.type === 'network-status') {
      if (run?.status === 'running' && run.tabId === sender.tab?.id && run.runId === message.runId && Number.isInteger(message.status) && message.status >= 400 && message.status <= 599) {
        run.networkStatuses ||= {}; run.networkStatuses[message.status] = (run.networkStatuses[message.status] || 0) + 1; await publish(run);
      }
      return { ok: true };
    }
    if (message.type === 'denied' || message.type === 'failure') {
      if (run?.tabId === sender.tab?.id && run.runId === message.runId) {
        if (message.type === 'denied' && [401, 403].includes(message.status)) { run.networkStatuses ||= {}; run.networkStatuses[message.status] = (run.networkStatuses[message.status] || 0) + 1; }
        await stop(run,
        message.type === 'denied' ? 'RESEARCH_ACCESS_DENIED' : ['RESEARCH_SWITCH_UNAVAILABLE', 'RESEARCH_DOCUMENT_RELOADED', 'RESEARCH_PACKET_LIMIT', 'RESEARCH_HOOK_UNAVAILABLE', 'RESEARCH_HOOK_CONFLICT', 'RESEARCH_CAPTURE_UNAVAILABLE'].includes(message.code) ? message.code : 'RESEARCH_CAPTURE_UNAVAILABLE'); }
      return { ok: true };
    }
    if (message.type === 'stop') { await stop(run, 'RESEARCH_STOPPED'); return { ok: true }; }
    if (message.type === 'status') {
      if (run?.status === 'running' && Date.now() > run.deadline) await stop(run, 'RESEARCH_STALLED');
      return run ? { runId: run.runId, status: run.status, total: run.queue.length, phase: run.phase } : { status: 'idle' };
    }
    if (message.type === 'report') return run && message.runId === run.runId ? model.report(run) : { status: 'unavailable' };
    if (message.type === 'clear') {
      if (run?.status === 'running') return { ok: false };
      await chrome.storage.local.remove([RUN, REPORT, BATCH, 'meshResearchPrivateProblems', 'meshResearchCalcBatch']); return { ok: true };
    }
    return { ok: false };
  }).then(respond, () => respond({ ok: false, code: 'RESEARCH_STORAGE_OR_LIFECYCLE_ERROR' }));
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => {
  serial(async () => { const run = await get(); if (run?.status === 'running' && (run.phase !== 'calculation' && run.tabId === tabId || run.calcTabId === tabId)) await stop(run, 'RESEARCH_TAB_CLOSED'); });
});

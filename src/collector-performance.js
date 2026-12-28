// Optional teacher-collector diagnostics. Stored rows contain only allowlisted
// timing/status fields. No URLs, response data or entity identifiers are retained.
(() => {
  const root = globalThis;
  if (root.__MESH_HELPER_PERFORMANCE__) return;
  const ENABLED = "meshHelperTeacherPerformanceEnabled";
  const REPORT = "meshHelperTeacherPerformanceReport";
  const BATCH = "meshHelperClassBatch";
  const SOURCE = "mesh-helper-performance";
  const MAX_ROWS = 20000;
  const kinds = new Set(["page", "marks", "studentProfiles", "attendances", "schedule", "medicalRecommendations", "comments", "batch", "xlsx"]);
  const phases = new Set(["run_start", "navigate_request", "navigation", "document_start", "dom_ready", "page_load",
    "collector_init", "collector_resume", "network", "response_processed", "wait_marks", "wait_api",
    "timer_grace", "timer_timeout", "timer_navigation", "comments_capture", "comments_read", "comments_bridge",
    "prepare_data", "prepare_result", "storage", "advance", "xlsx", "xlsx_sheet", "run_finish", "visibility"]);
  const outcomes = new Set(["started", "observed", "received", "unknown", "cached", "event", "grace", "timeout",
    "fired", "ignored", "completed", "error", "unavailable", "partial", "skipped", "stopped"]);
  const states = new Set(["not-observed", "empty", "nonempty", "unrecognized"]);
  const now = () => performance.timeOrigin + performance.now();
  const isPage = typeof document !== "undefined";
  const documentStartedAt = now();
  let writer = Promise.resolve();
  let diagnosticsEnabled = null;
  let observer = null;
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });

  function serial(task) {
    const operation = writer.then(task);
    writer = operation.catch(() => {});
    return operation;
  }
  async function begin(total, ownerTabId = null) {
    try {
      return await serial(async () => {
        if ((await chrome.storage.local.get(ENABLED))[ENABLED] !== true) return null;
        const startedAt = now();
        const runId = startedAt.toString(36) + "-" + Math.random().toString(36).slice(2);
        await chrome.storage.local.set({ [REPORT]: {
          version: 1, collector:"teacher-navigation", runId, startedAt, total, ownerTabId, status: "running", truncated: false, stageCoverageComplete: false, rows: [],
        } });
        return runId;
      });
    } catch { return null; }
  }
  function cleanRow(input, total) {
    if (!input || !phases.has(input.phase) || !kinds.has(input.kind) || !outcomes.has(input.outcome)
        || !Number.isInteger(input.journal) || input.journal < 0 || input.journal > total
        || !Number.isFinite(input.startAt) || !Number.isFinite(input.endAt) || input.endAt < input.startAt
        || typeof input.key !== "string" || !/^[a-z0-9.-]{1,100}$/.test(input.key)) return null;
    return {
      key: input.key, journal: input.journal, phase: input.phase, kind: input.kind, outcome: input.outcome,
      startAt: input.startAt, endAt: input.endAt,
      plannedMs: Number.isFinite(input.plannedMs) && input.plannedMs >= 0 ? input.plannedMs : 0,
      httpStatus: Number.isInteger(input.httpStatus) && input.httpStatus >= 100 && input.httpStatus <= 599 ? input.httpStatus : 0,
      responseState: states.has(input.responseState) ? input.responseState : "not-observed",
      visibility: ["visible", "hidden"].includes(input.visibility) ? input.visibility : "unknown",
    };
  }
  async function append(runId, rows, senderTabId = null) {
    try {
      return await serial(async () => {
        const report = (await chrome.storage.local.get(REPORT))[REPORT];
        if (!report || report.runId !== runId || !Array.isArray(rows) || rows.length > 1000) return false;
        if (senderTabId !== null && report.ownerTabId !== null && report.ownerTabId !== senderTabId) return false;
        const keys = new Set(report.rows.map(row => row.key));
        for (const input of rows) {
          const row = cleanRow(input, report.total);
          if (!row || keys.has(row.key)) continue;
          if (report.rows.length >= MAX_ROWS) { report.truncated = true; break; }
          report.rows.push(row);
          keys.add(row.key);
          if (row.phase === "run_finish" && report.status !== "completed") report.status = row.outcome;
        }
        const required = ["collector_init", "wait_marks", "prepare_data", "prepare_result", "storage"];
        report.missingJournals = [];
        for (let journal = 1; journal <= report.total; journal++) {
          const own = report.rows.filter(row => row.journal === journal);
          const waits = new Set(own.filter(row => row.phase === "wait_api").map(row => row.kind));
          if (required.some(phase => !own.some(row => row.phase === phase))
              || ["studentProfiles", "attendances", "schedule", "medicalRecommendations"].some(kind => !waits.has(kind))) {
            report.missingJournals.push(journal);
          }
        }
        report.stageCoverageComplete = report.status === "completed" && !report.truncated && report.missingJournals.length === 0;
        await chrome.storage.local.set({ [REPORT]: report });
        return true;
      });
    } catch { return false; }
  }
  let sequence = 0;
  const pageKey = documentStartedAt.toString(36) + "-" + Math.random().toString(36).slice(2);
  let context = null;
  let pending = [];
  let inFlight = Promise.resolve(true);
  const responses = {};
  let earlyResponses = [];
  function row(phase, kind, outcome, startAt, endAt, extra = {}) {
    return {
      key: pageKey + "." + (++sequence).toString(36),
      journal: context?.journal ?? 0, phase, kind, outcome, startAt, endAt,
      visibility: isPage ? (document.hidden ? "hidden" : "visible") : "unknown", ...extra,
    };
  }
  function interval(phase, kind, outcome, startAt, endAt, extra = {}) {
    if (context) pending.push(row(phase, kind, outcome, startAt, endAt, extra));
  }
  function span(phase, kind, outcome, startAt = now(), extra = {}) {
    interval(phase, kind, outcome, startAt, now(), extra);
  }
  function event(phase, kind = "page", outcome = "observed", at = now()) {
    if (!context) return;
    pending.push(row(phase, kind, outcome, at, at));
    if (phase === "run_finish") context.finished = true;
  }
  function send(message) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage({ source: SOURCE, ...message }, result => {
          resolve(chrome.runtime.lastError ? null : result);
        });
      } catch { resolve(null); }
    });
  }
  function flush() {
    if (!context) return Promise.resolve(true);
    const runId = context.runId;
    const rows = pending;
    pending = [];
    inFlight = inFlight.then(async () => {
      let ok = true;
      for (let i = 0; i < rows.length; i += 1000) {
        const chunk = rows.slice(i, i + 1000);
        const result = await send({ action: "append", runId, rows: chunk });
        if (!result?.ok) {
          if (context?.runId === runId) pending.unshift(...rows.slice(i));
          ok = false;
          break;
        }
      }
      return ok;
    });
    return inFlight;
  }
  async function table() {
    const report = (await chrome.storage.local.get(REPORT))[REPORT];
    if (!report) return [];
    return report.rows.slice().sort((a, b) => a.startAt - b.startAt).map(({ key, startAt, endAt, ...rest }) => ({
      ...rest, collector:report.collector || "teacher-navigation",
      startMs: Math.round(startAt - report.startedAt),
      endMs: Math.round(endAt - report.startedAt),
      durationMs: Math.round(endAt - startAt),
      timerLagMs: rest.plannedMs ? Math.max(0, Math.round(endAt - startAt - rest.plannedMs)) : 0,
    }));
  }
  async function summary() {
    const rows = await table();
    const sum = (own, phases) => {
      const found = own.filter(row => phases.includes(row.phase));
      return found.length ? found.reduce((n,row)=>n+row.durationMs,0) : null;
    };
    return [...new Set(rows.map(row=>row.journal))].sort((a,b)=>a-b).map(journal=>{
      const own = rows.filter(row=>row.journal===journal);
      const load = own.find(row=>row.phase==='page_load');
      const nav = own.find(row=>row.phase==='navigation') || own.find(row=>row.phase==='document_start');
      return {collector:own[0]?.collector,journal,
        pageLoadMs:load && nav ? Math.max(0,load.endMs-nav.startMs) : null, marksWaitMs:sum(own,['wait_marks']),
        apiWaitMs:Object.fromEntries([...new Set(own.filter(row=>row.phase==='wait_api').map(row=>row.kind))]
          .map(kind=>[kind,sum(own.filter(row=>row.kind===kind),['wait_api'])])),
        commentsMs:sum(own,['comments_capture']), processingMs:sum(own,['prepare_data','prepare_result']),
        storageMs:sum(own,['storage']), exportPrepareMs:sum(own,['xlsx_sheet']), exportMs:sum(own,['xlsx'])};
    });
  }
  async function navigation(batch, index) {
    if (!batch?.performanceRunId) return;
    const at = now();
    const rows = [{ ...row("navigate_request", "page", "started", at, at), journal: index + 1 }];
    if (isPage) await send({ action: "append", runId: batch.performanceRunId, rows });
    else await append(batch.performanceRunId, rows);
  }
  function bind(batch) {
    if (!diagnosticsEnabled || !batch?.performanceRunId) return;
    if (context?.runId === batch.performanceRunId && context.journal === batch.currentIndex + 1) return;
    context = { runId: batch.performanceRunId, journal: batch.currentIndex + 1 };
    event("document_start", "page", "observed", documentStartedAt);
    event("navigation", "page", "started", performance.timeOrigin);
    for (const item of earlyResponses) {
      interval("response_processed", item.kind, "received", item.startAt, item.endAt, { responseState: item.responseState });
    }
    earlyResponses = [];
  }
  function response(kind, payload, length, startedAt) {
    if (diagnosticsEnabled === false || !kinds.has(kind)) return;
    const wrappers = ["items", "data", "result", "response", "payload", "marks", "student_profiles", "studentProfiles", "attendances", "schedule_items"];
    const knownArray = Array.isArray(payload) || wrappers.some(key => Array.isArray(payload?.[key]))
      || ["data", "response", "payload", "result"].some(key =>
        wrappers.some(child => Array.isArray(payload?.[key]?.[child])));
    const responseState = length ? "nonempty" : knownArray ? "empty" : "unrecognized";
    responses[kind] = responseState;
    if (context) span("response_processed", kind, "received", startedAt, { responseState });
    else if (earlyResponses.length < 1000) earlyResponses.push({ kind, responseState, startAt: startedAt, endAt: now() });
  }
  function timer(phase, kind, startAt, plannedMs, used) {
    span(phase, kind, used ? "fired" : "ignored", startAt, {
      plannedMs, responseState: responses[kind] || "not-observed",
    });
  }
  async function stop(batch) {
    if (!batch?.performanceRunId) return;
    const at = now();
    await append(batch.performanceRunId, [{
      ...row("run_finish", "batch", "stopped", at, at), journal: batch.currentIndex + 1,
    }]);
  }
  root.__MESH_HELPER_PERFORMANCE__ = {
    now, ready, begin, append, navigation, stop, bind, response, event, interval, span, timer, flush, table, summary,
    get active() { return !!context; },
    state: kind => responses[kind] || "not-observed",
    start: async total => {
      await ready;
      return diagnosticsEnabled ? (await send({ action: "begin", total }))?.runId || null : null;
    },
  };
  if (!isPage) {
    resolveReady();
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (message?.source !== SOURCE || sender.id !== chrome.runtime.id) return;
      if (message.action === "begin" && Number.isInteger(message.total) && message.total > 0 && message.total <= 1000) {
        begin(message.total, sender.tab?.id ?? null).then(runId => reply({ runId }));
        return true;
      }
      if (message.action === "append") {
        (async () => {
          const batch = (await chrome.storage.local.get(BATCH))[BATCH];
          if (batch?.performanceRunId === message.runId && batch.mode === "background"
              && Number.isInteger(batch.tabId) && batch.tabId !== sender.tab?.id) return false;
          return append(message.runId, message.rows, sender.tab?.id ?? null);
        })().then(ok => reply({ ok: ok === true })).catch(() => reply({ ok: false }));
        return true;
      }
    });
    return;
  }

  function networkKind(name) {
    try {
      const url = new URL(name);
      if (url.origin !== "https://school.mos.ru") return null;
      const paths = {
        "/api/ej/core/teacher/v1/marks": "marks",
        "/api/ej/core/teacher/v1/student_profiles": "studentProfiles",
        "/api/ej/core/teacher/v1/attendances": "attendances",
        "/api/ej/plan/teacher/v1/schedule_items": "schedule",
        "/api/ej/core/teacher/v1/emias_medical_recommendations": "medicalRecommendations",
      };
      return paths[url.pathname] || null;
    } catch { return null; }
  }
  function observePage() {
    const navigation = performance.getEntriesByType("navigation")[0];
    const pageMilestone = (phase, field, fallback) => {
      const offset = navigation?.[field];
      event(phase, "page", "observed", offset > 0 ? performance.timeOrigin + offset : fallback);
    };
    if (document.readyState !== "loading") pageMilestone("dom_ready", "domContentLoadedEventEnd", now());
    else document.addEventListener("DOMContentLoaded", () => pageMilestone("dom_ready", "domContentLoadedEventStart", now()), { once: true });
    if (document.readyState === "complete") pageMilestone("page_load", "loadEventEnd", now());
    else window.addEventListener("load", () => pageMilestone("page_load", "loadEventStart", now()), { once: true });
    document.addEventListener("visibilitychange", () => event("visibility"));
    window.addEventListener("pagehide", () => { void flush(); });
    if (typeof PerformanceObserver !== "function") return;
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const kind = networkKind(entry.name);
        if (!kind || !["fetch", "xmlhttprequest"].includes(entry.initiatorType)) continue;
        pending.push(row("network", kind, entry.responseStatus ? "received" : "unknown",
          performance.timeOrigin + entry.startTime, performance.timeOrigin + entry.responseEnd,
          { httpStatus: entry.responseStatus || 0 }));
      }
    });
    observer.observe({ type: "resource", buffered: true });
  }
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes[ENABLED]) return;
    diagnosticsEnabled = changes[ENABLED].newValue === true;
    if (!diagnosticsEnabled) {
      if (context && !context.finished) event("run_finish", "batch", "stopped");
      void flush();
      context = null;
      pending = [];
      earlyResponses = [];
      observer?.disconnect();
    }
  });
  chrome.storage.local.get([ENABLED, BATCH], values => {
    diagnosticsEnabled = values?.[ENABLED] === true;
    resolveReady();
    if (!diagnosticsEnabled) earlyResponses = [];
    const batch = values?.[BATCH];
    const current = location.pathname.match(/\/journal\/grade\/(\d+)/)?.[1];
    if (!diagnosticsEnabled || batch?.status !== "running" || !current
        || String(batch.queue?.[batch.currentIndex]?.id) !== current) return;
    bind(batch);
    if (context) observePage();
  });
})();

(() => {
  const model = globalThis.__MESH_VIRTUAL_JOURNAL_MODEL__;
  const ENABLED = "meshHelperVirtualJournalEnabled";
  const BATCH = "meshHelperClassBatch";
  const REPORT = "meshHelperVirtualJournalDiagnostic";
  const RESULTS = "meshHelperVirtualJournalResults";
  const SOURCE = "mesh-helper-vje";
  const now = () => performance.timeOrigin + performance.now();
  const keyOf = element => element?.getAttribute("data-test-id") || element?.getAttribute("data-test-component") || "";
  const selector = value => `:is([data-test-id="${value}"],[data-test-component="${value}"])`;
  const routeId = () => location.pathname.match(/\/journal\/grade\/(\d+)\/?$/)?.[1] || null;
  const periodUI = new globalThis.__MESH_PERIOD_ENGINE__.AppliedPeriodSelection();
  const periodRequests = new Map();
  const periodDictionaries = new Map();
  function notifyPeriodChange() {
    chrome.runtime?.sendMessage?.({source:"mesh-helper-background",type:"period-selection-changed"}, () => { void chrome.runtime?.lastError; });
  }
  function settlePeriodUI() {
    if (periodUI.group && periodUI.group !== routeId()) notifyPeriodChange();
    periodUI.route(routeId());
    for (const [id,row] of periodRequests) if (row.epoch !== periodUI.epoch) periodRequests.delete(id);
    for (const [id,row] of periodDictionaries) if (row.epoch !== periodUI.epoch) periodDictionaries.delete(id);
    let menu;
    try { menu = globalThis.__MESH_PERIOD_ENGINE__.readPeriodMenu(document); }
    catch { periodUI.applied = null; if (periodUI.pending) periodUI.pending.failed = true; return; }
    if (periodUI.pending && !periodUI.pending.failed && !menu &&
        ![...periodRequests.values()].some(row => row.group === routeId()))
      periodUI.confirm(routeId(), true);
  }
  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.source !== "mesh-helper-period-ui" ||
        !Number.isSafeInteger(data.id) || data.id < 1 || data.group !== routeId()) return;
    if (periodUI.group && periodUI.group !== routeId()) notifyPeriodChange();
    periodUI.route(routeId());
    if (data.type === "start" && periodRequests.size < 1000)
      periodRequests.set(data.id,{group:data.group,revision:periodUI.revision,epoch:periodUI.epoch});
    else if (data.type === "end") {
      const started = periodRequests.get(data.id);
      periodRequests.delete(data.id);
      if (started?.epoch === periodUI.epoch && data.dictionary && data.success === true) {
        periodDictionaries.set(String(data.dictionary.id), {epoch:periodUI.epoch,dictionary:data.dictionary});
      }
      if (started?.revision === periodUI.revision && periodUI.pending) {
        if (data.success !== true) periodUI.pending.failed = true;
        else if (data.marks === true) periodUI.updated(data.group);
      }
      settlePeriodUI();
    }
  });
  window.__MESH_HELPER_PERIOD_SELECTION__ = Object.freeze({
    snapshot: () => {
      settlePeriodUI();
      const choice = periodUI.handoff(routeId());
      const dictionaries = [...periodDictionaries.values()].filter(row => row.epoch === periodUI.epoch);
      if (dictionaries.length !== 1) throw model.codeError("VJE_PERIOD_DICTIONARY_UNAVAILABLE");
      const dictionary = dictionaries[0].dictionary;
      // Validation uses the same dictionary and boundaries as the projection core.
      const engine = new globalThis.__MESH_PERIOD_ENGINE__.PeriodEngine({dictionary,
        scope:{groupId:choice.groupId,academicYearId:"ui",session:"ui",revision:String(choice.revision)}});
      engine.select(choice.periodId);
      return {...choice,dictionaryId:String(dictionary.id)};
    },
    revision: () => periodUI.revision,
  });
  document.addEventListener?.("click", event => {
    if (!event.target?.closest?.(globalThis.__MESH_PERIOD_ENGINE__.SAVE)) return;
    try { periodUI.apply(document, routeId()); }
    finally { notifyPeriodChange(); }
    if (controller && activeStore) {
      activeStore.failure = "VJE_PERIOD_CHANGED";
      activeStore.changed();
    }
  }, true);
  window.addEventListener("popstate", settlePeriodUI);
  // A route change also occurs through React navigation without popstate.
  const periodRouteObserver = new MutationObserver(settlePeriodUI);
  periodRouteObserver.observe(document.documentElement, {subtree:true,childList:true});
  function resolvedSelection(context, batch) {
    const ids = [...(context.periodDictionaryIds || [])];
    if (ids.length !== 1) throw model.codeError("VJE_PERIOD_DICTIONARY_UNAVAILABLE");
    const dictionary = activeStore.shared.get("attestationPeriods:" + ids[0]);
    if (!dictionary) throw model.codeError("VJE_PERIOD_DICTIONARY_UNAVAILABLE");
    const calendarMode = batch.virtualRun?.periodMode === "calendar" || batch.queue.length > 1;
    if (!calendarMode && batch.virtualRun?.appliedPeriod &&
        batch.virtualRun.appliedPeriod.dictionaryId !== ids[0]) throw model.codeError("VJE_PERIOD_DICTIONARY_MISMATCH");
    const core = globalThis.__MESH_PERIOD_ENGINE__;
    const periodId = calendarMode ? core.calendarPeriod(dictionary,
      new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())) :
      (batch.virtualRun?.appliedPeriod?.groupId === context.groupId ?
        batch.virtualRun.appliedPeriod.periodId : periodUI.handoff(context.groupId).periodId);
    if (!dictionary.periods.some(row => String(row.id) === String(periodId))) throw model.codeError("VJE_PERIOD_DICTIONARY_MISMATCH");
    if (!context.academicYearId) throw model.codeError("VJE_PERIOD_SCOPE_UNKNOWN");
    return {dictionaryId:ids[0],periodId,academicYearId:context.academicYearId};
  }
  let activeStore = null;
  let initial = null;
  let initialError = null;
  let controller = null;
  let running = null;
  let modeActive = false;
  let replay = null;
  let replayFresh = false;
  let replayRunning = false;
  window.addEventListener("message", event => {
    if (event.source === window && event.origin === location.origin &&
        event.data?.source === "mesh-helper-marks-hook" && !controller &&
        ["marks-response", "api-response"].includes(event.data.type)) replayFresh = false;
  });
  async function replayPeriods() {
    if (!replay || !replayFresh) return {ok:false,code:"VJE_CACHE_STALE"};
    if (controller || replayRunning) return {ok:false,code:"VJE_ALREADY_RUNNING"};
    replayRunning = true;
    try { return await replay(); }
    catch (error) {
      const code = error.code || "VJE_PERIOD_REPLAY_FAILED";
      const stored = await chrome.storage.local.get([BATCH,REPORT]);
      if (stored[BATCH]?.virtualRun?.runId === activeStore?.runId) {
        stored[BATCH].status = "error";
        stored[BATCH].errorMessage = "Virtual Journal Engine: " + code;
        if (stored[REPORT]?.runId === activeStore.runId) {
          stored[REPORT].status = "error"; stored[REPORT].primaryError = code;
        }
        await chrome.storage.local.set({[BATCH]:stored[BATCH],...(stored[REPORT] ? {[REPORT]:stored[REPORT]} : {})});
      }
      return {ok:false,code};
    }
    finally { replayRunning = false; }
  }

  function waitDOM(read, signal, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      let timer;
      const observer = new MutationObserver(check);
      function finish(error, value) {
        clearTimeout(timer);
        observer.disconnect();
        signal?.removeEventListener("abort", abort);
        window.removeEventListener("message", check);
        window.removeEventListener("popstate", check);
        if (error) reject(error); else resolve(value);
      }
      function abort() { finish(model.codeError("VJE_STOPPED")); }
      function check() {
        if (signal?.aborted) return abort();
        try { const value = read(); if (value) finish(null, value); }
        catch { finish(model.codeError("VJE_SWITCH_DOM_ERROR")); }
      }
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
      window.addEventListener("message", check);
      window.addEventListener("popstate", check);
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => finish(model.codeError("VJE_SWITCH_UNAVAILABLE")), timeoutMs);
      check();
    });
  }

  class JournalSwitcher {
    constructor(origin = performance.timeOrigin) { this.origin = origin; }
    target(groupId) {
      const nodes = [...document.querySelectorAll(selector(`leftControlHeadSelectGroup-${groupId}-listItemBox`))];
      if (nodes.length > 1) throw model.codeError("VJE_SWITCH_AMBIGUOUS");
      const node = nodes[0];
      if (!node || node.isConnected === false || node.disabled || node.getAttribute("aria-disabled") === "true") return null;
      if (node.getClientRects && node.getClientRects().length === 0) return null;
      return node;
    }
    async find(groupId, label, signal) {
      const trigger = await waitDOM(() => document.querySelector(selector(
        "leftControlHeadSelectGroup-selectSingleChoiseOptionText")), signal);
      trigger.click();
      try { return await waitDOM(() => this.target(groupId), signal, 1500); }
      catch (error) { if (error.code === "VJE_STOPPED") throw error; }
      const containers = [...document.querySelectorAll([
        selector("leftControlHeadSelectGroup-selectSharedContainer"),
        selector("leftControlHeadSelectGroup-selectSingleWrapper"),
      ].join(","))];
      const inputs = [...new Set(containers.flatMap(node => [...node.querySelectorAll('input[type="search"],input[role="combobox"]')]))];
      if (inputs.length === 1 && label) {
        const input = inputs[0];
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(input, label); else input.value = label;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        try { return await waitDOM(() => this.target(groupId), signal, 2000); }
        catch (error) { if (error.code === "VJE_STOPPED") throw error; }
      }
      const scrollable = [...new Set(containers.flatMap(node => [node, ...node.querySelectorAll("*")]))]
        .filter(node => node.scrollHeight > node.clientHeight && node.clientHeight > 0
          && /auto|scroll/.test(getComputedStyle(node).overflowY));
      if (scrollable.length !== 1) throw model.codeError("VJE_SWITCH_UNAVAILABLE");
      const list = scrollable[0];
      const deadline = now() + 10000;
      let moves = 0;
      while (now() < deadline && moves++ < 40) {
        const target = this.target(groupId);
        if (target) return target;
        if (signal?.aborted) throw model.codeError("VJE_STOPPED");
        const before = list.scrollTop;
        const oldKeys = [...list.querySelectorAll("[data-test-id],[data-test-component]")].map(keyOf).join("|");
        list.scrollTop += list.clientHeight;
        if (list.scrollTop === before) break;
        try {
          await waitDOM(() => this.target(groupId) ||
            [...list.querySelectorAll("[data-test-id],[data-test-component]")].map(keyOf).join("|") !== oldKeys,
          signal, Math.min(1500, Math.max(1, deadline - now())));
        } catch (error) { if (error.code === "VJE_STOPPED") throw error; }
      }
      throw model.codeError("VJE_SWITCH_UNAVAILABLE");
    }
    async select(groupId, first, signal, label) {
      if (performance.timeOrigin !== this.origin) throw model.codeError("VJE_DOCUMENT_RELOADED");
      if (!first) (await this.find(groupId, label, signal)).click();
      await waitDOM(() => routeId() === groupId, signal);
      if (performance.timeOrigin !== this.origin) throw model.codeError("VJE_DOCUMENT_RELOADED");
      return routeId();
    }
  }

  function activate(context, signal, enabled = true) {
    window.__MESH_HELPER_VIRTUAL_VIEW__?.reset(context.operationId);
    return new Promise((resolve, reject) => {
      let timer;
      const message = { source: SOURCE, type: "context", version: 1,
        runId: context.runId, operationId: context.operationId, groupId: context.groupId, enabled };
      const send = () => window.postMessage(message, location.origin);
      function finish(error) {
        clearTimeout(timer);
        window.removeEventListener("message", listener);
        window.removeEventListener("mesh-vje-hook-ready", send);
        signal?.removeEventListener("abort", abort);
        if (error) reject(error); else resolve();
      }
      function abort() { finish(model.codeError("VJE_STOPPED")); }
      function listener(event) {
        const data = event.data;
        if (event.source !== window || event.origin !== location.origin || data?.source !== SOURCE) return;
        if (data.type === "hook-ready") send();
        if (data.type === "context-ready" && data.version === 1 &&
            data.runId === context.runId && data.operationId === context.operationId) finish();
      }
      window.addEventListener("message", listener);
      window.addEventListener("mesh-vje-hook-ready", send);
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => finish(model.codeError("VJE_HOOK_UNAVAILABLE")), 2500);
      if (signal?.aborted) abort(); else send();
    });
  }

  window.addEventListener("message", event => {
    const packet = event.data;
    if (event.source !== window || event.origin !== location.origin || packet?.source !== SOURCE
        || packet.version !== 1 || !["response", "request-start"].includes(packet.type) || !activeStore || !modeActive) return;
    try {
      if (JSON.stringify(packet).length > 8000000) throw model.codeError("VJE_PACKET_LIMIT");
      if (packet.type === "request-start") activeStore.start(packet);
      else activeStore.accept(packet);
    }
    catch { initialError = model.codeError("VJE_PACKET_INVALID"); controller?.abort(); }
  });

  function workerMessage(type, fields = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(model.codeError("VJE_ATTACH_UNAVAILABLE")), 2500);
      chrome.runtime.sendMessage({ source: "mesh-helper-background", type, ...fields }, result => {
        clearTimeout(timer);
        if (chrome.runtime.lastError || !result) reject(model.codeError("VJE_ATTACH_UNAVAILABLE"));
        else resolve(result);
      });
    });
  }
  async function attach(batch) {
    const fields = { runId: batch.virtualRun.runId };
    let result = await workerMessage("virtual-attach", fields);
    if (result.pending) {
      await new Promise((resolve, reject) => {
        const finish = error => {
          clearTimeout(timer);
          chrome.storage.onChanged.removeListener?.(changed);
          if (error) reject(error); else resolve();
        };
        const changed = (changes, area) => {
          if (area !== "local" || !changes[BATCH]) return;
          const fresh = changes[BATCH].newValue;
          if (!fresh || fresh.virtualRun?.runId !== fields.runId || fresh.status !== "running") {
            finish(model.codeError("VJE_STOPPED"));
          } else if (fresh.tabId != null || fresh.virtualOwnerTabId != null) finish();
        };
        const timer = setTimeout(() => finish(model.codeError("VJE_ATTACH_UNAVAILABLE")), 2500);
        chrome.storage.onChanged.addListener(changed);
        // The worker may have stored tabId between its reply and listener registration.
        chrome.storage.local.get(BATCH).then(values => changed({
          [BATCH]: { newValue: values[BATCH] },
        }, "local"), () => finish(model.codeError("VJE_STORAGE_ERROR")));
      });
      result = await workerMessage("virtual-attach", fields);
    }
    return result.ok === true;
  }

  async function configure(batch) {
    if ((await chrome.storage.local.get(ENABLED))[ENABLED] !== true) return batch;
    const owner = await workerMessage("virtual-owner");
    if (!Number.isInteger(owner.tabId)) throw model.codeError("VJE_ATTACH_UNAVAILABLE");
    const report = model.newRun(batch.queue.length);
    batch.virtualOwnerTabId = owner.tabId;
    batch.virtualRun = { runId: report.runId, startedAt: report.startedAt, retainPeriodCache:
      (await chrome.storage.local.get("meshHelperVirtualJournalReusePeriodCache")).meshHelperVirtualJournalReusePeriodCache === true };
    await chrome.storage.local.set({
      [REPORT]: report, [RESULTS]: { runId: report.runId, operations: [] },
    });
    return batch;
  }

  const bootstrap = (async () => {
    const values = await chrome.storage.local.get([BATCH, ENABLED]);
    const batch = values[BATCH];
    if (batch?.virtualRun && values[ENABLED] !== true) { initialError = model.codeError("VJE_STOPPED"); return; }
    if (!batch?.virtualRun || batch.status !== "running" ||
        routeId() !== String(batch.queue?.[batch.currentIndex]?.id)) return;
    if (!await attach(batch)) { initialError = model.codeError("VJE_NOT_WORKING_TAB"); return; }
    const report = (await chrome.storage.local.get(REPORT))[REPORT];
    if (!report || report.runId !== batch.virtualRun.runId) {
      initialError = model.codeError("VJE_RUN_MISMATCH"); return;
    }
    report.documentLoads++;
    report.reloads = Math.max(0, report.documentLoads - 1);
    const changedDocument = report.firstDocumentOrigin != null && report.firstDocumentOrigin !== performance.timeOrigin;
    report.firstDocumentOrigin ??= performance.timeOrigin;
    await chrome.storage.local.set({ [REPORT]: report });
    if (changedDocument || (batch.virtualDocumentOrigin != null && batch.virtualDocumentOrigin !== performance.timeOrigin)) {
      initialError = model.codeError("VJE_DOCUMENT_RELOADED");
      return;
    }
    modeActive = true;
    activeStore = new model.IsolatedJournalStore(batch.virtualRun.runId);
    initial = activeStore.begin(String(batch.queue[batch.currentIndex].id));
    try { await activate(initial); } catch (error) { initialError = error; }
  })().catch(error => { initialError = error?.code ? error : model.codeError("VJE_STORAGE_ERROR"); });

  async function run(batch, adapters) {
    await bootstrap;
    if (["VJE_NOT_WORKING_TAB", "VJE_ATTACH_UNAVAILABLE"].includes(initialError?.code)) {
      if (initialError.code === "VJE_ATTACH_UNAVAILABLE") console.warn("Virtual Journal Engine:", initialError.code);
      return { ok: false, code: initialError.code };
    }
    if (running) return running;
    running = collect(batch, adapters).finally(() => { running = null; });
    return running;
  }
  async function collect(batch, adapters) {
    let report;
    const archive = { runId: batch.virtualRun.runId, operations: [] };
    const persist = async values => {
      try {
        const current = (await chrome.storage.local.get(REPORT))[REPORT];
        if (current?.runId !== archive.runId) throw model.codeError("VJE_RUN_REPLACED");
        if (current.status === "stopped") throw model.codeError("VJE_STOPPED");
        if (controller?.signal.aborted) throw model.codeError("VJE_STOPPED");
        await chrome.storage.local.set(values);
      } catch (error) { throw error?.code ? error : model.codeError("VJE_STORAGE_ERROR"); }
    };
    try {
      controller = new AbortController();
      await bootstrap;
      if (controller.signal.aborted) throw model.codeError("VJE_STOPPED");
      report = (await chrome.storage.local.get(REPORT))[REPORT];
      if (!report || report.runId !== batch.virtualRun.runId) throw model.codeError("VJE_RUN_MISMATCH");
      report.firstLoadMs = now() - performance.timeOrigin;
      report.status = "running";
      if (initialError) throw initialError;
      if (!activeStore || !initial || batch.currentIndex !== 0) throw model.codeError("VJE_INITIAL_CONTEXT_UNAVAILABLE");
      batch.virtualDocumentOrigin = performance.timeOrigin;
      await persist({ [BATCH]: batch, [REPORT]: report });
      const switcher = new JournalSwitcher();
      const periodCaptures = new Map();
      const initialSelections = JSON.stringify((await chrome.storage.local.get("meshHelperVirtualJournalPeriodSelection")).meshHelperVirtualJournalPeriodSelection);
      const checkSelection = async () => {
        const ownerBatch = (await chrome.storage.local.get(BATCH))[BATCH];
        if (ownerBatch?.virtualRun?.runId !== archive.runId) throw model.codeError("VJE_RUN_REPLACED");
        if (ownerBatch?.errorMessage?.includes("VJE_PERIOD_CHANGED")) throw model.codeError("VJE_PERIOD_CHANGED");
        if (JSON.stringify((await chrome.storage.local.get("meshHelperVirtualJournalPeriodSelection")).meshHelperVirtualJournalPeriodSelection) !== initialSelections) throw model.codeError("VJE_PERIOD_CHANGED");
      };
      activeStore.membershipRelevant = (context, kind, record) => {
        let selection;
        try { selection = resolvedSelection(context, batch); } catch { return true; }
        const dictionary = activeStore.shared.get("attestationPeriods:" + selection?.dictionaryId);
        const period = dictionary?.periods?.find(row => String(row.id) === String(selection?.periodId));
        const dateOf = globalThis.__MESH_PERIOD_ENGINE__.calendarDate;
        const from = dateOf(period?.begin_date), to = dateOf(period?.end_date);
        if (!from || !to || from > to) return true;
        let date;
        if (["marks","lessonComments"].includes(kind)) {
          const lessons = context.sources.schedule.data.filter(row => String(row.id) === String(record.schedule_lesson_id));
          if (lessons.length !== 1) return true;
          date = dateOf(lessons[0].date);
        } else date = dateOf(record.date);
        return !date || date >= from && date <= to;
      };
      const collector = new model.VirtualCollector({
        store: activeStore, activate,
        switcher: { select: (groupId, first, signal) => switcher.select(groupId, first, signal,
          batch.queue.find(item => String(item.id) === groupId)?.classLabel) },
        readiness: new model.DataReadinessController(activeStore),
        requiredFor: item => window.__MESH_HELPER_LESSON_COMMENTS__?.isPhysicalEducation(window.__MESH_HELPER_JOURNAL_META__?.().subject || item.subject || item.text) ? ["lessonComments"] : [],
        capture: async (item, sources, signal) => {
          await checkSelection();
          const context = activeStore.current;
          const key = "meshHelperVirtualJournalPeriodSelection";
          const selections = (await chrome.storage.local.get(key))[key];
          const selection = resolvedSelection(context, batch);
          await checkSelection();
          if (!selection?.dictionaryId || !selection?.periodId) throw model.codeError("VJE_PERIOD_UNKNOWN");
          const locked = JSON.stringify(selection);
          const periodRevision = periodUI.revision;
          const dictionary = activeStore.shared.get("attestationPeriods:" + selection.dictionaryId);
          if (!dictionary) throw model.codeError("VJE_PERIOD_DICTIONARY_UNAVAILABLE");
          let projected;
          try {
            projected = globalThis.__MESH_PERIOD_ENGINE__.projectVirtual({ selection, dictionary, sources, context,
              scope: { groupId:context.groupId, academicYearId:String(selection.academicYearId),
                session:context.runId, revision:context.operationId } });
          } catch (error) { throw model.codeError(error.code?.startsWith("VJE_") ? error.code : "VJE_" + (error.code || "PERIOD_INVALID")); }
          sources = projected.sources;
          window.__MESH_HELPER_VIRTUAL_VIEW__?.publish(context, sources);
          let comments;
          if (context.required.includes("lessonComments")) {
            const byStudent = {};
            for (const record of sources.lessonComments.data) {
              if (typeof record.comment !== "string") throw model.codeError("VJE_COMMENTS_UNAVAILABLE");
              if (!record.comment.trim()) continue;
              const groups = byStudent[String(record.student_id)] ||= [];
              const existing = groups.find(group => group.text === record.comment);
              if (existing) existing.count++; else groups.push({text:record.comment,count:1});
            }
            comments = {status:"partial",byStudent};
          }
          const fresh = resolvedSelection(context, batch);
          if (periodUI.revision !== periodRevision || JSON.stringify(fresh) !== locked) throw model.codeError("VJE_PERIOD_CHANGED");
          if (comments && comments.status !== "partial") throw model.codeError("VJE_COMMENTS_UNAVAILABLE");
          if (signal.aborted) throw model.codeError("VJE_STOPPED");
          periodCaptures.set(context.operationId, {sources,period:projected.period});
          return adapters.buildResult(item, sources, comments);
        },
        save: async (item, context, sources, result, index, signal) => {
          await checkSelection();
          const projection = periodCaptures.get(context.operationId);
          if (!projection) throw model.codeError("VJE_PERIOD_UNKNOWN");
          sources = projection.sources;
          const fresh = (await chrome.storage.local.get(BATCH))[BATCH];
          if (signal.aborted || fresh?.status !== "running" || fresh.virtualRun?.runId !== archive.runId) {
            throw model.codeError("VJE_STOPPED");
          }
          batch.results[item.id] = result;
          adapters.mergeProfiles(batch, sources.studentProfiles.data);
          batch.queue[index].status = "done";
          batch.currentIndex = index + 1;
          archive.operations.push({
            operationId: context.operationId, groupId: context.groupId, journalId: context.journalId,
            subjectId: context.subjectId, selectedPeriod: projection.period, sources, result,
          });
          archive.shared = Object.fromEntries(activeStore.shared);
          report.lateResponses = activeStore.lateResponses;
          report.mappingErrors = activeStore.mappingErrors;
          report.sourceDetails = activeStore.sourceDiagnostics();
          report.issues = activeStore.issues();
          await persist({ [BATCH]: batch, [RESULTS]: archive, [REPORT]: report });
        },
        exportFile: async () => {
          await checkSelection();
          batch.status = "done";
          await persist({ [BATCH]: batch });
          const exported = await adapters.exportFile(batch.exportKind);
          if (exported?.ok === false) throw model.codeError("VJE_EXPORT_UNAVAILABLE");
        },
      });
      await collector.run(batch.queue, { initial, signal: controller.signal, report });
      if (batch.virtualRun.retainPeriodCache) {
        const documentOrigin = performance.timeOrigin;
        const lastGroup = activeStore.current.groupId;
        replayFresh = true;
        replay = async () => {
          const periodKey = "meshHelperVirtualJournalPeriodSelection";
          const fresh = (await chrome.storage.local.get([BATCH, periodKey, ENABLED]));
          if (fresh[ENABLED] !== true || fresh[BATCH]?.virtualRun?.runId !== archive.runId || fresh[BATCH]?.status !== "done" ||
              performance.timeOrigin !== documentOrigin || routeId() !== lastGroup || !replayFresh) throw model.codeError("VJE_CACHE_STALE");
          const locked = JSON.stringify(fresh[periodKey]);
          const guard = async () => {
            if (!replayFresh || JSON.stringify((await chrome.storage.local.get(periodKey))[periodKey]) !== locked)
              throw model.codeError("VJE_PERIOD_CHANGED");
          };
          const next = structuredClone(fresh[BATCH]);
          const projectedOperations = [];
          for (const [index,item] of next.queue.entries()) {
            const context = [...activeStore.operations.values()].find(c => c.groupId === String(item.id));
            if (!context || context.status !== "sealed" || [...context.inFlight.values()].some(kind=>context.required.includes(kind))) throw model.codeError("VJE_DATA_INCOMPLETE");
            const selection = resolvedSelection(context, next);
            const dictionary = activeStore.shared.get("attestationPeriods:" + selection?.dictionaryId);
            if (!dictionary) throw model.codeError("VJE_PERIOD_DICTIONARY_UNAVAILABLE");
            const raw = Object.fromEntries(Object.entries(context.sources).map(([kind,source])=>[kind,{
              status:source.status,data:source.data,completenessMethod:source.completenessMethod
            }]));
            let projected;
            try {
              projected = globalThis.__MESH_PERIOD_ENGINE__.projectVirtual({selection,dictionary,sources:raw,context,
                scope:{groupId:context.groupId,academicYearId:String(selection.academicYearId),session:context.runId,revision:context.operationId}});
            } catch (error) { throw model.codeError(error.code?.startsWith("VJE_") ? error.code : "VJE_" + (error.code || "PERIOD_INVALID")); }
            const byStudent = {};
            if (context.required.includes("lessonComments")) for (const record of projected.data.lessonComments) {
              if (typeof record.comment !== "string") throw model.codeError("VJE_COMMENTS_UNAVAILABLE");
              if (!record.comment.trim()) continue;
              const groups = byStudent[String(record.student_id)] ||= [];
              const entry = groups.find(group=>group.text === record.comment);
              if (entry) entry.count++; else groups.push({text:record.comment,count:1});
            }
            const comments = context.required.includes("lessonComments") ? {status:"partial",byStudent} : undefined;
            next.results[item.id] = await adapters.buildResult(item,projected.sources,comments);
            projectedOperations.push({...archive.operations[index],sources:projected.sources,result:next.results[item.id],selectedPeriod:projected.period});
          }
          await guard();
          await chrome.storage.local.set({[BATCH]:next});
          await guard();
          const exported = await adapters.exportFile(next.exportKind);
          if (exported?.ok === false) throw model.codeError("VJE_EXPORT_UNAVAILABLE");
          await guard();
          archive.operations = projectedOperations;
          report.periodReexports = (report.periodReexports || 0) + 1;
          await chrome.storage.local.set({[RESULTS]:archive,[REPORT]:report});
          return {ok:true,runId:archive.runId};
        };
      }
      report.totalMs = now() - batch.virtualRun.startedAt;
      report.lateResponses = activeStore.lateResponses;
      report.mappingErrors = activeStore.mappingErrors;
      report.sourceDetails = activeStore.sourceDiagnostics();
      report.issues = activeStore.issues();
      await persist({ [REPORT]: report, [RESULTS]: archive });
      chrome.runtime.sendMessage({ source: "mesh-helper-background", type: "virtual-complete",
        runId: batch.virtualRun.runId }, () => {});
      return { ok: true, runId: report.runId };
    } catch (error) {
      const failure = initialError || error;
      const code = /^VJE_[A-Z_]+$/.test(failure?.code || "") ? failure.code : "VJE_INTERNAL_ERROR";
      const stored = (await chrome.storage.local.get(REPORT).catch(() => ({})))[REPORT];
      report = report || stored;
      if (report?.runId === batch.virtualRun.runId && stored?.runId === batch.virtualRun.runId) {
        report.status = code === "VJE_STOPPED" ? "stopped" : "error";
        if (!report.errors.includes(code)) report.errors.push(code);
        report.totalMs = now() - report.startedAt;
        report.lateResponses = activeStore?.lateResponses || 0;
        report.mappingErrors = activeStore?.mappingErrors || 0;
        report.sourceDetails = activeStore?.sourceDiagnostics() || {};
        report.primaryError = code;
        report.issues = (activeStore?.issues() || []).map(issue => ({ ...issue,
          role: failure?.deadline !== true && ["VJE_REQUESTS_PENDING", "VJE_MAPPING_DEPENDENCY_PENDING"].includes(issue.code)
            ? "interrupted-by-stop" : "blocker",
        }));
        for (const issue of report.issues) {
          if (issue.role === "blocker" && /^VJE_[A-Z_]+$/.test(issue.code) && !report.errors.includes(issue.code)) report.errors.push(issue.code);
        }
        if (code === "VJE_DOCUMENT_RELOADED") {
          report.documentLoads = Math.max(2, report.documentLoads);
          report.reloads = report.documentLoads - 1;
        }
        const lastRow = report.journals?.at(-1);
        if (lastRow && lastRow.status !== "saved") {
          lastRow.status = report.status;
          lastRow.sourceDetails = report.sourceDetails;
          lastRow.sources = Object.fromEntries(Object.entries(report.sourceDetails).map(([kind, source]) => [kind, source.status]));
          lastRow.profiles = report.sourceDetails.studentProfiles?.receivedRecords || 0;
          lastRow.marks = report.sourceDetails.marks?.receivedRecords || 0;
        }
        report.sources = activeStore?.current ? Object.fromEntries(Object.entries(activeStore.current.sources)
          .map(([kind, source]) => [kind, source.status])) : {};
        await chrome.storage.local.set({ [REPORT]: report }).catch(() => {});
      }
      const fresh = (await chrome.storage.local.get(BATCH).catch(() => ({})))[BATCH];
      if (fresh?.virtualRun?.runId === batch.virtualRun.runId) {
        fresh.status = code === "VJE_STOPPED" ? "stopped" : "error";
        fresh.errorMessage = "Virtual Journal Engine: " + code + ". Сбор остановлен, экспорт полного отчёта недоступен.";
        await chrome.storage.local.set({ [BATCH]: fresh }).catch(() => {});
      }
      console.warn("Virtual Journal Engine:", code);
      return { ok: false, code };
    } finally {
      if (activeStore?.current) {
        const context = activeStore.current;
        window.postMessage({ source: SOURCE, type: "context", version: 1, enabled: false,
          runId: context.runId, operationId: context.operationId, groupId: context.groupId }, location.origin);
      }
      controller = null;
      modeActive = false;
    }
  }
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[ENABLED]?.newValue === false) replayFresh = false;
    if (changes[BATCH]?.newValue?.errorMessage?.includes("VJE_PERIOD_CHANGED")) {
      replayFresh = false;
      if (activeStore && controller) { activeStore.failure = "VJE_PERIOD_CHANGED"; activeStore.changed(); }
    }
    if (changes.meshHelperVirtualJournalPeriodSelection && !controller && replay)
      replayPeriods().then(result => { if (!result.ok) console.warn("Virtual Journal Engine:", result.code); });
    if (changes.meshHelperVirtualJournalPeriodSelection && controller && activeStore) {
      activeStore.failure = "VJE_PERIOD_CHANGED";
      activeStore.changed();
    }
    if (changes[ENABLED]?.newValue === false || changes[BATCH]?.newValue?.status === "stopped"
        || (changes[BATCH] && !changes[BATCH].newValue)) {
      initialError = model.codeError("VJE_STOPPED");
      controller?.abort();
      modeActive = false;
      if (activeStore?.current) {
        const context = activeStore.current;
        window.postMessage({ source: SOURCE, type: "context", version: 1, enabled: false,
          runId: context.runId, operationId: context.operationId, groupId: context.groupId }, location.origin);
      }
    }
  });
  async function recordStop(batch) {
    if (!batch?.virtualRun) return;
    try {
      const report = (await chrome.storage.local.get(REPORT))[REPORT];
      if (report?.runId !== batch.virtualRun.runId || !["starting", "running"].includes(report.status)) return;
      report.status = "stopped";
      report.primaryError = "VJE_STOPPED";
      report.totalMs = now() - report.startedAt;
      if (!report.errors.includes("VJE_STOPPED")) report.errors.push("VJE_STOPPED");
      await chrome.storage.local.set({ [REPORT]: report });
    } catch { console.warn("Virtual Journal Engine:", "VJE_STOP_REPORT_STORAGE_ERROR"); }
  }
  window.__MESH_HELPER_VIRTUAL_ENGINE__ = {
    configure, run, recordStop, JournalSwitcher, replayPeriods,
    context: () => modeActive && activeStore?.current ? {
      runId: activeStore.current.runId, operationId: activeStore.current.operationId, groupId: activeStore.current.groupId,
    } : null,
    stop: () => controller?.abort(),
    async diagnostic(runId) {
      const report = (await chrome.storage.local.get(REPORT))[REPORT];
      if (typeof runId !== "string" || !report || report.runId !== runId) return { status: "unavailable" };
      return report;
    },
  };
})();

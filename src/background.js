importScripts("collector-performance.js", "virtual-journal-model.js");
const teacherPerformance = globalThis.__MESH_HELPER_PERFORMANCE__;

// ==========================================================
//  МЭШ – Помощник учителя
//  Background service worker (эксперимент)
//
//  Единственная задача: вести фоновую (неактивную) вкладку через
//  все журналы класса, чтобы не занимать текущую вкладку учителя.
//  Сама логика сбора данных (marks/attendances/schedule_items/
//  student_profiles) не меняется и не переезжает сюда — она
//  по-прежнему целиком в class-auto-loader.js. Этот файл только
//  открывает вкладку на первом журнале и переключает её на
//  следующий, когда content script сообщает, что закончил.
// ==========================================================

const DEFAULT_STORAGE_KEY = "meshHelperClassBatch";
const SOURCE = "mesh-helper-background";

function journalUrl(item, exportKind) {
  if (exportKind === "admin") {
    return `https://school.mos.ru/educationmanagement/manage/journals/group?targetGroupId=${item.id}&selectedGroupId=-10&selectedTeacherId=-10`;
  }
  return `https://school.mos.ru/teacher/study-process/journal/grade/${item.id}?logon_source=teacher_mentor_journals`;
}

async function getBatch(storageKey) {
  const data = await chrome.storage.local.get(storageKey);
  return data?.[storageKey] || null;
}

async function startBackgroundBatch(journals, exportKind, storageKey, appliedPeriod, selectionOwnerTabId, selectionMode = "calendar") {
  if (!Array.isArray(journals) || !journals.length) return;

  const key = storageKey || DEFAULT_STORAGE_KEY;
  const kind = exportKind === "subject" ? "subject" : exportKind === "admin" ? "admin" : "class";
  const batch = {
    status: "running",
    mode: "background",
    exportKind: kind,
    startedAt: Date.now(),
    queue: journals.map((journal) => ({ ...journal, status: "pending" })),
    currentIndex: 0,
    results: {}
  };
  if (key === DEFAULT_STORAGE_KEY && kind !== "admin" &&
      (await chrome.storage.local.get("meshHelperVirtualJournalEnabled")).meshHelperVirtualJournalEnabled === true) {
    const report = globalThis.__MESH_VIRTUAL_JOURNAL_MODEL__.newRun(journals.length);
    if (journals.length === 1 && appliedPeriod && String(appliedPeriod.groupId) === String(journals[0].id) && /^[1-9]\d*$/.test(String(appliedPeriod.periodId)))
      batch.appliedPeriod = {groupId:String(appliedPeriod.groupId),periodId:String(appliedPeriod.periodId),dictionaryId:String(appliedPeriod.dictionaryId || "")};
    batch.virtualRun = { periodMode: journals.length > 1 ? "calendar" : selectionMode, ...(batch.appliedPeriod ? {appliedPeriod:batch.appliedPeriod,selectionOwnerTabId} : {}), runId: report.runId, startedAt: report.startedAt, retainPeriodCache:
      (await chrome.storage.local.get("meshHelperVirtualJournalReusePeriodCache")).meshHelperVirtualJournalReusePeriodCache === true };
    await chrome.storage.local.set({ meshHelperVirtualJournalDiagnostic: report,
      meshHelperVirtualJournalResults: { runId: report.runId, operations: [] } });
  }
  if (key === DEFAULT_STORAGE_KEY && kind !== "admin" && !batch.virtualRun) {
    const runId = await teacherPerformance.begin(journals.length);
    if (runId) batch.performanceRunId = runId;
  }
  batch.collector = kind === "admin" ? "admin-navigation" : batch.virtualRun ? "virtual-journal" : "teacher-navigation";
  await chrome.storage.local.set({meshHelperLastCollector:{collector:batch.collector,startedAt:batch.startedAt,total:batch.queue.length}, [key]: batch });
  await teacherPerformance.navigation(batch, 0);
  const tab = await chrome.tabs.create({ url: journalUrl(journals[0], kind), active: false });
  const fresh = await getBatch(key);
  if (fresh && fresh.status === "running") {
    fresh.tabId = tab.id;
    await chrome.storage.local.set({ [key]: fresh });
  }
}

async function advanceBackgroundBatch(tabId, storageKey) {
  const key = storageKey || DEFAULT_STORAGE_KEY;
  const batch = await getBatch(key);
  if (!batch || batch.status !== "running" || batch.mode !== "background") return;

  if (batch.currentIndex >= batch.queue.length) {
    if (tabId) chrome.tabs.remove(tabId).catch(() => {});
    return;
  }

  const nextItem = batch.queue[batch.currentIndex];
  if (tabId && nextItem) await teacherPerformance.navigation(batch, batch.currentIndex);
  if (tabId && nextItem) chrome.tabs.update(tabId, { url: journalUrl(nextItem, batch.exportKind) }).catch(() => {});
}

async function stopBackgroundBatch(storageKey) {
  const key = storageKey || DEFAULT_STORAGE_KEY;
  const batch = await getBatch(key);
  if (key === DEFAULT_STORAGE_KEY) await teacherPerformance.stop(batch);
  if (batch?.tabId) chrome.tabs.remove(batch.tabId).catch(() => {});
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.source !== SOURCE) return undefined;

  if (message.type === "period-selection-changed") {
    getBatch(DEFAULT_STORAGE_KEY).then(async batch => {
      if (["running", "done"].includes(batch?.status) && batch.virtualRun?.appliedPeriod &&
          batch.virtualRun.selectionOwnerTabId === sender.tab?.id) {
        batch.status = "error"; batch.errorMessage = "Virtual Journal Engine: VJE_PERIOD_CHANGED";
        await chrome.storage.local.set({[DEFAULT_STORAGE_KEY]:batch});
      }
      sendResponse({ok:true});
    });
    return true;
  }
  if (message.type === "virtual-owner") {
    sendResponse({ tabId: sender.tab?.id ?? null });
    return;
  }
  if (message.type === "virtual-attach") {
    getBatch(DEFAULT_STORAGE_KEY).then(batch => {
      const ownedTab = batch?.mode === "background" ? batch.tabId : batch?.virtualOwnerTabId;
      sendResponse({
        ok: batch?.status === "running" && batch.virtualRun?.runId === message.runId && ownedTab === sender.tab?.id,
        pending: batch?.status === "running" && batch.virtualRun?.runId === message.runId && ownedTab == null,
      });
    });
    return true;
  }

  if (message.type === "virtual-complete") {
    getBatch(DEFAULT_STORAGE_KEY).then(batch => {
      if (batch?.virtualRun?.runId === message.runId && batch.status === "done" && batch.tabId === sender.tab?.id) {
        if (!batch.virtualRun.retainPeriodCache) chrome.tabs.remove(sender.tab.id).catch(() => {});
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === "start") {
    startBackgroundBatch(message.journals, message.exportKind, message.storageKey, message.appliedPeriod, sender.tab?.id, /\/journal\/grade\/\d+\/?$/.test(sender.tab?.url || "") ? "applied" : "calendar").then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "advance") {
    advanceBackgroundBatch(sender.tab?.id, message.storageKey).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "stop") {
    stopBackgroundBatch(message.storageKey).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "open-memo") {
    chrome.tabs.create({ url: chrome.runtime.getURL("src/memo.html") }).then(() => sendResponse({ ok: true }));
    return true;
  }

  return undefined;
});

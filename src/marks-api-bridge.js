// ==========================================================
//  МЭШ – Помощник учителя
//  Bridge: получает актуальные ответы API из page context.
//
//  ВАЖНО:
//  - ответы API теперь НАКАПЛИВАЮТСЯ, а не затирают друг друга;
//  - это критично для выгрузки «Мой класс» по нескольким предметам;
//  - текущая подсветка продолжает работать от window.__MESH_HELPER_MARKS__.
// ==========================================================

(() => {
  const SOURCE = "mesh-helper-marks-hook";
  const perf = window.__MESH_HELPER_PERFORMANCE__;

  if (window.__meshHelperBridgeInstalled) return;
  window.__meshHelperBridgeInstalled = true;

  const commentRequests = new Map();
  let commentSequence = 0;
  const isPhysicalEducation = (subject) => String(subject || "").trim().replace(/\s+/g, " ").toLocaleLowerCase("ru") === "физическая культура";
  function commentPageContext() {
    return location.pathname + location.search + "|" + [...new Set([...document.querySelectorAll(':is([data-test-id^="markCell-"],[data-test-component^="markCell-"])')].map((cell) => (cell.getAttribute("data-test-id") || cell.getAttribute("data-test-component"))))].sort().join("|");
  }
  // Only static codes cross the diagnostic boundary: no IDs, text, URLs or errors.
  const commentFailureCode = (code) => typeof code === "string" && /^C(?:0[1-9]|1[0-6])$/.test(code) ? code : null;
  function validateCommentSnapshot(snapshot) {
    if (snapshot?.status === "unavailable") return { status: "unavailable", reason: commentFailureCode(snapshot.reason) || "C12" };
    if (snapshot?.status !== "partial" || !snapshot.byStudent || typeof snapshot.byStudent !== "object" || Array.isArray(snapshot.byStudent)) return { status: "unavailable", reason: "C12" };
    const entries = Object.entries(snapshot.byStudent);
    if (entries.length > 2000) return { status: "unavailable", reason: "C12" };
    let size = 0;
    let count = 0;
    for (const [id, groups] of entries) {
      if (!/^\d+$/.test(id) || !Array.isArray(groups) || groups.length > 20000) return { status: "unavailable", reason: "C12" };
      for (const group of groups) {
        if (typeof group?.text !== "string" || !group.text.trim() || group.text.length > 10000 || !Number.isSafeInteger(group.count) || group.count < 1) return { status: "unavailable", reason: "C12" };
        size += group.text.length;
        count += group.count;
        if (size > 1000000 || count > 20000) return { status: "unavailable", reason: "C12" };
      }
    }
    return { status: "partial", byStudent: Object.fromEntries(entries.map(([id, groups]) => [id, groups.map(({ text, count }) => ({ text, count }))])) };
  }
  function formatLessonComments(snapshot, studentId) {
    const safe = validateCommentSnapshot(snapshot);
    if (safe.status !== "partial") {
      const reason = commentFailureCode(snapshot?.reason);
      return reason ? `Данные недоступны [${reason}]` : "Данные недоступны";
    }
    const groups = safe.byStudent[String(studentId)] || [];
    if (!groups.length) return "Не найдены в доступных данных";
    const text = groups.map((group) => `${group.count} — ${group.text}`).join("; ");
    return text.length <= 32000 ? text : text.slice(0, 31950) + "… (текст сокращён)";
  }
  window.__MESH_HELPER_LESSON_COMMENTS__ = Object.freeze({
    isPhysicalEducation,
    format: formatLessonComments,
    capture(subject, {lessonIds} = {}) {
      if (!isPhysicalEducation(subject)) return Promise.resolve(null);
      if (commentRequests.size >= 4) return Promise.resolve({ status: "unavailable", reason: "C13" });
      return new Promise((resolve) => {
        const requestId = `comments-${Date.now()}-${++commentSequence}`;
        const startedAt = perf?.now();
        const timer = setTimeout(() => {
          commentRequests.delete(requestId);
          perf?.span("comments_bridge", "comments", "timeout", startedAt);
          resolve({ status: "unavailable", reason: "C11" });
        }, 1500);
        commentRequests.set(requestId, { resolve, timer, context: commentPageContext(), startedAt, measure: perf?.active === true });
        window.postMessage({ source: SOURCE, type: "lesson-comments-request", version: 1, requestId, ...(lessonIds ? {lessonIds} : {}), subject: "физическая культура", ...(perf?.active ? { measure: true } : {}) }, location.origin);
      });
    }
  });

  function injectHook() {
    try {
      const script = document.createElement("script");
      script.src = chrome.runtime.getURL("src/marks-api-hook.js");
      script.dataset.meshHelper = "marks-hook";
      script.onload = () => script.remove();
      (document.head || document.documentElement).appendChild(script);
    } catch (error) {
      console.warn("[МЭШ помощник][bridge] inject error", error);
    }
  }

  // Independent of the optional VJE. Only the current route's explicitly scoped
  // attendance requests may delay the old teacher collector.
  let attendanceStore = null;
  window.__MESH_HELPER_ATTENDANCE_PROGRESS__ = Object.freeze({ state(groupId) {
    const context = attendanceStore?.current;
    if (!context || context.groupId !== String(groupId)) return { observed: false };
    const source = context.sources.attendances;
    return { observed: true, complete: ["empty", "nonempty"].includes(source.status),
      status: source.status, pending: [...context.inFlight.values()].filter(kind => kind === "attendances").length,
      code: source.error || (context.fatal === "VJE_ACCESS_DENIED" ? context.fatal : null) };
  }, capture(groupId) {
    const state = this.state(groupId);
    return state.complete && !state.code ? structuredClone(attendanceStore.current.sources.attendances.data) : null;
  } });
  window.addEventListener("message", event => {
    const p = event.data, model = window.__MESH_VIRTUAL_JOURNAL_MODEL__;
    if (!model || event.source !== window || event.origin !== location.origin || p?.source !== "mesh-helper-attendance" || p.version !== 1 ||
        !["request-start", "response"].includes(p.type) || p.kind !== "attendances" || typeof p.runId !== "string" || p.runId.length > 100 ||
        typeof p.operationId !== "string" || typeof p.requestId !== "string" || p.requestId.length > 150) return;
    const groupId = location.pathname.match(/\/journal\/grade\/(\d+)\/?$/)?.[1];
    if (!groupId || p.groupId !== groupId || p.scope?.groupIds?.length !== 1 || p.scope.groupIds[0] !== groupId) return;
    if (p.type === "request-start" && (!attendanceStore || attendanceStore.runId !== p.runId || attendanceStore.current.groupId !== groupId)) {
      attendanceStore = new model.IsolatedJournalStore(p.runId);
      const context = attendanceStore.begin(groupId);
      attendanceStore.operations.delete(context.operationId); context.operationId = p.operationId;
      attendanceStore.operations.set(context.operationId, context);
    }
    if (!attendanceStore || attendanceStore.current.operationId !== p.operationId) return;
    if (p.type === "request-start") attendanceStore.start(p); else attendanceStore.accept(p);
    window.dispatchEvent(new CustomEvent("mesh-helper-attendance-progress"));
  });

  function deepFindArray(payload, names = []) {
    const seen = new Set();
    const queue = [payload];

    while (queue.length) {
      const item = queue.shift();
      if (!item || typeof item !== "object" || seen.has(item)) continue;
      seen.add(item);

      if (Array.isArray(item)) return item;

      for (const name of names) {
        if (Array.isArray(item?.[name])) return item[name];
      }

      Object.values(item).forEach((value) => {
        if (value && typeof value === "object") queue.push(value);
      });
    }

    return [];
  }

  function extractList(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    if (Array.isArray(payload?.items)) return payload.items;
    if (Array.isArray(payload?.marks)) return payload.marks;
    if (Array.isArray(payload?.groups)) return payload.groups;
    if (Array.isArray(payload?.student_profiles)) return payload.student_profiles;
    if (Array.isArray(payload?.studentProfiles)) return payload.studentProfiles;
    if (Array.isArray(payload?.response)) return payload.response;
    if (Array.isArray(payload?.payload)) return payload.payload;
    if (Array.isArray(payload?.result)) return payload.result;
    if (Array.isArray(payload?.data?.items)) return payload.data.items;
    if (Array.isArray(payload?.data?.groups)) return payload.data.groups;
    if (Array.isArray(payload?.data?.marks)) return payload.data.marks;
    if (Array.isArray(payload?.data?.student_profiles)) return payload.data.student_profiles;
    if (Array.isArray(payload?.payload?.items)) return payload.payload.items;
    if (Array.isArray(payload?.payload?.groups)) return payload.payload.groups;
    if (Array.isArray(payload?.payload?.marks)) return payload.payload.marks;
    if (Array.isArray(payload?.response?.items)) return payload.response.items;
    if (Array.isArray(payload?.response?.groups)) return payload.response.groups;
    if (Array.isArray(payload?.response?.marks)) return payload.response.marks;
    if (Array.isArray(payload?.result?.items)) return payload.result.items;
    if (Array.isArray(payload?.result?.groups)) return payload.result.groups;
    if (Array.isArray(payload?.result?.marks)) return payload.result.marks;
    return deepFindArray(payload, ["items", "data", "result", "payload", "response", "marks", "groups", "student_profiles", "studentProfiles"]);
  }

  function extractMarks(payload) {
    return extractList(payload);
  }

  function ensureApiStore() {
    if (!window.__MESH_HELPER_API__) {
      window.__MESH_HELPER_API__ = {
        loadedAt: null,
        groups: [],
        studentProfiles: [],
        averageMarks: [],
        finalMarks: [],
        periods: [],
        marks: [],
        attendances: [],
        schedule: [],
        homeworks: [],
        homeworkAbsences: [],
        medicalRecommendations: [],
        raw: {},
        urls: {},
        debug: {}
      };
    }
    ["groups", "studentProfiles", "averageMarks", "finalMarks", "periods", "marks", "attendances", "schedule", "homeworks", "homeworkAbsences", "medicalRecommendations"].forEach((key) => {
      if (!Array.isArray(window.__MESH_HELPER_API__[key])) window.__MESH_HELPER_API__[key] = [];
    });
    if (!window.__MESH_HELPER_API__.debug) window.__MESH_HELPER_API__.debug = {};
    return window.__MESH_HELPER_API__;
  }

  function apiKindFromUrl(url) {
    const value = String(url || "").toLowerCase();
    if (value.includes("/groups")) return "groups";
    if (value.includes("/student_profiles")) return "studentProfiles";
    if (value.includes("/average_marks_overall") || value.includes("/average_marks_theme_overall")) return "averageMarks";
    if (value.includes("/final_marks")) return "finalMarks";
    if (value.includes("/attestation_periods_schedules") || value.includes("/attestation_periods_schedule")) return "periods";
    if (value.includes("/attendances")) return "attendances";
    if (value.includes("/schedule_items")) return "schedule";
    if (value.includes("/homework_absences")) return "homeworkAbsences";
    if (value.includes("/homeworks")) return "homeworks";
    if (value.includes("/emias_medical_recommendations")) return "medicalRecommendations";
    if (value.includes("/marks")) return "marks";
    return "raw";
  }

  function firstId(...values) {
    for (const value of values) {
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return "";
  }

  function stableKey(item, index, prefix) {
    const isAverage = String(prefix || "").includes("averageMarks");
    if (isAverage) {
      return String([
        "avg",
        firstId(item?.student_profile, item?.student_profile_id, item?.studentProfileId, item?.profile_id, item?.student?.id, item?.student_profile?.id, item?.id),
        firstId(item?.subject_id, item?.subjectId, item?.subject?.id),
        firstId(item?.group_id, item?.groupId, item?.journal_id, item?.journalId, item?.education_group_id, item?.educationGroupId),
        item?.period_id || item?.periodId || item?.attestation_period_id || item?.attestationPeriodId || "period",
        index
      ].join(":"));
    }

    return String(
      item?.id || item?.mark_id || item?.markId ||
      item?.student_profile_id || item?.studentProfileId ||
      item?.profile_id || item?.profileId ||
      item?.student_id || item?.studentId ||
      item?.person_id || item?.personId ||
      item?.journal_id || item?.journalId || item?.group_id || item?.groupId || item?.education_group_id || item?.educationGroupId ||
      item?.student_profile?.id || item?.studentProfile?.id || item?.student?.id || item?.person?.id || item?.profile?.id ||
      `${prefix}-${index}`
    );
  }

  function isSyntheticProfile(item) {
    return item?.source === "groups.student_ids" || /^Ученик\s+\d+$/i.test(String(item?.name || ""));
  }

  function mergeList(oldList, newList, kind) {
    const map = new Map();
    (Array.isArray(oldList) ? oldList : []).forEach((item, index) => {
      map.set(stableKey(item, index, `old-${kind}`), item);
    });
    (Array.isArray(newList) ? newList : []).forEach((item, index) => {
      const key = stableKey(item, index, `new-${kind}`);
      const old = map.get(key);
      if (old && kind === "studentProfiles" && isSyntheticProfile(old) && !isSyntheticProfile(item)) {
        map.set(key, item);
      } else if (old && typeof old === "object" && typeof item === "object") {
        map.set(key, { ...old, ...item });
      } else {
        map.set(key, item);
      }
    });
    return [...map.values()];
  }

  function storeApiResponse(url, payload, meta, diagnosticPayload = payload) {
    const startedAt = perf?.now();
    const store = ensureApiStore();
    const kind = apiKindFromUrl(url);
    const list = extractList(payload);
    const key = `${kind}:${String(url || "")}`;

    store.loadedAt = Date.now();
    store.raw[key] = payload;
    store.urls[kind] = String(url || "");
    store.debug[key] = { kind, count: list.length, at: meta?.at || Date.now() };

    if (kind !== "raw" && Array.isArray(list)) {
      store[kind] = mergeList(store[kind], list, kind);
    }

    perf?.response(kind, diagnosticPayload, list.length, startedAt);
    window.dispatchEvent(new CustomEvent("mesh-helper-api-updated", {
      detail: {
        kind,
        count: Array.isArray(store[kind]) ? store[kind].length : 0,
        added: list.length,
        url: String(url || ""),
        at: meta?.at || Date.now()
      }
    }));
  }

  function buildStats(marks) {
    const stats = {};

    marks.forEach((mark) => {
      const studentId = Number(mark?.student_profile_id || mark?.studentProfileId || mark?.student?.id || mark?.student_profile?.id);
      if (!studentId) return;

      if (!stats[studentId]) {
        stats[studentId] = { total: 0, hidden: 0, dates: {} };
      }

      const value = String(mark?.name || mark?.value || mark?.mark || "").trim();
      const date = String(mark?.date || mark?.lesson_date || mark?.mark_date || "").trim();

      if (/^[1-5]$/.test(value)) {
        stats[studentId].total += 1;
        if (date) {
          stats[studentId].dates[date] = (stats[studentId].dates[date] || 0) + 1;
          if (stats[studentId].dates[date] > 1) stats[studentId].hidden += 1;
        }
      }
    });

    return stats;
  }

  function publishMarks(marks, meta, diagnosticPayload = marks) {
    storeApiResponse(meta?.url, marks, meta, diagnosticPayload);
    const store = ensureApiStore();
    const allMarks = Array.isArray(store.marks) && store.marks.length ? store.marks : marks;
    const stats = buildStats(allMarks);

    window.__MESH_HELPER_MARKS__ = {
      loadedAt: Date.now(),
      count: allMarks.length,
      stats,
      marks: allMarks,
      meta: meta || {}
    };

    window.dispatchEvent(new CustomEvent("mesh-helper-marks-updated", {
      detail: { count: allMarks.length, students: Object.keys(stats).length }
    }));

    console.log("[МЭШ помощник][bridge] marks обновлены:", allMarks.length, "учеников:", Object.keys(stats).length);
  }

  let virtualViewOperation = null;
  window.__MESH_HELPER_VIRTUAL_VIEW__ = {
    reset(operationId) {
      if (virtualViewOperation === operationId) return;
      virtualViewOperation = operationId;
      delete window.__MESH_HELPER_API__;
      delete window.__MESH_HELPER_MARKS_DEBUG__;
      window.__MESH_HELPER_MARKS__ = { marks: [], stats: {}, count: 0, loadedAt: null };
      ensureApiStore();
    },
    publish(context, sources) {
      if (window.__MESH_HELPER_VIRTUAL_ENGINE__?.context()?.operationId !== context.operationId) return;
      this.reset(context.operationId);
      const store = ensureApiStore();
      for (const [kind, source] of Object.entries(sources)) {
        if (Array.isArray(store[kind]) && ["empty", "nonempty"].includes(source.status)) store[kind] = source.data;
      }
      publishMarks(sources.marks.data, { url: "/api/ej/core/teacher/v1/marks", virtual: true });
    },
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== SOURCE) return;

    if (data.type === "lesson-comments-response") {
      if (event.origin !== location.origin || data.version !== 1 || typeof data.requestId !== "string") return;
      const request = commentRequests.get(data.requestId);
      if (!request) return;
      commentRequests.delete(data.requestId);
      clearTimeout(request.timer);
      const snapshot = request.context === commentPageContext() ? validateCommentSnapshot(data.snapshot) : { status: "unavailable", reason: "C10" };
      if (request.measure) {
        const timing = data.timing;
        if (Number.isFinite(timing?.startAt) && Number.isFinite(timing?.endAt)
            && timing.startAt >= request.startedAt - 5 && timing.endAt >= timing.startAt && timing.endAt <= perf.now() + 5) {
          perf.interval("comments_read", "comments", snapshot.status === "partial" ? "partial" : "unavailable",
            timing.startAt, timing.endAt);
        }
        perf.span("comments_bridge", "comments", snapshot.status === "partial" ? "partial" : "unavailable", request.startedAt);
      }
      request.resolve(snapshot);
      return;
    }

    if (["marks-response", "api-response", "marks-mutated"].includes(data.type)) {
      const current = window.__MESH_HELPER_VIRTUAL_ENGINE__?.context();
      if (current) window.__MESH_HELPER_VIRTUAL_VIEW__.reset(current.operationId);
      const tag = data.virtual;
      if (current || tag) {
        if (!current || !tag || tag.runId !== current.runId || tag.operationId !== current.operationId
            || !Array.isArray(tag.groupIds) || tag.groupIds.length !== 1 || String(tag.groupIds[0]) !== current.groupId) return;
      }
    }

    if (data.type === "marks-response") publishMarks(extractMarks(data.payload), { url: data.url, at: data.at }, data.payload);
    if (data.type === "api-response") storeApiResponse(data.url, data.payload, { url: data.url, at: data.at });
    if (data.type === "marks-mutated") {
      console.log("[МЭШ помощник][bridge] изменение marks, жду refresh", data.url);
      setTimeout(() => window.dispatchEvent(new CustomEvent("mesh-helper-marks-mutation", { detail: data })), 250);
    }
  });

  injectHook();
})();
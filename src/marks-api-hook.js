(() => {
  const SOURCE = "mesh-helper-marks-hook";
  const MARKS_LIST_PART = "/api/ej/core/teacher/v1/marks?";
  const MARKS_ANY_PART = "/api/ej/core/teacher/v1/marks";
  const EXTRA_PARTS = [
    "/groups",
    "/student_profiles",
    "/average_marks_overall",
    "/average_marks_theme_overall",
    "/attestation_periods_schedules",
    "/attestation_periods_schedule",
    "/final_marks",
    "/attendances",
    "/schedule_items",
    "/homeworks",
    "/homework_absences",
    "/emias_medical_recommendations"
  ];

  if (window.__meshHelperMarksHookInstalled) return;
  window.__meshHelperMarksHookInstalled = true;

  // Read only the observed Redux slice, anchored in current journal cells.
  // No dispatch/subscribe, fetch, hover, generic API storage or logging.
  const commentContexts = new WeakMap();
  function commentContext() {
    const allCells = [...document.querySelectorAll(':is([data-test-id^="markCell-"],[data-test-component^="markCell-"])')];
    if (!allCells.length || allCells.length > 20000) return null;
    const allKeys = allCells.map((cell) => (cell.getAttribute("data-test-id") || cell.getAttribute("data-test-component")));
    const supported = /^markCell-\d+_\d+_\d+$/;
    // Unknown keys are never interpreted as valid cells. If their known prefix
    // overlaps a supported pair, exclude that pair too rather than guessing a form.
    const uncertainPairs = new Set();
    allKeys.forEach((key) => {
      if (supported.test(key)) return;
      const pair = /^markCell-(\d+_\d+)_/.exec(key);
      if (pair) uncertainPairs.add(pair[1]);
    });
    const cells = [];
    const keys = [];
    allKeys.forEach((key, index) => {
      if (!supported.test(key)) return;
      const pair = /^markCell-(\d+_\d+)_/.exec(key)[1];
      if (uncertainPairs.has(pair)) return;
      cells.push(allCells[index]);
      keys.push(key);
    });
    if (!cells.length) return null;
    // Include excluded keys in the fingerprint, just as the isolated bridge does.
    return { cells, keys, token: location.pathname + location.search + "|" + [...new Set(allKeys)].sort().join("|") };
  }

  function readLessonComments(lessonIds) {
    const unavailable = (reason) => ({ status: "unavailable", reason });
    try {
      if (lessonIds !== undefined && (!Array.isArray(lessonIds) || lessonIds.length > 20000 || lessonIds.some(id => !/^[1-9]\d*$/.test(String(id))))) return unavailable("C12");
      const allowedLessons = lessonIds === undefined ? null : new Set(lessonIds.map(String));
      const context = commentContext();
      if (!context) return unavailable("C01");
      const pairs = new Map();
      const stores = new Set();
      for (let i = 0; i < context.cells.length; i += 1) {
        const match = context.keys[i].match(/^markCell-(\d+)_(\d+)_(\d+)$/);
        const pair = `${match[1]}_${match[2]}`;
        if (pairs.has(pair) && pairs.get(pair) !== match[3]) return unavailable("C02");
        pairs.set(pair, match[3]);
        const cell = context.cells[i];
        const fiberKeys = Object.getOwnPropertyNames(cell).filter((key) => key.startsWith("__reactFiber$"));
        if (fiberKeys.length !== 1) return unavailable("C03");
        let fiber = cell[fiberKeys[0]];
        let foundStore = false;
        const visited = new Set();
        for (let depth = 0; fiber && depth < 150 && !visited.has(fiber); depth += 1) {
          visited.add(fiber);
          const store = fiber.memoizedProps?.value?.store;
          if (typeof store?.getState === "function") { stores.add(store); foundStore = true; break; }
          fiber = fiber.return;
        }
        if (!foundStore) return unavailable("C04");
      }
      if (stores.size !== 1) return unavailable("C05");
      const store = [...stores][0];
      const slice = store.getState()?.JR_GradeJournal?.journal?.lessonComments;
      if (!Array.isArray(slice?.apiData)) return unavailable("C06");
      if (slice.apiData.length > 20000) return unavailable("C09");
      if (slice.apiError != null) return unavailable("C15");
      if (typeof slice.apiStatus !== "string") return unavailable("C16");
      const previous = commentContexts.get(store);
      if (previous && previous.token !== context.token && previous.data === slice.apiData) return unavailable("C07");
      commentContexts.set(store, { token: context.token, data: slice.apiData });
      const grouped = new Map();
      let totalText = 0;
      for (const record of slice.apiData) {
        if (!Number.isSafeInteger(record?.student_id) || !Number.isSafeInteger(record?.schedule_lesson_id) || typeof record?.comment !== "string") return unavailable("C08");
        if (!pairs.has(`${record.student_id}_${record.schedule_lesson_id}`) || !record.comment.trim() ||
            allowedLessons && !allowedLessons.has(String(record.schedule_lesson_id))) continue;
        totalText += record.comment.length;
        if (record.comment.length > 10000 || totalText > 1000000) return unavailable("C09");
        const id = String(record.student_id);
        if (!grouped.has(id)) grouped.set(id, new Map());
        const texts = grouped.get(id);
        texts.set(record.comment, (texts.get(record.comment) || 0) + 1);
      }
      if (commentContext()?.token !== context.token) return unavailable("C10");
      const byStudent = Object.fromEntries([...grouped].map(([id, texts]) => [id, [...texts].map(([text, count]) => ({ text, count }))]));
      // The observed cache is not proof of period coverage or server freshness.
      return { status: "partial", byStudent };
    } catch (error) { return unavailable("C14"); }
  }

  window.addEventListener("message", (event) => {
    if (handleVirtualContext(event)) return;
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.source !== SOURCE || data.type !== "lesson-comments-request" || data.version !== 1 || typeof data.requestId !== "string" || data.requestId.length > 100 || data.subject !== "физическая культура") return;
    const startAt = data.measure === true ? performance.timeOrigin + performance.now() : null;
    const snapshot = readLessonComments(data.lessonIds);
    const timing = startAt === null ? {} : { timing: { startAt, endAt: performance.timeOrigin + performance.now() } };
    window.postMessage({ source: SOURCE, type: "lesson-comments-response", version: 1, requestId: data.requestId, snapshot, ...timing }, location.origin);
  });

  let virtualContext = null;
  let virtualRequestSequence = 0;
  function handleVirtualContext(event) {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.source !== "mesh-helper-vje"
        || data.type !== "context" || data.version !== 1 || typeof data.operationId !== "string"
        || !/^[a-zA-Z0-9.-]{1,120}$/.test(data.operationId) || typeof data.runId !== "string"
        || !/^[a-zA-Z0-9-]{1,80}$/.test(data.runId) || !/^[1-9]\d*$/.test(data.groupId)) return;
    virtualContext = data.enabled === true ? {
      runId: data.runId, operationId: data.operationId, groupId: data.groupId,
    } : null;
    window.postMessage({ source: "mesh-helper-vje", type: "context-ready", version: 1,
      runId: data.runId, operationId: data.operationId }, location.origin);
    return true;
  }

  function virtualRequest(urlText, method, context = virtualContext) {
    if (!context || method !== "GET") return null;
    try {
      const url = new URL(urlText, location.origin);
      if (url.origin !== location.origin) return null;
      const core = "/api/ej/core/teacher/v1/";
      const plan = "/api/ej/plan/teacher/v1/";
      const paths = {
        [core + "marks"]: "marks", [core + "student_profiles"]: "studentProfiles",
        [core + "attendances"]: "attendances", [plan + "schedule_items"]: "schedule",
        [core + "emias_medical_recommendations"]: "medicalRecommendations",
        [core + "student_profiles/physical_medical_groups"]: "physicalMedicalGroups",
        [core + "homeworks"]: "homeworks", [core + "homework_absences"]: "homeworkAbsences",
        [core + "lesson_comments"]: "lessonComments", [core + "average_marks_overall"]: "averageMarks",
      };
      const dictionary = url.pathname.startsWith(core) ? url.pathname.match(/\/(attestation_periods_schedules|periods_schedules)\/(\d+)$/) : null;
      const kind = paths[url.pathname] || (dictionary?.[1] === "periods_schedules" ? "periods" :
        dictionary ? "attestationPeriods" : null);
      if (!kind) return null;
      const groups = ["group_ids", "group_id", "group_id_list"]
        .flatMap(key => url.searchParams.getAll(key)).flatMap(value => value.split(","));
      if (groups.some(value => !/^[1-9]\d*$/.test(value)) || groups.length > 1000) return null;
      const positive = key => {
        const value = url.searchParams.get(key);
        return value === null ? null : /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : -1;
      };
      const ids = key => url.searchParams.getAll(key).flatMap(value => value.split(","));
      const date = value => {
        if (typeof value !== "string") return null;
        const parts = value.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
        const iso = parts ? parts[3] + "-" + parts[2].padStart(2, "0") + "-" + parts[1].padStart(2, "0") : value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
        const [year, month, day] = iso.split("-").map(Number);
        const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] ? iso : null;
      };
      const medical = kind === "medicalRecommendations";
      const fromKeys = ["lesson_date_from", "start_at", "from", ...(medical ? ["start_date"] : [])];
      const toKeys = ["lesson_date_to", "stop_at", "to", ...(medical ? ["end_date"] : [])];
      const fromDates = fromKeys.flatMap(key => url.searchParams.getAll(key)).map(date);
      const toDates = toKeys.flatMap(key => url.searchParams.getAll(key)).map(date);
      const from = fromDates[0] ?? null, to = toDates[0] ?? null;
      const dateIssue = [...fromDates, ...toDates].some(value => value === null) ? "INVALID_DATE_PARAMETERS" :
        new Set(fromDates).size > 1 || new Set(toDates).size > 1 || from && to && from > to ? "CONFLICTING_DATE_PARAMETERS" :
        medical && (fromDates.length > 0 || toDates.length > 0) && (!from || !to) ? "INCOMPLETE_DATE_PARAMETERS" : null;
      const dateKeys = new Set([...fromKeys, ...toKeys]);
      const filterKeys = ["academic_year_id", "class_level_id", "class_unit_ids", "subject_id",
        "lesson_date_from", "lesson_date_to", "with_non_numeric_entries", "with_final_marks",
        "with_groups", "with_deleted", "with_transferred", "with_home_based_periods", "with_archived_groups",
        "with_group_class_subject_info", "with_course_calendar_info", "with_lesson_info", "with_rooms_info",
        "with_availability_info", "with_entries", "begin_date", "end_date", "ids",
        "student_profile_ids", "schedule_lesson_ids", "start_at", "stop_at", "from", "to", ...(medical ? ["start_date"] : [])];
      const knownParameters = new Set([...filterKeys, "group_ids", "group_id", "group_id_list", "page", "per_page"]);
      const unknownNames = [...new Set([...url.searchParams.keys()].filter(key => !knownParameters.has(key)))];
      const unrecognizedParameters = unknownNames.length > 0;
      const unrecognizedParameterNames = [...new Set(unknownNames.slice(0, 20)
        .map(name => /^[a-z][a-z0-9_]{0,61}(?:\[\])?$/i.test(name) ? name : "unsupported_name"))];
      const filters = Object.fromEntries(filterKeys.filter(key => url.searchParams.has(key))
        .map(key => [key, url.searchParams.getAll(key).map(value => dateKeys.has(key) ? date(value) : value)]));
      return {
        ...context, requestId: context.operationId + "." + (++virtualRequestSequence),
        kind, startedAt: performance.timeOrigin + performance.now(), scope: { groupIds: [...new Set(groups)], subjectId: url.searchParams.get("subject_id"),
          page: positive("page"), perPage: positive("per_page"), dictionaryId: dictionary?.[2] || null,
          filters, unrecognizedParameters, unrecognizedParameterNames, unknownParametersTruncated: unknownNames.length > 20,
          lessonIds: ids("schedule_lesson_ids"), studentIds: ids("student_profile_ids"), dateFrom: from, dateTo: to, dateIssue },
      };
    } catch { return null; }
  }

  // Passive legacy collector guard. Captures scope at request start, never credentials.
  function attendanceRequest(urlText, method) {
    try {
      const target = new URL(urlText, location.origin);
      if (target.origin !== location.origin || target.pathname !== "/api/ej/core/teacher/v1/attendances") return null;
      const groupId = location.pathname.match(/\/journal\/grade\/(\d+)\/?$/)?.[1];
      if (!groupId) return null;
      const runId = "attendance." + performance.timeOrigin;
      const request = virtualRequest(urlText, method, { runId, operationId: runId + "." + groupId, groupId });
      return request?.scope.groupIds.length === 1 && request.scope.groupIds[0] === groupId ? request : null;
    } catch { return null; }
  }
  function postAttendance(request, type, fields = {}) {
    if (request == null) return;
    window.postMessage({ source: "mesh-helper-attendance", type, version: 1, ...request, ...fields }, location.origin);
  }

  function readPaginationHeaders(get) {
    const names = { pages: "pages", pageSize: "pagesize", totalEntries: "x-pagination-total-entries", totalCount: "x-total-count",
      totalEntriesPlain: "total-entries", page: "page", perPage: "per-page" };
    const pagination = { headers: {}, invalidHeaders: [] };
    for (const [key, name] of Object.entries(names)) {
      let raw;
      try { raw = get(name); }
      catch { pagination.invalidHeaders.push(key); }
      pagination.headers[key] = raw != null;
      const value = typeof raw === "string" ? raw.trim() : null;
      pagination[key] = value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
      if (raw != null && pagination[key] === null) pagination.invalidHeaders.push(key);
    }
    return pagination;
  }

  function postVirtual(request, status, payload, parsed, pagination = null) {
    if (!request) return;
    window.postMessage({ source: "mesh-helper-vje", type: "response", version: 1,
      ...request, status, payload, parsed, pagination,
      total: pagination?.totalEntriesPlain ?? pagination?.totalEntries ?? pagination?.totalCount ?? null }, location.origin);
  }

  function normalizeUrl(input) {
    try {
      if (typeof input === "string") return input;
      if (input?.url) return String(input.url);
    } catch (error) {}
    return "";
  }

  function isMarksListUrl(url) {
    return String(url || "").includes(MARKS_LIST_PART) || /(^|\/)marks\?/.test(String(url || ""));
  }

  function isAnyMarksUrl(url) {
    return String(url || "").includes(MARKS_ANY_PART) || /(^|\/)marks(\?|$)/.test(String(url || ""));
  }

  function isExtraApiUrl(url) {
    const value = String(url || "");
    return EXTRA_PARTS.some((part) => value.includes(part));
  }

  function isTargetUrl(url) {
    return isAnyMarksUrl(url) || isExtraApiUrl(url);
  }

  function extractMarks(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    if (Array.isArray(payload?.items)) return payload.items;
    if (Array.isArray(payload?.marks)) return payload.marks;
    if (Array.isArray(payload?.response)) return payload.response;
    if (Array.isArray(payload?.data?.items)) return payload.data.items;
    if (Array.isArray(payload?.payload?.items)) return payload.payload.items;
    if (Array.isArray(payload?.response?.items)) return payload.response.items;
    if (Array.isArray(payload?.result?.items)) return payload.result.items;
    return [];
  }

  function saveDebugMarks(url, payload) {
    try {
      const marks = extractMarks(payload);
      if (!marks.length) return;
      window.__MESH_HELPER_MARKS_DEBUG__ = {
        loadedAt: Date.now(),
        url: String(url || ""),
        count: marks.length,
        marks,
        byStudent(studentProfileId) {
          const id = Number(studentProfileId);
          return this.marks.filter((mark) => Number(mark?.student_profile_id) === id);
        }
      };
    } catch (error) {}
  }

  function post(type, url, payload, request = null) {
    try {
      window.postMessage({ source: SOURCE, type, url: String(url || ""), payload, at: Date.now(),
        ...(request ? { virtual: { runId: request.runId, operationId: request.operationId, groupIds: request.scope.groupIds } } : {}) }, window.location.origin);
    } catch (error) {}
  }

  function postMarks(url, payload, request = null) {
    if (!request) saveDebugMarks(url, payload);
    post("marks-response", url, payload, request);
    post("api-response", url, payload, request);
  }

  function postMutation(url, payload) {
    post("marks-mutated", url, payload || {});
  }

  let periodSequence = 0;
  function periodRequest(urlText, method) {
    try {
      const url = new URL(urlText, location.origin);
      const group = location.pathname.match(/\/journal\/grade\/(\d+)\/?$/)?.[1];
      const groups = [...url.searchParams.getAll("group_ids"), ...url.searchParams.getAll("group_id")].flatMap(v => v.split(","));
      const dictionaryId = url.pathname.match(/\/attestation_periods_schedules\/(\d+)$/)?.[1];
      if (method !== "GET" || url.origin !== location.origin || !isTargetUrl(urlText) || !group || !dictionaryId && !groups.includes(group)) return null;
      const meta = {id:++periodSequence, group, dictionaryId, marks:isMarksListUrl(urlText)};
      window.postMessage({source:"mesh-helper-period-ui",type:"start",...meta},location.origin);
      return meta;
    } catch { return null; }
  }
  function periodFinished(meta, success, payload) {
    const dictionary = success && meta?.dictionaryId && String(payload?.id) === meta.dictionaryId && Array.isArray(payload?.periods) ?
      {id:payload.id,periods:payload.periods.map(row=>({id:row.id,begin_date:row.begin_date,end_date:row.end_date,deleted_at:row.deleted_at}))} : null;
    if (meta) window.postMessage({source:"mesh-helper-period-ui",type:"end",...meta,success,...(dictionary ? {dictionary} : {})},location.origin);
  }
  function readJsonSafely(response, url, kind, request = null, attendance = null, period = null) {
    try {
      if (!response || response.status >= 400) {
        periodFinished(period, false);
        postVirtual(request, response?.status || 0, null, false);
        postAttendance(attendance, "response", { status: response?.status || 0, parsed: false });
        return;
      }
      const pagination = request || attendance ? readPaginationHeaders(name => response.headers?.get?.(name)) : null;
      response.clone().json().then(payload => {
        periodFinished(period, true, payload);
        postVirtual(request, response.status, payload, true, pagination);
        postAttendance(attendance, "response", { status: response.status, payload, parsed: true, pagination });
        if (kind === "marks") postMarks(url, payload, request);
        else if (kind === "api") post("api-response", url, payload, request);
        else if (kind === "mutation") postMutation(url, payload);
      }).catch(() => { periodFinished(period, false); postVirtual(request, response.status, null, false, pagination); postAttendance(attendance, "response", { status: response.status, parsed: false, pagination }); });
    } catch { periodFinished(period, false); postVirtual(request, response?.status || 0, null, false); postAttendance(attendance, "response", { status: response?.status || 0, parsed: false }); }
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function meshHelperFetchHook(input, init) {
      const url = normalizeUrl(input);
      const method = String(init?.method || input?.method || "GET").toUpperCase();
      const request = virtualRequest(url, method);
      const attendance = attendanceRequest(url, method);
      const period = periodRequest(url, method);
      postAttendance(attendance, "request-start");
      const legacy = isTargetUrl(url);
      if (!legacy && !request) return originalFetch.apply(this, arguments);
      if (request) window.postMessage({ source: "mesh-helper-vje", type: "request-start", version: 1, ...request }, location.origin);
      return originalFetch.apply(this, arguments).then(response => {
        try {
          const kind = legacy ? (isMarksListUrl(url) && method === "GET" ? "marks" :
            method === "GET" && isExtraApiUrl(url) ? "api" :
            method !== "GET" && isAnyMarksUrl(url) ? "mutation" : null) : null;
          if (kind || request) readJsonSafely(response, url, kind, request, attendance, period);
        } catch { postVirtual(request, response.status, null, false); }
        return response;
      }, error => {
        periodFinished(period, false);
        postVirtual(request, 0, null, false);
        postAttendance(attendance, "response", { status: 0, parsed: false });
        throw error;
      });
    };
  }

  const OriginalXHR = window.XMLHttpRequest;
  if (typeof OriginalXHR === "function") {
    const originalOpen = OriginalXHR.prototype.open;
    const originalSend = OriginalXHR.prototype.send;
    OriginalXHR.prototype.open = function meshHelperXhrOpen(method, url) {
      this.__meshHelperUrl = url;
      this.__meshHelperMethod = String(method || "GET").toUpperCase();
      return originalOpen.apply(this, arguments);
    };
    OriginalXHR.prototype.send = function meshHelperXhrSend() {
      const request = virtualRequest(this.__meshHelperUrl, this.__meshHelperMethod || "GET");
      const period = periodRequest(this.__meshHelperUrl, this.__meshHelperMethod || "GET");
      const attendance = attendanceRequest(this.__meshHelperUrl, this.__meshHelperMethod || "GET");
      postAttendance(attendance, "request-start");
      if (!isTargetUrl(this.__meshHelperUrl) && !request) return originalSend.apply(this, arguments);
      if (request) window.postMessage({ source: "mesh-helper-vje", type: "request-start", version: 1, ...request }, location.origin);
      this.__meshHelperVirtualRequestId = request?.requestId || null;
      let periodDone = false;
      const virtualResult = (status, payload, parsed, pagination = null) => {
        if (!periodDone) { periodDone = true; periodFinished(period, status >= 200 && status < 300 && parsed, payload); }
        if (request && this.__meshHelperVirtualRequestId === request.requestId) postVirtual(request, status, payload, parsed, pagination);
        postAttendance(attendance, "response", { status, payload, parsed, pagination });
      };
      this.addEventListener("load", function () {
        const url = this.__meshHelperUrl;
        const method = this.__meshHelperMethod || "GET";
        let pagination = null;
        try {
          if (this.status >= 400) { virtualResult(this.status, null, false); return; }
          pagination = request || attendance ? readPaginationHeaders(name => this.getResponseHeader?.(name)) : null;
          const payload = this.responseText ? JSON.parse(this.responseText) : {};
          virtualResult(this.status, payload, true, pagination);
          if (!isTargetUrl(url)) return;
          if (isMarksListUrl(url) && method === "GET") postMarks(url, payload, request);
          else if (method === "GET" && isExtraApiUrl(url)) post("api-response", url, payload, request);
          else if (method !== "GET" && isAnyMarksUrl(url)) postMutation(url, payload);
        } catch { virtualResult(this.status, null, false, pagination); }
      });
      if (request || attendance || period) {
        this.addEventListener("error", () => virtualResult(0, null, false));
        this.addEventListener("abort", () => virtualResult(0, null, false));
        this.addEventListener("timeout", () => virtualResult(0, null, false));
      }
      return originalSend.apply(this, arguments);
    };
  }
  window.dispatchEvent(new CustomEvent("mesh-vje-hook-ready"));
})();

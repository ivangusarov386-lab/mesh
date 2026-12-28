// Experimental, source-only data model. It performs no requests or calculations.
(() => {
  const requiredKinds = ["marks", "studentProfiles", "attendances", "schedule", "medicalRecommendations"];
  const auxiliaryKinds = ["homeworks", "homeworkAbsences", "lessonComments", "averageMarks", "physicalMedicalGroups"];
  const id = value => ["string", "number"].includes(typeof value) && /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? String(value) : null;
  const clock = () => performance.timeOrigin + performance.now();
  function codeError(code) { const error = new Error(code); error.code = code; return error; }
  function newRun(total) {
    return {
      runId: crypto.randomUUID(), startedAt: Date.now(), total, status: "starting",
      documentLoads: 0, reloads: 0, firstDocumentOrigin: null, firstLoadMs: null, journals: [], errors: [], primaryError: null, issues: [], fallbacks: 0, totalMs: null, xlsxMs: null,
    };
  }
  function listFrom(payload) {
    if (Array.isArray(payload)) return payload;
    for (const key of ["items", "data", "marks", "student_profiles", "attendances", "schedule_items"]) {
      if (Array.isArray(payload?.[key])) return payload[key];
    }
    return null;
  }
  function stableRecord(record) {
    if (record === null || typeof record !== "object") return JSON.stringify(record);
    if (Array.isArray(record)) return "[" + record.map(stableRecord).join(",") + "]";
    return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + stableRecord(record[key])).join(",") + "}";
  }

  const headerKeys = ["pages", "pageSize", "totalEntries", "totalCount", "totalEntriesPlain", "page", "perPage"];
  const totalHeaders = { totalEntriesPlain: "Total-Entries", totalEntries: "X-Pagination-Total-Entries", totalCount: "X-Total-Count" };
  const emptyHeaders = () => Object.fromEntries(headerKeys.map(key => [key, false]));
  // Only numeric values and presence flags cross into diagnostics. Header text is never retained.
  function paginationMetadata(packet, records) {
    const raw = packet.pagination;
    const headers = emptyHeaders();
    const values = {};
    const invalid = new Set(headerKeys.filter(key => Array.isArray(raw?.invalidHeaders) && raw.invalidHeaders.includes(key)));
    for (const key of headerKeys) {
      headers[key] = raw?.headers?.[key] === true;
      const value = raw?.[key];
      const maximum = ["pages", "page"].includes(key) ? 1000 : 100000;
      const valid = Number.isSafeInteger(value) && value >= (["pageSize", "perPage", "page"].includes(key) ? 1 : 0) && value <= maximum;
      values[key] = headers[key] && valid ? value : null;
      if (headers[key] && !valid || !headers[key] && value != null) invalid.add(key);
    }
    // Compatibility with already-supported internal packets carrying X-Total-Count only.
    if (!raw && packet.total != null) {
      headers.totalCount = true;
      if (Number.isSafeInteger(packet.total) && packet.total >= 0 && packet.total <= 100000) values.totalCount = packet.total;
      else invalid.add("totalCount");
    }
    const totals = Object.keys(totalHeaders).map(key => values[key]).filter(value => value !== null);
    const total = totals[0] ?? null;
    const requestedPage = packet.scope?.page ?? null;
    const page = values.page ?? requestedPage ?? 1;
    const requestedSize = packet.scope?.perPage ?? null;
    const effectiveSize = values.pageSize ?? values.perPage;
    const size = effectiveSize ?? requestedSize;
    const derivedPages = total !== null && Number.isSafeInteger(size) && size > 0 ? Math.ceil(total / size) || 1 : null;
    const pages = values.pages ?? derivedPages;
    // Each supported explicit total is sufficient; other present headers must agree.
    let error = null;
    if (invalid.size) error = "VJE_PAGINATION_HEADER_INVALID";
    else if (!Number.isInteger(page) || page < 1 || page > 1000 || derivedPages > 1000 ||
        requestedPage !== null && (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > 1000) ||
        requestedSize !== null && (!Number.isInteger(requestedSize) || requestedSize < 1 || requestedSize > 100000)) error = "VJE_PAGINATION_INVALID";
    else if (new Set(totals).size > 1) error = "VJE_TOTAL_HEADERS_CONFLICT";
    else if (values.pageSize !== null && values.perPage !== null && values.pageSize !== values.perPage) error = "VJE_PAGE_SIZE_HEADERS_CONFLICT";
    else if (values.page !== null && requestedPage !== null && values.page !== requestedPage) error = "VJE_PAGE_HEADER_MISMATCH";
    else if (values.pages === 0 && total !== null && total !== 0 || values.pages !== null && derivedPages !== null &&
        !(total === 0 && [0, 1].includes(values.pages)) && values.pages !== derivedPages) error = "VJE_PAGE_COUNT_MISMATCH";
    else if (pages !== null && page > Math.max(1, pages)) error = "VJE_PAGE_OUT_OF_RANGE";
    else if (records && (values.pages === 0 && records.length !== 0 || size !== null && records.length > size || total !== null && records.length > total)) error = "VJE_PAGE_RECORD_COUNT_MISMATCH";
    else if (records && total !== null && size !== null && pages !== null) {
      const expected = total === 0 ? 0 : page < pages ? size : total - size * (pages - 1);
      if (records.length !== expected) error = "VJE_PAGE_RECORD_COUNT_MISMATCH";
    }
    else if (records && values.pages !== null && effectiveSize !== null &&
        (page < pages && records.length !== size || pages > 1 && page === pages && records.length === 0)) error = "VJE_PAGE_RECORD_COUNT_MISMATCH";
    const pagesProof = values.pages !== null && effectiveSize !== null;
    return { headers, values, invalidHeaders: [...invalid], total, page, requestedPage, responsePage: values.page, size, requestedSize, effectiveSize, pages, pagesProof, error,
      proof: total !== null,
      reason: total === null ? pagesProof ? "PAGES_SEMANTICS_UNCONFIRMED" : "TOTAL_HEADER_MISSING" : null };
  }

  class IsolatedJournalStore {
    constructor(runId, { confirmedPageCountKinds = [], researchDependencies = false } = {}) {
      this.researchDependencies = researchDependencies === true;
      this.runId = runId;
      // Trusted adapter policy, never derived from page packets. Production has no
      // confirmed Pages-as-total-pages contract yet; tests supply synthetic evidence.
      this.confirmedPageCountKinds = new Set(confirmedPageCountKinds.filter(kind => [...requiredKinds, ...auxiliaryKinds].includes(kind)));
      this.operations = new Map();
      this.shared = new Map();
      this.listeners = new Set();
      this.current = null;
      this.sequence = 0;
      this.lateResponses = 0;
      this.mappingErrors = 0;
    }
    begin(groupId, subjectId = null) {
      if (!id(groupId)) throw codeError("VJE_INVALID_GROUP");
      const context = {
        runId: this.runId, operationId: this.runId + "." + (++this.sequence),
        groupId: id(groupId), journalId: null, subjectId: id(subjectId),
        status: "loading", sources: {}, requests: new Set(), inFlight: new Map(), pending: new Map(), mappingErrors: 0,
        required: [...requiredKinds], period: null,
      };
      for (const kind of [...requiredKinds, ...auxiliaryKinds]) {
        context.sources[kind] = { status: "waiting", pages: new Map(), pageEvidence: new Map(), total: null, perPage: null, pageCount: null, data: [],
          requestedPageSize: undefined, observedRequestedSize: null, observedEffectiveSize: null, observedRequestedPage: null, observedResponsePage: null,
          completenessStatus: "unconfirmed", completenessMethod: null, pagesContractConfirmed: this.confirmedPageCountKinds.has(kind),
          unknownParameters: [], unknownParametersTruncated: false, dateIssue: null,
          mappingStatus: "waiting", mappingReason: "NO_RESPONSE", paginationStatus: "waiting", paginationReason: "NO_RESPONSE",
          headers: emptyHeaders(), headerValues: {}, invalidHeaders: [], observedRecords: 0, observedTotal: null, observedPages: null, observedSize: null };
      }
      this.operations.set(context.operationId, context);
      this.current = context;
      return context;
    }
    confirm(context, journalId) {
      if (id(journalId) !== context.groupId) throw codeError("VJE_JOURNAL_MAPPING_UNCONFIRMED");
      context.journalId = id(journalId);
      this.changed();
    }
    changed() { for (const listener of this.listeners) listener(); }
    late(context, packet) {
      this.lateResponses++;
      if (context.status === "sealed" && context.required.includes(packet.kind)
          && Number.isFinite(packet.startedAt) && packet.startedAt > context.sealedAt) {
        this.failure = "VJE_POST_SNAPSHOT_REQUEST";
        this.changed();
      }
      return "late";
    }
    start(packet) {
      if (packet?.runId !== this.runId || typeof packet.requestId !== "string" || packet.requestId.length > 150) return "invalid";
      const context = this.operations.get(packet.operationId);
      if (!context || ![...requiredKinds, ...auxiliaryKinds, "periods", "attestationPeriods"].includes(packet.kind)) return "unsupported";
      if (context !== this.current || context.status !== "loading") return this.late(context, packet);
      context.inFlight.set(packet.requestId, packet.kind);
      const source = context.sources[packet.kind];
      if (source) {
        source.observedRequestedPage = Number.isSafeInteger(packet.scope?.page) && packet.scope.page > 0 ? packet.scope.page : null;
        source.observedRequestedSize = Number.isSafeInteger(packet.scope?.perPage) && packet.scope.perPage > 0 ? packet.scope.perPage : null;
        if (source.pages.size && source.status !== "error") {
          source.status = "partial"; source.paginationStatus = "partial";
          source.completenessStatus = "incomplete"; source.completenessMethod = null; source.paginationReason = "REQUESTS_PENDING";
        }
      }
      this.changed();
      return "waiting";
    }
    mapping(context, source, status, reason = null) {
      source.mappingStatus = status;
      source.mappingReason = reason;
      if (status === "ambiguous") { context.mappingErrors++; this.mappingErrors++; }
    }
    paginationFailure(source, code) {
      source.status = "error";
      source.error = code;
      source.paginationStatus = "error";
      source.paginationReason = code;
      source.completenessStatus = "error"; source.completenessMethod = null;
      this.changed();
      return "error";
    }
    observePagination(source, meta, records, packet) {
      source.headers = { ...meta.headers };
      source.headerValues = meta.values;
      source.invalidHeaders = [...new Set([...source.invalidHeaders, ...meta.invalidHeaders])];
      source.observedRecords = records?.length ?? 0;
      source.observedTotal = meta.total;
      source.observedPages = meta.pages;
      source.observedSize = meta.size;
      source.observedRequestedSize = meta.requestedSize;
      source.observedEffectiveSize = meta.effectiveSize;
      source.observedRequestedPage = meta.requestedPage;
      source.observedResponsePage = meta.responsePage;
      const received = packet.status >= 200 && packet.status < 300 && packet.parsed !== false && records;
      source.paginationStatus = meta.error ? "error" : !received ? "waiting" :
        meta.proof && meta.page === 1 && meta.total === records.length && (meta.pages === null || meta.pages <= 1) ? "complete" : "partial";
      source.paginationReason = meta.error || (!received ? "RESPONSE_UNAVAILABLE" :
        source.paginationStatus === "complete" ? null : meta.reason || "MISSING_PAGES");
      source.completenessStatus = meta.error ? "error" : source.paginationStatus === "complete" ? "complete-by-total" : "unconfirmed";
      source.completenessMethod = source.completenessStatus === "complete-by-total" ? "total" : null;
    }
    dependencyReady(context, kind) {
      const source = context.sources[kind];
      if ([...context.inFlight.values()].includes(kind)) return false;
      return ["empty", "nonempty"].includes(source.status) || this.researchDependencies &&
        source.mappingStatus === "matched" && !source.error && source.pages.size > 0;
    }
    defer(context, source, packet, meta) {
      this.mapping(context, source, "pending", "DEPENDENCY_NOT_READY");
      if (meta.error) return this.paginationFailure(source, meta.error);
      if (context.pending.size >= 8) { context.fatal = "VJE_UNASSIGNED_LIMIT"; this.changed(); return "error"; }
      context.pending.set(packet.requestId, structuredClone(packet));
      source.status = "partial";
      this.changed(); return "pending";
    }
    updateCoverage(context, source, meta, kind) {
      const pages = [...source.pages.keys()].sort((a, b) => a - b);
      const contiguous = pages.every((value, index) => value === index + 1);
      const allPages = source.pageCount === null ? contiguous : contiguous && pages.length === Math.max(1, source.pageCount);
      const received = [...source.pages.values()].reduce((sum, rows) => sum + rows.length, 0);
      const duplicates = received > source.data.length;
      const totalProof = meta.proof && source.total !== null && source.data.length === source.total && allPages;
      const pagesProof = source.total === null && meta.pagesProof && allPages && !duplicates &&
        pages.every(page => source.pageEvidence.get(page)?.pages === true);
      const pending = [...context.inFlight.values()].includes(kind);
      let reason;
      if (pending) reason = "REQUESTS_PENDING";
      else if (!allPages) reason = "MISSING_PAGES";
      else if (duplicates) reason = "DUPLICATE_RECORDS";
      else if (totalProof) reason = null;
      else if (pagesProof && source.pagesContractConfirmed) reason = null;
      else reason = meta.reason || "RECORDS_MISSING";
      source.completenessStatus = pending || !allPages || duplicates ? "incomplete" : totalProof ? "complete-by-total" :
        pagesProof && source.pagesContractConfirmed ? "complete-by-pages" : source.total !== null && meta.proof ? "incomplete" : "unconfirmed";
      source.completenessMethod = source.completenessStatus === "complete-by-total" ? "total" : source.completenessStatus === "complete-by-pages" ? "pages" : null;
      const complete = source.completenessMethod !== null;
      source.status = complete ? source.data.length ? "nonempty" : "empty" : "partial";
      source.paginationStatus = complete ? "complete" : "partial";
      source.paginationReason = complete ? null : reason;
    }
    accept(packet) {
      if (packet?.runId !== this.runId) return "foreign";
      const context = this.operations.get(packet.operationId);
      if (!context) return "foreign";
      if (context !== this.current || context.status !== "loading") {
        return this.late(context, packet);
      }
      if (typeof packet.requestId !== "string" || packet.requestId.length > 150) return "invalid";
      if (context.requests.has(packet.requestId)) return "duplicate";
      context.requests.add(packet.requestId);
      context.inFlight.delete(packet.requestId);
      if (["attestationPeriods", "periods"].includes(packet.kind) && id(packet.scope?.dictionaryId)) {
        if (packet.status !== 200 || packet.parsed === false || !Array.isArray(packet.payload?.periods)
            || id(packet.payload.id) !== id(packet.scope.dictionaryId)) return "invalid";
        this.shared.set(packet.kind + ":" + packet.scope.dictionaryId, structuredClone(packet.payload));
        context.periodDictionaryIds ||= new Set();
        context.periodDictionaryIds.add(id(packet.scope.dictionaryId));
        return "shared";
      }
      if (![...requiredKinds, ...auxiliaryKinds].includes(packet.kind)) return "unsupported";
      const years = packet.scope?.filters?.academic_year_id;
      if (years && packet.kind === "marks") {
        if (!Array.isArray(years) || years.length !== 1 || !id(years[0]) || context.academicYearId && context.academicYearId !== id(years[0])) {
          context.fatal = "VJE_PERIOD_SCOPE_MISMATCH"; this.changed(); return "invalid";
        }
        context.academicYearId = id(years[0]);
      }
      const source = context.sources[packet.kind];
      if ([401, 403].includes(packet.status)) {
        context.fatal = "VJE_ACCESS_DENIED"; source.status = "error"; source.error = context.fatal;
        source.completenessStatus = "error"; source.completenessMethod = null;
        this.changed(); return "error";
      }
      if (source.status === "error") return "error";
      const records = listFrom(packet.payload);
      const meta = paginationMetadata(packet, records);
      this.observePagination(source, meta, records, packet);
      const unknownNames = Array.isArray(packet.scope?.unrecognizedParameterNames) ? packet.scope.unrecognizedParameterNames : [];
      const mergedUnknownNames = [...new Set([...source.unknownParameters, ...unknownNames.slice(0, 20)
        .map(name => typeof name === "string" && /^[a-z][a-z0-9_]{0,61}(?:\[\])?$/i.test(name) ? name : "unsupported_name")])];
      source.unknownParameters = mergedUnknownNames.slice(0, 20);
      source.unknownParametersTruncated ||= mergedUnknownNames.length > 20 || unknownNames.length > 20 || packet.scope?.unknownParametersTruncated === true;
      source.dateIssue = packet.scope?.dateIssue ? ["INVALID_DATE_PARAMETERS", "INCOMPLETE_DATE_PARAMETERS", "CONFLICTING_DATE_PARAMETERS"]
        .includes(packet.scope.dateIssue) ? packet.scope.dateIssue : "INVALID_DATE_PARAMETERS" : null;
      if (packet.scope?.unrecognizedParameters || unknownNames.length) {
        this.mapping(context, source, "ambiguous", "UNRECOGNIZED_QUERY_PARAMETERS"); source.status = "partial";
        if (meta.error) return this.paginationFailure(source, meta.error);
        this.changed(); return "ambiguous";
      }
      if (source.dateIssue) {
        this.mapping(context, source, "ambiguous", source.dateIssue); source.status = "partial";
        if (meta.error) return this.paginationFailure(source, meta.error);
        this.changed(); return "ambiguous";
      }
      // Operation timing alone cannot establish ownership of an unscoped request.
      const groups = packet.scope?.groupIds;
      let belongs = Array.isArray(groups) && groups.length === 1 && id(groups[0]) === context.groupId;
      if (belongs && packet.kind === "medicalRecommendations" && (packet.scope.dateFrom || packet.scope.dateTo)) {
        if (!context.period || !this.dependencyReady(context, "marks")) return this.defer(context, source, packet, meta);
        if (packet.scope.dateFrom !== context.period.from || packet.scope.dateTo !== context.period.to) {
          this.mapping(context, source, "ambiguous", "MEDICAL_PERIOD_MISMATCH"); source.status = "partial";
          if (meta.error) return this.paginationFailure(source, meta.error);
          this.changed(); return "ambiguous";
        }
      }
      if (Array.isArray(groups) && groups.length === 0 && ["lessonComments", "medicalRecommendations"].includes(packet.kind)) {
        const dependencies = packet.kind === "lessonComments" ? ["marks"] : ["marks", "studentProfiles"];
        if (dependencies.some(kind => !this.dependencyReady(context, kind))) {
          return this.defer(context, source, packet, meta);
        }
        if (packet.kind === "lessonComments") {
          const known = new Set(context.sources.marks.data.map(record => id(record.schedule_lesson_id)).filter(Boolean));
          const lessons = packet.scope.lessonIds;
          belongs = Array.isArray(lessons) && lessons.length > 0 && lessons.every(value => known.has(id(value)));
        } else {
          const known = new Set(context.sources.studentProfiles.data.map(profile => id(profile.id ?? profile.student_profile_id ?? profile.studentProfileId)));
          const students = packet.scope.studentIds;
          belongs = Array.isArray(students) && students.length === known.size && known.size > 0
            && new Set(students.map(id)).size === known.size && students.every(value => known.has(id(value)))
            && context.period !== null && packet.scope.dateFrom === context.period.from && packet.scope.dateTo === context.period.to;
        }
      }
      if (!belongs) {
        const reason = Array.isArray(groups) && groups.length > 1 ? "MULTIPLE_GROUPS" :
          groups?.length === 1 ? "GROUP_MISMATCH" : packet.kind === "lessonComments" ? "LESSON_RELATION_UNCONFIRMED" :
          packet.kind === "medicalRecommendations" ? "ROSTER_PERIOD_UNCONFIRMED" : "GROUP_NOT_PROVEN";
        this.mapping(context, source, "ambiguous", reason);
        source.status = "partial";
        if (meta.error) return this.paginationFailure(source, meta.error);
        this.changed();
        return "ambiguous";
      }
      if (this.researchDependencies && packet.kind === "medicalRecommendations" && records) {
        const students = new Set(context.sources.studentProfiles.data.map(profile => id(profile.id ?? profile.student_profile_id ?? profile.studentProfileId)));
        if (context.sources.studentProfiles.mappingStatus !== "matched") return this.defer(context, source, packet, meta);
        if (records.some(row => !students.has(id(row.student_profile_id ?? row.studentProfileId ?? row.student_profile?.id ?? row.student?.id)))) {
          this.mapping(context, source, "ambiguous", "STUDENT_RELATION_UNCONFIRMED"); source.status = "partial";
          this.changed(); return "ambiguous";
        }
      }
      if (this.researchDependencies && packet.kind === "lessonComments" && records) {
        if (!this.dependencyReady(context, "studentProfiles")) return this.defer(context, source, packet, meta);
        const students = new Set(context.sources.studentProfiles.data.map(profile => id(profile.id ?? profile.student_profile_id ?? profile.studentProfileId)));
        const lessons = new Set(packet.scope.lessonIds || context.sources.marks.data.map(row => id(row.schedule_lesson_id)).filter(Boolean));
        if (records.some(row => !students.has(id(row.student_id)) || !lessons.has(id(row.schedule_lesson_id)) || typeof row.comment !== "string")) {
          this.mapping(context, source, "ambiguous", "COMMENT_RECORD_RELATION_UNCONFIRMED"); source.status = "partial";
          this.changed(); return "ambiguous";
        }
      }
      this.mapping(context, source, "matched");
      if (packet.kind === "marks" && packet.scope.dateFrom && packet.scope.dateTo) {
        const nextPeriod = { from: packet.scope.dateFrom, to: packet.scope.dateTo };
        if (context.period && (context.period.from !== nextPeriod.from || context.period.to !== nextPeriod.to)) {
          this.mapping(context, source, "error", "PERIOD_CHANGED");
          source.status = "error"; source.error = context.fatal = "VJE_PERIOD_CHANGED"; this.changed(); return "error";
        }
        context.fetchRange = nextPeriod;
        context.period = nextPeriod; // Legacy mapping alias, never a UI selection.
      }
      if (packet.kind === "marks" && packet.scope.subjectId != null) {
        const subjectId = id(packet.scope.subjectId);
        if (!subjectId || (context.subjectId && context.subjectId !== subjectId)) {
          this.mapping(context, source, "error", "SUBJECT_MISMATCH");
          source.status = "error"; source.error = "VJE_SUBJECT_MISMATCH"; this.changed(); return "error";
        }
        context.subjectId = subjectId;
      }
      if (packet.status < 200 || packet.status >= 300 || !Number.isInteger(packet.status) || packet.parsed === false) {
        source.status = "error";
        source.error = [401, 403].includes(packet.status) ? "VJE_ACCESS_DENIED" : "VJE_RESPONSE_ERROR";
        source.completenessStatus = "error"; source.completenessMethod = null;
        this.changed();
        return "error";
      }
      if (!records || records.length > 50000 || records.some(record => !record || typeof record !== "object")) {
        source.status = "error"; source.error = "VJE_RESPONSE_SHAPE";
        source.completenessStatus = "error"; source.completenessMethod = null; this.changed(); return "error";
      }
      if (packet.kind === "schedule" && records.some(record => {
        if (!id(record.id)) return true;
        if (record.date == null) return false;
        if (!Array.isArray(record.date) || record.date.length !== 3 || !record.date.every(Number.isInteger)) return true;
        const [year, month, day] = record.date;
        const date = new Date(Date.UTC(year, month - 1, day));
        return year < 100 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day;
      })) {
        source.status = "error"; source.error = "VJE_SCHEDULE_RESPONSE_SHAPE";
        source.completenessStatus = "error"; source.completenessMethod = null; this.changed(); return "error";
      }
      if (records.some(record => record.group_id != null && id(record.group_id) !== context.groupId)) {
        this.mapping(context, source, "error", "RECORD_GROUP_MISMATCH");
        source.status = "error"; source.error = "VJE_RECORD_GROUP_MISMATCH"; this.changed(); return "error";
      }
      const filters = JSON.stringify(packet.scope.filters || null);
      if (source.filters !== undefined && source.filters !== filters) {
        this.mapping(context, source, "error", "FILTER_CHANGED");
        source.status = "error"; source.error = "VJE_FILTER_CHANGED"; this.changed(); return "error";
      }
      if (meta.error) return this.paginationFailure(source, meta.error);
      source.filters = filters;
      source.fetchRange = { from: packet.scope.dateFrom || null, to: packet.scope.dateTo || null };
      const page = meta.page;
      const perPage = meta.size;
      if (source.requestedPageSize !== undefined && source.requestedPageSize !== meta.requestedSize) {
        return this.paginationFailure(source, "VJE_REQUESTED_PAGE_SIZE_CHANGED");
      }
      if (source.perPage !== null && perPage !== source.perPage) {
        return this.paginationFailure(source, "VJE_PAGINATION_CHANGED");
      }
      const total = meta.total;
      if (total !== null) {
        if (source.total !== null && source.total !== total) {
          return this.paginationFailure(source, "VJE_TOTAL_CHANGED");
        }
        source.total = total;
      }
      if (source.pageCount !== null && meta.pages !== null && source.pageCount !== meta.pages) {
        return this.paginationFailure(source, "VJE_PAGE_COUNT_CHANGED");
      }
      source.pageCount = meta.pages ?? source.pageCount;
      source.perPage = perPage;
      source.requestedPageSize = meta.requestedSize;
      source.pages.set(page, structuredClone(records));
      source.pageEvidence.set(page, { pages: meta.pagesProof });
      const distinct = new Map();
      for (const [pageNumber, rows] of [...source.pages].sort((a, b) => a[0] - b[0])) {
        for (const [index, record] of rows.entries()) {
          const key = packet.kind === "lessonComments" ? pageNumber + ":" + index :
            record.id != null ? String(record.id) : stableRecord(record);
          distinct.set(key, record);
        }
      }
      source.data = [...distinct.values()];
      if (packet.kind === "studentProfiles" && source.data.some(profile => !id(profile.id ?? profile.student_profile_id ?? profile.studentProfileId))) {
        source.status = "error"; source.error = "VJE_PROFILE_ID_MISSING";
        source.completenessStatus = "error"; source.completenessMethod = null; this.changed(); return "error";
      }
      this.updateCoverage(context, source, meta, packet.kind);
      if (source.total !== null && source.data.length > source.total) {
        return this.paginationFailure(source, "VJE_TOTAL_MISMATCH");
      }
      if (["marks", "studentProfiles"].includes(packet.kind) && context.pending.size) {
        const deferred = [...context.pending.values()];
        context.pending.clear();
        for (const waiting of deferred) {
          context.requests.delete(waiting.requestId);
          this.accept(waiting);
        }
      }
      this.changed();
      return source.status;
    }
    sourceDiagnostics(context = this.current) {
      if (!context) return {};
      return Object.fromEntries(Object.entries(context.sources).map(([kind, source]) => [kind, {
        status: source.status, required: context.required.includes(kind), expectedRecords: source.total ?? source.observedTotal,
        receivedRecords: source.data.length, lastResponseRecords: source.observedRecords,
        inFlightRequests: [...context.inFlight.values()].filter(value => value === kind).length,
        expectedPages: source.pageCount ?? source.observedPages, receivedPages: source.pages.size,
        requestedPageSize: source.observedRequestedSize, effectivePageSize: source.observedEffectiveSize,
        requestedPage: source.observedRequestedPage, responsePage: source.observedResponsePage,
        totalHeaderSources: Object.entries(totalHeaders).filter(([key]) => source.headers[key]).map(([, name]) => name),
        completenessStatus: source.completenessStatus, completenessMethod: source.completenessMethod,
        completenessReason: source.completenessStatus === "error" ? source.error || source.paginationReason : source.paginationReason, pagesSemanticsConfirmed: source.pagesContractConfirmed,
        unknownParameters: [...source.unknownParameters], unknownParametersTruncated: source.unknownParametersTruncated, dateIssue: source.dateIssue,
        pageSize: source.perPage ?? source.observedSize, headers: { ...source.headers }, headerValues: { ...source.headerValues }, invalidHeaders: [...source.invalidHeaders],
        mappingStatus: source.mappingStatus, mappingReason: source.mappingReason,
        paginationStatus: source.paginationStatus, paginationReason: source.paginationReason,
        partialReasons: source.status === "partial" ? [
          source.mappingStatus !== "matched" ? source.mappingReason : null,
          source.paginationStatus !== "complete" ? source.paginationReason : null,
        ].filter(Boolean) : [], error: source.error || null,
      }]));
    }
    issues(context = this.current) {
      if (!context) return [];
      const issues = [];
      for (const kind of context.required) {
        const source = context.sources[kind];
        if (["ambiguous", "error"].includes(source.mappingStatus)) issues.push({
          source: kind, category: "mapping", code: source.mappingStatus === "error" && source.error ? source.error : "VJE_MAPPING_UNCONFIRMED", reason: source.mappingReason,
        });
        if (["partial", "error"].includes(source.paginationStatus)) issues.push({
          source: kind, category: "pagination", code: source.paginationStatus === "error" ? source.paginationReason : "VJE_PAGINATION_UNCONFIRMED",
          reason: source.paginationReason,
        });
        if (source.error && !issues.some(issue => issue.source === kind && issue.code === source.error)) issues.push({
          source: kind, category: "response", code: source.error, reason: source.error,
        });
        if (source.status === "timeout") issues.push({ source: kind, category: "response", code: "VJE_RESPONSE_TIMEOUT", reason: "NO_RESPONSE" });
        if (source.mappingStatus === "pending") issues.push({ source: kind, category: "dependency", code: "VJE_MAPPING_DEPENDENCY_PENDING", reason: source.mappingReason });
        if ([...context.inFlight.values()].includes(kind)) issues.push({ source: kind, category: "response", code: "VJE_REQUESTS_PENDING", reason: "REQUESTS_PENDING" });
      }
      return issues;
    }
    state(context = this.current) {
      if (this.failure) return { status: "error", code: this.failure };
      if (context.fatal) return { status: "error", code: context.fatal };
      const error = context.required.map(kind => context.sources[kind]).find(source => source.status === "error");
      if (error) return { status: "error", code: error.error };
      const pending = [...context.inFlight.values()].some(kind => context.required.includes(kind));
      const ready = !pending && context.journalId && context.required.every(kind => ["empty", "nonempty"].includes(context.sources[kind].status));
      if (ready) {
        const students = new Set(context.sources.studentProfiles.data.map(profile => id(profile.id ?? profile.student_profile_id ?? profile.studentProfileId)));
        for (const kind of ["marks", "attendances", "medicalRecommendations", ...(context.required.includes("lessonComments") ? ["lessonComments"] : [])]) {
          if (context.sources[kind].data.some(record => {
            if (this.membershipRelevant?.(context, kind, record) === false) return false;
            const student = kind === "lessonComments" ? record.student_id :
              record.student_profile_id ?? record.studentProfileId ?? record.student_profile?.id ?? record.student?.id;
            return !students.has(id(student));
          })) {
            this.mapping(context, context.sources[kind], "error", "STUDENT_MISMATCH");
            context.sources[kind].status = "error"; context.sources[kind].error = "VJE_STUDENT_MISMATCH";
            return { status: "error", code: "VJE_STUDENT_MISMATCH" };
          }
        }
      }
      return { status: ready ? "ready" : "waiting" };
    }
    notApplicable(context, kind) {
      if (requiredKinds.includes(kind) || !context.sources[kind]) throw codeError("VJE_REQUIRED_SOURCE");
      context.sources[kind].status = "not-applicable";
    }
    snapshot(context) {
      if (this.state(context).status !== "ready") throw codeError("VJE_DATA_INCOMPLETE");
      context.status = "sealed";
      context.sealedAt = clock();
      return structuredClone(Object.fromEntries(Object.entries(context.sources).map(([kind, source]) => [kind, {
        status: source.status, data: source.data, total: source.total, completenessStatus: source.completenessStatus, completenessMethod: source.completenessMethod,
      }])));
    }
  }

  class DataReadinessController {
    constructor(store, timeoutMs = 30000) { this.store = store; this.timeoutMs = timeoutMs; }
    wait(context, signal) {
      return new Promise((resolve, reject) => {
        let timer;
        const finish = (error) => {
          clearTimeout(timer);
          this.store.listeners.delete(check);
          signal?.removeEventListener("abort", abort);
          if (error) reject(error); else resolve();
        };
        const abort = () => finish(codeError("VJE_STOPPED"));
        const check = () => {
          if (signal?.aborted) return abort();
          const state = this.store.state(context);
          if (state.status === "error") finish(failure(state.code));
          else if (state.status === "ready") finish();
        };
        const failure = (code, deadline = false) => {
          const error = codeError(code);
          error.issues = this.store.issues(context);
          error.deadline = deadline;
          return error;
        };
        this.store.listeners.add(check);
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => {
          for (const kind of context.required) {
            if (context.sources[kind].status === "waiting") context.sources[kind].status = "timeout";
          }
          const issues = this.store.issues(context);
          const mapping = issues.some(issue => issue.category === "mapping");
          const pagination = issues.some(issue => issue.category === "pagination");
          finish(failure(mapping && pagination ? "VJE_READINESS_UNCONFIRMED" : mapping ? "VJE_MAPPING_UNCONFIRMED" :
            pagination ? "VJE_PAGINATION_UNCONFIRMED" : "VJE_DATA_INCOMPLETE", true));
        }, this.timeoutMs);
        check();
      });
    }
  }

  class VirtualCollector {
    constructor({ store, activate, switcher, readiness, capture, save, exportFile, requiredFor = () => [], now = clock }) {
      Object.assign(this, { store, activate, switcher, readiness, capture, save, exportFile, requiredFor, now });
    }
    async run(queue, { initial = null, signal, report }) {
      for (let index = 0; index < queue.length; index++) {
        if (signal?.aborted) throw codeError("VJE_STOPPED");
        if (this.store.failure) throw codeError(this.store.failure);
        const item = queue[index];
        const context = index === 0 && initial ? initial : this.store.begin(item.id);
        context.required = [...new Set([...requiredKinds, ...this.requiredFor(item)])];
        const row = { ordinal: index + 1, switchMs: 0, readyMs: 0, saveMs: 0, profiles: 0, marks: 0, status: "loading" };
        report.journals.push(row);
        const start = this.now();
        await this.activate(context, signal);
        const journalId = await this.switcher.select(context.groupId, index === 0, signal);
        this.store.confirm(context, journalId);
        row.switchMs = this.now() - start;
        const waitingAt = this.now();
        await this.readiness.wait(context, signal);
        row.readyMs = this.now() - waitingAt;
        const sources = this.store.snapshot(context);
        row.sources = Object.fromEntries(context.required.map(kind => [kind, sources[kind].status]));
        row.sourceDetails = this.store.sourceDiagnostics(context);
        const result = await this.capture(item, sources, signal);
        if (signal?.aborted) throw codeError("VJE_STOPPED");
        if (this.store.failure) throw codeError(this.store.failure);
        if (result?.lessonComments) row.commentsStatus = result.lessonComments.status === "partial" ? "partial" : "unavailable";
        row.profiles = sources.studentProfiles.data.length;
        row.marks = sources.marks.data.length;
        const savedAt = this.now();
        await this.save(item, context, sources, result, index, signal);
        row.saveMs = this.now() - savedAt;
        row.status = "saved";
      }
      if (signal?.aborted) throw codeError("VJE_STOPPED");
      if (this.store.failure) throw codeError(this.store.failure);
      const exportAt = this.now();
      await this.exportFile();
      report.xlsxMs = this.now() - exportAt;
      report.status = "completed";
    }
  }

  globalThis.__MESH_VIRTUAL_JOURNAL_MODEL__ = {
    requiredKinds, auxiliaryKinds, id, codeError, newRun,
    IsolatedJournalStore, DataReadinessController, VirtualCollector,
  };
})();

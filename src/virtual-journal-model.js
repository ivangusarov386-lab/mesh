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
      documentLoads: 0, reloads: 0, firstDocumentOrigin: null, firstLoadMs: null, journals: [], errors: [], fallbacks: 0, totalMs: null, xlsxMs: null,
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

  class IsolatedJournalStore {
    constructor(runId) {
      this.runId = runId;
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
        context.sources[kind] = { status: "waiting", pages: new Map(), total: null, perPage: null, data: [] };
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
      this.changed();
      return "waiting";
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
        return "shared";
      }
      if (![...requiredKinds, ...auxiliaryKinds].includes(packet.kind)) return "unsupported";
      const source = context.sources[packet.kind];
      if ([401, 403].includes(packet.status)) {
        context.fatal = "VJE_ACCESS_DENIED"; source.status = "error"; source.error = context.fatal;
        this.changed(); return "error";
      }
      if (source.status === "error") return "error";
      if (packet.scope?.unrecognizedParameters) {
        context.mappingErrors++; this.mappingErrors++; source.status = "partial";
        this.changed(); return "ambiguous";
      }
      // Operation timing alone cannot establish ownership of an unscoped request.
      const groups = packet.scope?.groupIds;
      let belongs = Array.isArray(groups) && groups.length === 1 && id(groups[0]) === context.groupId;
      if (Array.isArray(groups) && groups.length === 0 && ["lessonComments", "medicalRecommendations"].includes(packet.kind)) {
        const dependencies = packet.kind === "lessonComments" ? ["marks"] : ["marks", "studentProfiles"];
        if (dependencies.some(kind => !["empty", "nonempty"].includes(context.sources[kind].status))) {
          if (context.pending.size >= 8) { context.fatal = "VJE_UNASSIGNED_LIMIT"; this.changed(); return "error"; }
          context.pending.set(packet.requestId, structuredClone(packet));
          source.status = "partial";
          this.changed();
          return "pending";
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
        this.mappingErrors++;
        context.mappingErrors++;
        source.status = "partial";
        this.changed();
        return "ambiguous";
      }
      if (packet.kind === "marks" && packet.scope.dateFrom && packet.scope.dateTo) {
        const nextPeriod = { from: packet.scope.dateFrom, to: packet.scope.dateTo };
        if (context.period && (context.period.from !== nextPeriod.from || context.period.to !== nextPeriod.to)) {
          context.fatal = "VJE_PERIOD_CHANGED"; this.changed(); return "error";
        }
        context.period = nextPeriod;
      }
      if (packet.kind === "marks" && packet.scope.subjectId != null) {
        const subjectId = id(packet.scope.subjectId);
        if (!subjectId || (context.subjectId && context.subjectId !== subjectId)) {
          source.status = "error"; source.error = "VJE_SUBJECT_MISMATCH"; this.changed(); return "error";
        }
        context.subjectId = subjectId;
      }
      if (packet.status < 200 || packet.status >= 300 || !Number.isInteger(packet.status) || packet.parsed === false) {
        source.status = "error";
        source.error = [401, 403].includes(packet.status) ? "VJE_ACCESS_DENIED" : "VJE_RESPONSE_ERROR";
        this.changed();
        return "error";
      }
      const records = listFrom(packet.payload);
      if (!records || records.length > 50000 || records.some(record => !record || typeof record !== "object")) {
        source.status = "error"; source.error = "VJE_RESPONSE_SHAPE"; this.changed(); return "error";
      }
      if (records.some(record => record.group_id != null && id(record.group_id) !== context.groupId)) {
        source.status = "error"; source.error = "VJE_RECORD_GROUP_MISMATCH"; this.changed(); return "error";
      }
      const filters = JSON.stringify(packet.scope.filters || null);
      if (source.filters !== undefined && source.filters !== filters) {
        source.status = "error"; source.error = "VJE_FILTER_CHANGED"; this.changed(); return "error";
      }
      source.filters = filters;
      const page = packet.scope.page ?? 1;
      const perPage = packet.scope.perPage ?? null;
      if (!Number.isInteger(page) || page < 1 || page > 1000
          || (perPage !== null && (!Number.isInteger(perPage) || perPage < 1))) {
        source.status = "error"; source.error = "VJE_PAGINATION_INVALID"; this.changed(); return "error";
      }
      if (source.perPage !== null && perPage !== source.perPage) {
        source.status = "error"; source.error = "VJE_PAGINATION_CHANGED"; this.changed(); return "error";
      }
      source.perPage = perPage;
      source.pages.set(page, structuredClone(records));
      const total = packet.total;
      if (Number.isInteger(total) && total >= 0 && total <= 100000) {
        if (source.total !== null && source.total !== total) {
          source.status = "error"; source.error = "VJE_TOTAL_CHANGED"; this.changed(); return "error";
        }
        source.total = total;
      }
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
        source.status = "error"; source.error = "VJE_PROFILE_ID_MISSING"; this.changed(); return "error";
      }
      const pages = [...source.pages.keys()].sort((a, b) => a - b);
      const contiguous = pages.every((value, index) => value === index + 1);
      const coverage = source.total !== null && source.data.length === source.total && contiguous;
      source.status = coverage ? (source.data.length ? "nonempty" : "empty") : "partial";
      if (source.total !== null && source.data.length > source.total) {
        source.status = "error"; source.error = "VJE_TOTAL_MISMATCH";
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
            const student = kind === "lessonComments" ? record.student_id :
              record.student_profile_id ?? record.studentProfileId ?? record.student_profile?.id ?? record.student?.id;
            return !students.has(id(student));
          })) return { status: "error", code: "VJE_STUDENT_MISMATCH" };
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
        status: source.status, data: source.data, total: source.total,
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
          if (state.status === "error") finish(codeError(state.code));
          else if (state.status === "ready") finish();
        };
        this.store.listeners.add(check);
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => {
          for (const kind of context.required) {
            if (context.sources[kind].status === "waiting") context.sources[kind].status = "timeout";
          }
          const noCoverage = context.required.some(kind => context.sources[kind].status === "partial" && context.sources[kind].total === null);
          finish(codeError(context.mappingErrors ? "VJE_MAPPING_UNCONFIRMED" :
            noCoverage ? "VJE_PAGINATION_UNCONFIRMED" : "VJE_DATA_INCOMPLETE"));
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

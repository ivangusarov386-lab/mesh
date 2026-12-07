// Local research only. Never returns record contents, identifiers or hashes.
(() => {
  const kinds = ['marks', 'studentProfiles', 'attendances', 'schedule', 'medicalRecommendations',
    'homeworks', 'homeworkAbsences', 'lessonComments', 'averageMarks', 'physicalMedicalGroups'];
  const dictionaryKinds = ['periods', 'attestationPeriods'];
  const headerNames = { page: 'Page', pages: 'Pages', pageSize: 'Pagesize', perPage: 'Per-Page',
    totalEntriesPlain: 'Total-Entries', totalEntries: 'X-Pagination-Total-Entries', totalCount: 'X-Total-Count' };
  const canonical = value => {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    return JSON.stringify(value) ?? 'null';
  };
  function difference(a, b, comparable = true) {
    if (!Array.isArray(a) || !Array.isArray(b)) return { status: 'unavailable', a: a?.length ?? null, b: b?.length ?? null, onlyA: null, onlyB: null };
    const bag = rows => { const map = new Map(); for (const row of rows) { const key = canonical(row); map.set(key, (map.get(key) || 0) + 1); } return map; };
    const left = bag(a), right = bag(b);
    let onlyA = 0, onlyB = 0;
    for (const [key, count] of left) onlyA += Math.max(0, count - (right.get(key) || 0));
    for (const [key, count] of right) onlyB += Math.max(0, count - (left.get(key) || 0));
    return { status: !comparable ? 'not-comparable' : onlyA || onlyB ? 'different' : 'observed-match', a: a.length, b: b.length, onlyA, onlyB };
  }
  const safeCode = value => typeof value === 'string' && /^(?:VJE_|RESEARCH_)[A-Z_]{1,90}$/.test(value) ? value : null;
  const safeName = name => typeof name === 'string' && /^[a-z][a-z0-9_]{0,61}(?:\[\])?$/i.test(name) ? name : 'unsupported_name';
  function sourceSummary(d = {}) {
    const enumValue = (value, values) => values.includes(value) ? value : 'unavailable';
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    return {
      required: d.required === true,
      status: enumValue(d.status, ['waiting', 'empty', 'nonempty', 'partial', 'error', 'timeout', 'not-applicable']),
      mapping: enumValue(d.mappingStatus, ['waiting', 'matched', 'pending', 'ambiguous', 'error', 'shared']),
      mappingReason: /^[A-Z_]{1,90}$/.test(d.mappingReason || '') ? d.mappingReason : null,
      completeness: enumValue(d.completenessStatus, ['complete-by-total', 'complete-by-pages', 'incomplete', 'unconfirmed', 'error']),
      completenessReason: /^[A-Z_]{1,90}$/.test(d.completenessReason || '') ? d.completenessReason : null,
      expected: count(d.expectedRecords), accepted: count(d.receivedRecords), candidate: count(d.researchCandidateRecords), observed: count(d.lastResponseRecords),
      requestedPageSize: count(d.requestedPageSize), effectivePageSize: count(d.effectivePageSize),
      pages: count(d.expectedPages), acceptedPages: count(d.receivedPages), pending: count(d.inFlightRequests),
      headerValues: Object.fromEntries(Object.keys(headerNames).map(key => [key, count(d.headerValues?.[key])])),
      requestedPage: count(d.requestedPage), responsePage: count(d.responsePage),
      missingHeaders: Object.entries(headerNames).filter(([key]) => d.headers?.[key] !== true).map(([, name]) => name),
      unknownParameters: [...new Set((Array.isArray(d.unknownParameters) ? d.unknownParameters : []).slice(0, 20).map(safeName))],
      error: safeCode(d.error),
    };
  }
  function periodStatus(a, b) {
    if (!a?.from || !a?.to || !b?.from || !b?.to || a.changed || b.changed) return 'unconfirmed';
    return a.from === b.from && a.to === b.to ? 'matched' : 'different';
  }
  function compare(a, b, ordinal, sameRunPeriod = true) {
    const period = periodStatus(a?.period, b?.period), comparable = period === 'matched' && sameRunPeriod;
    const categories = {};
    for (const name of ['students', 'marks', 'attendances', 'schedule', 'medicalRecommendations', 'lessonComments',
      'commentExport', 'calculations', 'finalTables', 'dom', 'stacked', 'domFinals', 'studentProfiles']) {
      categories[name] = difference(a?.data?.[name], b?.data?.[name], comparable);
    }
    if (a?.commentsApplicable === false && b?.commentsApplicable === false) categories.commentExport = { status: 'not-applicable', a: null, b: null, onlyA: null, onlyB: null };
    const sources = {};
    const filterStatus = kind => !a?.filters?.[kind]?.length || !b?.filters?.[kind]?.length ? 'unconfirmed' :
      canonical([...a.filters[kind]].sort()) === canonical([...b.filters[kind]].sort()) ? 'matched' : 'different';
    const categorySource = { students: 'studentProfiles', studentProfiles: 'studentProfiles', marks: 'marks', attendances: 'attendances',
      schedule: 'schedule', medicalRecommendations: 'medicalRecommendations', lessonComments: 'lessonComments' };
    for (const [category, kind] of Object.entries(categorySource)) if (filterStatus(kind) === 'different' && categories[category].status !== 'unavailable') categories[category].status = 'not-comparable';
    if (Object.values(categorySource).some(kind => filterStatus(kind) === 'different')) for (const key of ['calculations', 'finalTables']) if (categories[key].status !== 'unavailable') categories[key].status = 'not-comparable';
    for (const kind of [...kinds, ...dictionaryKinds]) sources[kind] = { filters: filterStatus(kind), A: sourceSummary(a?.details?.[kind]), B: sourceSummary(b?.details?.[kind]),
      observationsA: (a?.observations?.[kind] || []).map(sourceSummary), observationsB: (b?.observations?.[kind] || []).map(sourceSummary) };
    return { ordinal, period, categories, sources, commentsApplicable: a?.commentsApplicable === true || b?.commentsApplicable === true,
      A: { status: a?.status === 'research-candidate' ? 'research-candidate' : 'missing', firstReadyMs: Number.isFinite(a?.firstReadyMs) ? a.firstReadyMs : null, readyLost: a?.readyLost === true, durationMs: Number.isFinite(a?.durationMs) ? a.durationMs : null, visibility: typeof a?.hidden === 'boolean' ? a.hidden ? 'hidden' : 'active' : 'unavailable' },
      B: { status: b?.status === 'research-candidate' ? 'research-candidate' : 'missing', firstReadyMs: Number.isFinite(b?.firstReadyMs) ? b.firstReadyMs : null, readyLost: b?.readyLost === true, durationMs: Number.isFinite(b?.durationMs) ? b.durationMs : null, visibility: typeof b?.hidden === 'boolean' ? b.hidden ? 'hidden' : 'active' : 'unavailable' },
      lateResponses: { A: a?.lateResponses || 0, B: b?.lateResponses || 0 },
      issues: [...new Set([...(a?.issues || []), ...(b?.issues || [])].map(safeCode).filter(Boolean))],
      html: Object.fromEntries(['A', 'B'].map(mode => [mode, Object.fromEntries(['attributeCellsTestId', 'attributeCellsLegacy', 'uniqueMarkCells', 'recognizedRows', 'expectedRoster'].map(key => [key, Number.isSafeInteger((mode === 'A' ? a : b)?.html?.[key]) ? (mode === 'A' ? a : b).html[key] : null]))])),
      hiddenCoverage: { status: 'unconfirmed', reason: 'STACKED_DOM_IS_NOT_FULL_HIDDEN_MARK_PROOF' },
    };
  }
  function report(run) {
    const allPeriods = [...(run.A || []), ...(run.B || [])].map(snapshot => snapshot?.period);
    const known = allPeriods.filter(p => p?.from && p?.to && !p.changed);
    const periodConsistency = allPeriods.length !== run.queue.length * 2 || known.length !== allPeriods.length ? 'unconfirmed' :
      new Set(known.map(p => p.from + '|' + p.to)).size === 1 ? 'matched' : 'different';
    const journals = run.queue.map((_, index) => compare(run.A?.[index], run.B?.[index], index + 1, periodConsistency === 'matched'));
    return { schema: 1, runId: run.runId, startedAt: run.startedAt, status: run.status,
      assessment: run.status !== 'completed' ? 'research-incomplete' : periodConsistency !== 'matched' || run.settingsStable === false ? 'not-comparable' :
        journals.some(row => Object.values(row.categories).some(category => category.status === 'not-comparable')) ? 'not-comparable' :
        journals.some(row => Object.values(row.categories).some(category => category.status === 'different')) ? 'differences-observed' :
        journals.some(row => ['students', 'marks', 'attendances', 'schedule', 'medicalRecommendations', 'calculations', 'finalTables', 'dom', 'stacked', 'domFinals', 'studentProfiles']
          .some(key => row.categories[key].status === 'unavailable') || row.commentsApplicable && ['lessonComments', 'commentExport'].some(key => row.categories[key].status === 'unavailable')) ? 'insufficient-observations' : 'observed-match-with-unconfirmed-completeness',
      researchOnly: true, verifiedWorkingExport: false, completenessProvenByEquality: false,
      total: run.queue.length, totalMs: Number.isFinite(run.totalMs) ? run.totalMs : null, periodConsistency, journals, captureStartCoverage: 'unconfirmed', captureGapsObserved: run.captureGaps || 0,
      networkStatuses: Object.fromEntries(Object.entries(run.networkStatuses || {}).filter(([code, count]) => /^[45]\d{2}$/.test(code) && Number.isSafeInteger(count) && count >= 0)),
      modes: Object.fromEntries(['A', 'B'].map(mode => [mode, { documents: run.documents?.[mode]?.length || 0,
        durationMs: run.timings?.[mode] == null ? null : run.timings[mode], snapshots: (run[mode] || []).filter(Boolean).length }])),
      reasons: (run.reasons || []).map(safeCode).filter(Boolean),
      observationMs: run.observationMs, finalTableCalculationMs: run.finalTableCalculationMs ?? null, settingsStable: run.settingsStable !== false,
    };
  }
  // Observe every packet independently of a latched source error in the production adapter.
  // Reuse its ownership/schema checks; never promote an unmapped payload.
  class Ledger {
    constructor(model, runId) { this.model = model; this.store = new model.IsolatedJournalStore(runId); this.entries = new Map(); this.pool = {}; this.filters = new Map(); this.accessDenied = false; }
    begin(groupId) { this.context = this.store.begin(groupId); this.entries = new Map(); this.pool = {}; this.filters = new Map(); this.events = new Set(); this.sharedDetails = {}; this.sharedObservations = {}; this.readyTracking = false; this.readyAt = null; this.readyLost = false; return this.context; }
    trackReady() { this.readyTracking = true; this.checkReady(); }
    checkReady() {
      if (!this.readyTracking) return;
      if (this.store.failure) this.events.add(this.store.failure);
      if (this.store.state().status === 'ready') this.readyAt ??= performance.timeOrigin + performance.now();
      else if (this.readyAt !== null) this.readyLost = true;
    }
    start(packet) { this.store.start(packet); this.checkReady(); }
    accept(packet) {
      if ([401, 403].includes(packet.status)) { this.accessDenied = true; throw this.model.codeError('RESEARCH_ACCESS_DENIED'); }
      if (packet.operationId !== this.context.operationId) { this.store.accept(packet); return; }
      if (dictionaryKinds.includes(packet.kind)) {
        const result = this.store.accept(packet);
        this.sharedDetails[packet.kind] = { required: false, status: result === 'shared' ? 'nonempty' : 'error',
          mappingStatus: 'shared', mappingReason: 'SHARED_DICTIONARY_NOT_JOURNAL_DATA', completenessStatus: 'unconfirmed',
          completenessReason: 'SHARED_DICTIONARY_ONLY', headers: packet.pagination?.headers || {}, headerValues: packet.pagination || {},
          receivedRecords: result === 'shared' ? packet.payload.periods.length : 0,
          error: result === 'shared' ? null : 'RESEARCH_SHARED_SOURCE_UNCONFIRMED' };
        (this.sharedObservations[packet.kind] ||= []).push(this.sharedDetails[packet.kind]);
        if (result !== 'shared') this.events.add('RESEARCH_SHARED_SOURCE_UNCONFIRMED');
        return;
      }
      if (!kinds.includes(packet.kind)) { this.events.add('RESEARCH_SOURCE_UNCLASSIFIED'); return; }
      if (this.entries.has(packet.requestId)) return;
      if (this.entries.size >= 500) { this.events.add('RESEARCH_REQUEST_LIMIT'); return; }
      this.entries.set(packet.requestId, structuredClone(packet));
      this.store.accept(packet);
      for (const source of Object.values(this.context.sources)) if (source.error) this.events.add(source.error);
      this.rebuild(); this.checkReady();
    }
    rebuild() {
      this.pool = {}; this.details = {}; this.observations = {}; this.events ||= new Set();
      const pagePools = {}, signatures = {};
      for (const packet of this.entries.values()) {
        const trial = new this.model.IsolatedJournalStore(this.store.runId);
        const ctx = trial.begin(this.context.groupId);
        trial.operations.delete(ctx.operationId); ctx.operationId = this.context.operationId; trial.operations.set(ctx.operationId, ctx);
        ctx.period = this.context.period;
        for (const dependency of ['marks', 'studentProfiles']) if (dependency !== packet.kind) ctx.sources[dependency] = structuredClone(this.context.sources[dependency]);
        trial.accept(packet);
        const detail = trial.sourceDiagnostics()[packet.kind];
        this.details[packet.kind] = detail;
        const observations = this.observations[packet.kind] ||= [];
        const safe = sourceSummary(detail);
        if (!observations.some(value => canonical(sourceSummary(value)) === canonical(safe))) observations.push(detail);
        if (detail.error) this.events.add(detail.error);
        if (['ambiguous', 'error'].includes(detail.mappingStatus)) this.events.add('RESEARCH_OWNERSHIP_UNCONFIRMED');
        const signature = canonical(packet.scope?.filters || null);
        if (signatures[packet.kind] && signatures[packet.kind] !== signature) { this.events.add('RESEARCH_FILTER_SET_CHANGED'); continue; }
        if (detail.mappingStatus !== 'matched' || detail.error) continue;
        signatures[packet.kind] = signature;
        const records = ctx.sources[packet.kind].data;
        (pagePools[packet.kind] ||= new Map()).set(packet.scope?.page ?? packet.pagination?.page ?? 1, records);
      }
      for (const [kind, pages] of Object.entries(pagePools)) {
        const map = new Map();
        for (const [page, rows] of pages) rows.forEach((row, index) => map.set(kind === 'lessonComments' ? `${page}:${index}` : row.id != null ? String(row.id) : canonical(row), row));
        this.pool[kind] = [...map.values()];
      }
      const profiles = this.context.sources.studentProfiles;
      if (['empty', 'nonempty'].includes(profiles.status)) {
        const students = new Set(profiles.data.map(row => String(row.id ?? row.student_profile_id ?? row.studentProfileId)));
        for (const kind of ['marks', 'attendances', 'medicalRecommendations', 'lessonComments']) if (this.pool[kind]?.some(row => {
          const id = kind === 'lessonComments' ? row.student_id : row.student_profile_id ?? row.studentProfileId ?? row.student_profile?.id ?? row.student?.id;
          return !students.has(String(id));
        })) { delete this.pool[kind]; this.events.add('RESEARCH_STUDENT_RELATION_UNCONFIRMED'); }
      }
    }
    snapshot() {
      this.rebuild(); this.checkReady();
      const aggregate = this.store.sourceDiagnostics();
      for (const kind of kinds) {
        const requestDetail = this.details?.[kind];
        if (aggregate[kind]) this.details[kind] = { ...aggregate[kind], researchCandidateRecords: this.pool[kind]?.length ?? null };
      }
      Object.assign(this.details, this.sharedDetails); Object.assign(this.observations, this.sharedObservations);
      return { readyAt: this.readyAt, readyLost: this.readyLost, pool: structuredClone(this.pool), details: structuredClone(this.details), filters: Object.fromEntries(kinds.map(kind => [kind, [...new Set([...this.entries.values()].filter(p => p.kind === kind).map(p => canonical(p.scope?.filters || null)))]])),
        observations: structuredClone(this.observations), issues: [...new Set([...this.events, ...this.store.issues().map(issue => issue.code)])], lateResponses: this.store.lateResponses };
    }
  }
  globalThis.__MESH_RESEARCH_MODEL__ = { kinds, canonical, difference, sourceSummary, compare, report, Ledger };
})();

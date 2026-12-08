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
  function applicability(s) {
    const value = s?.commentsApplicability;
    if (['applicable','not-applicable','unconfirmed'].includes(value?.status)) return { status: value.status, reason: /^[A-Z_]{1,60}$/.test(value.reason || '') ? value.reason : null };
    return { status: s?.commentsApplicable === true ? 'applicable' : s?.commentsApplicable === false ? 'not-applicable' : 'unconfirmed', reason: 'LEGACY_OR_MISSING_EVIDENCE' };
  }
  function commentApplicability(item, metadata) {
    const pe = value => String(value || '').trim().replace(/\s+/g,' ').toLocaleLowerCase('ru') === 'физическая культура';
    if (pe(item?.text) && typeof metadata?.subject_name==='string' && metadata.subject_name.trim() && !pe(metadata.subject_name)) return {status:'unconfirmed',reason:'METADATA_CONFLICT'};
    if (pe(metadata?.subject_name)) return { status:'applicable', reason:'METADATA_SUBJECT' };
    if (pe(item?.text)) return { status:'applicable', reason:'QUEUE_EXACT_SUBJECT' };
    if (typeof metadata?.subject_name === 'string' && metadata.subject_name.trim()) return { status:'not-applicable', reason:'METADATA_SUBJECT' };
    return { status:'unconfirmed', reason:'SUBJECT_NOT_PROVEN' };
  }
  const number = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
  function rosterSummary(v) { return { metadataObserved: v?.metadataObserved === true,
    sets: ['matched','different'].includes(v?.sets) ? v.sets : 'unconfirmed',
    profiles: number(v?.profiles), metadata: number(v?.metadata), onlyProfiles: number(v?.onlyProfiles), onlyMetadata: number(v?.onlyMetadata),
    coverage: 'unconfirmed-for-period', relation: ['PROFILE_ID_EQUALITY','STUDENT_ID_EQUALITY'].includes(v?.relation) ? v.relation : 'UNCONFIRMED_ID_DOMAIN' }; }
  function relationSummary(v) { return { confirmed: number(v?.confirmed), unassigned: number(v?.unassigned), coverage: 'observed-pairs-only', shape:['known-fields','unrecognized'].includes(v?.shape)?v.shape:'unconfirmed' }; }
  function switchSummary(v) { return { routeMatched:v?.routeMatched === true, routeChanged:v?.routeChanged===true, apiGroupMatched:v?.apiGroupMatched===true, metadataGroupMatched:v?.metadataGroupMatched===true, clicked:v?.clicked === true, targetFound:v?.targetFound === true,
    phase:['initial','find','click','route','confirm','prepare','snapshot'].includes(v?.phase) ? v.phase : null,
    code:safeCode(v?.code), cause:safeCode(v?.cause), apiOnly:v?.apiOnly === true, documentUnchanged:v?.documentUnchanged === true }; }
  function compareVariants(a={},b={}) {
    return Object.fromEntries([...new Set([...Object.keys(a),...Object.keys(b)])].filter(kind => kinds.includes(kind)).map(kind => {
      const left=a[kind] || [],right=b[kind] || [], signatures=[...new Set([...left,...right].map(v=>v.signature))];
      return [kind,signatures.map((signature,index)=>({ ordinal:index+1,...difference(left.find(v=>v.signature===signature)?.data,right.find(v=>v.signature===signature)?.data) }))];
    }));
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
    if (applicability(a).status === 'not-applicable' && applicability(b).status === 'not-applicable') categories.commentExport = { status: 'not-applicable', a: null, b: null, onlyA: null, onlyB: null };
    const sources = {};
    const filterStatus = kind => !a?.filters?.[kind]?.length || !b?.filters?.[kind]?.length ? 'unconfirmed' :
      canonical([...a.filters[kind]].sort()) === canonical([...b.filters[kind]].sort()) ? 'matched' : 'different';
    const categorySource = { students: 'studentProfiles', studentProfiles: 'studentProfiles', marks: 'marks', attendances: 'attendances',
      schedule: 'schedule', medicalRecommendations: 'medicalRecommendations', lessonComments: 'lessonComments' };
    for (const [category, kind] of Object.entries(categorySource)) if (filterStatus(kind) === 'different' && categories[category].status !== 'unavailable') categories[category].status = 'not-comparable';
    if (Object.values(categorySource).some(kind => filterStatus(kind) === 'different')) for (const key of ['calculations', 'finalTables']) if (categories[key].status !== 'unavailable') categories[key].status = 'not-comparable';
    for (const kind of [...kinds, ...dictionaryKinds]) sources[kind] = { filters: filterStatus(kind), A: sourceSummary(a?.details?.[kind]), B: sourceSummary(b?.details?.[kind]),
      observationsA: (a?.observations?.[kind] || []).map(sourceSummary), observationsB: (b?.observations?.[kind] || []).map(sourceSummary) };
    return { ordinal, period, categories, sources, commentsApplicable: [a,b].some(s => applicability(s).status === 'applicable') ? true : [a,b].every(s => applicability(s).status === 'not-applicable') ? false : null,
      commentsApplicability: { A: applicability(a), B: applicability(b) },
      roster: { A: rosterSummary(a?.roster), B: rosterSummary(b?.roster) },
      switch: { A: switchSummary(a?.switchOutcome), B: switchSummary(b?.switchOutcome) },
      homeworkRelations: Object.fromEntries([['A',a],['B',b]].map(([mode,s])=>[mode,{requestedIds:number(s?.homeworkRelations?.requestedIds),responseIds:number(s?.homeworkRelations?.responseIds),
        scheduleReferences:['null-or-absent','observed-array-of-ids','unrecognized-shape'].includes(s?.homeworkRelations?.scheduleReferences)?s.homeworkRelations.scheduleReferences:'unconfirmed',
        ownership:'unconfirmed',reason:'HOMEWORK_ID_RELATION_NOT_PROVEN'}])),
      responseTiming: Object.fromEntries([['A',a],['B',b]].map(([mode,s]) => [mode, { lastRequiredResponseMs: Number.isFinite(s?.lastRequiredResponseMs) ? s.lastRequiredResponseMs : null,
        lastObservedRequiredResponseMs: Number.isFinite(s?.lastObservedRequiredResponseMs) ? s.lastObservedRequiredResponseMs : null, coverage: s?.requiredResponsesObserved === true ? 'all-required-owned-responses-observed' : 'unconfirmed' }])),
      commentRelations: { A: relationSummary(a?.commentRelations), B: relationSummary(b?.commentRelations) },
      commentCapture: Object.fromEntries([['A',a],['B',b]].map(([mode,s])=>[mode,{ status:['partial','unavailable','not-captured'].includes(s?.commentCapture?.status)?s.commentCapture.status:'unconfirmed',
        reason:/^C(?:0[1-9]|1[0-6])$/.test(s?.commentCapture?.reason||'')?s.commentCapture.reason:null }])),
      filterVariants: compareVariants(a?.variants,b?.variants),
      A: { status: ['research-candidate','research-api-only'].includes(a?.status) ? a.status : 'missing', firstReadyMs: Number.isFinite(a?.firstReadyMs) ? a.firstReadyMs : null, readyLost: a?.readyLost === true, durationMs: Number.isFinite(a?.durationMs) ? a.durationMs : null, visibility: typeof a?.hidden === 'boolean' ? a.hidden ? 'hidden' : 'active' : 'unavailable' },
      B: { status: ['research-candidate','research-api-only'].includes(b?.status) ? b.status : 'missing', firstReadyMs: Number.isFinite(b?.firstReadyMs) ? b.firstReadyMs : null, readyLost: b?.readyLost === true, durationMs: Number.isFinite(b?.durationMs) ? b.durationMs : null, visibility: typeof b?.hidden === 'boolean' ? b.hidden ? 'hidden' : 'active' : 'unavailable' },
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
    const journals = run.queue.map((_, index) => compare(run.A?.[index], run.B?.[index], index + 1, periodConsistency !== 'different'));
    return { schema: 2, researchBuild: "ab-complex-2", baselineVariant: "legacy-with-attendance-page-guard", runId: run.runId, startedAt: run.startedAt, status: run.status,
      assessment: run.status !== 'completed' ? 'research-incomplete' : periodConsistency !== 'matched' || run.settingsStable === false ? 'not-comparable' :
        journals.some(row => Object.values(row.categories).some(category => category.status === 'not-comparable')) ? 'not-comparable' :
        journals.some(row => Object.values(row.categories).some(category => category.status === 'different')) ? 'differences-observed' :
        journals.some(row => ['students', 'marks', 'attendances', 'schedule', 'medicalRecommendations', 'calculations', 'finalTables', 'dom', 'stacked', 'domFinals', 'studentProfiles']
          .some(key => row.categories[key].status === 'unavailable') || row.commentsApplicable !== false && ['lessonComments', 'commentExport'].some(key => row.categories[key].status === 'unavailable')) ? 'insufficient-observations' : 'observed-match-with-unconfirmed-completeness',
      researchOnly: true, verifiedWorkingExport: false, completenessProvenByEquality: false,
      total: run.queue.length, totalMs: Number.isFinite(run.totalMs) ? run.totalMs : null, periodConsistency, journals, captureStartCoverage: 'unconfirmed', captureGapsObserved: run.captureGaps || 0, captureGapReasons: Object.fromEntries(Object.entries(run.captureGapReasons || {}).filter(([key,count])=> /^(BEFORE_CONTEXT|UNCLASSIFIED_ROUTE|INVALID_SCOPE|NON_GET|UNCLASSIFIED)\/(before-context|active)$/.test(key) && Number.isSafeInteger(count) && count>=0)),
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
    constructor(model, runId) { this.model = model; this.store = new model.IsolatedJournalStore(runId, { researchDependencies: true }); this.entries = new Map(); this.pool = {}; this.filters = new Map(); this.accessDenied = false; }
    begin(groupId) { this.context = this.store.begin(groupId); this.entries = new Map(); this.pool = {}; this.filters = new Map(); this.events = new Set(); this.sharedDetails = {}; this.sharedObservations = {}; this.readyTracking = false; this.readyAt = null; this.readyLost = false; this.responseTimes = new Map(); this.packetArrivalTimes = new Map(); this.metadata = null; return this.context; }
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
      if (packet.runId !== this.store.runId) return;
      if (packet.kind === 'groupMetadata') {
        const rows = Array.isArray(packet.payload) ? packet.payload : [packet.payload];
        const matches = rows.filter(row => this.model.id(row?.id) === this.context.groupId);
        if (packet.status === 200 && packet.parsed !== false && !packet.scope?.unrecognizedParameters && matches.length === 1 &&
            (packet.scope?.groupIds || []).includes(this.context.groupId)) this.metadata = structuredClone(matches[0]);
        else this.events.add('RESEARCH_METADATA_UNCONFIRMED');
        return;
      }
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
      const arrived=performance.timeOrigin+performance.now(); this.responseTimes.set(packet.kind,arrived); this.packetArrivalTimes.set(packet.requestId,arrived);
      this.entries.set(packet.requestId, structuredClone(packet));
      this.store.accept(packet);
      for (const source of Object.values(this.context.sources)) if (source.error) this.events.add(source.error);
      this.rebuild(); this.checkReady();
    }
    rebuild() {
      this.pool = {}; this.details = {}; this.observations = {}; this.events ||= new Set();
      const pagePools = {}, signatures = {}; this.variants = {}; this.commentRelations = null; this.validatedResponseTimes = new Map();
      for (const packet of this.entries.values()) {
        const trial = new this.model.IsolatedJournalStore(this.store.runId, { researchDependencies: true });
        const ctx = trial.begin(this.context.groupId);
        trial.operations.delete(ctx.operationId); ctx.operationId = this.context.operationId; trial.operations.set(ctx.operationId, ctx);
        ctx.period = this.context.period;
        for (const dependency of ['marks', 'studentProfiles']) if (dependency !== packet.kind) ctx.sources[dependency] = structuredClone(this.context.sources[dependency]);
        for (const [requestId,kind] of this.context.inFlight) if (['marks','studentProfiles'].includes(kind) && kind!==packet.kind) ctx.inFlight.set(requestId,kind);
        trial.accept(packet);
        const detail = trial.sourceDiagnostics()[packet.kind];
        this.details[packet.kind] = detail;
        const observations = this.observations[packet.kind] ||= [];
        const safe = sourceSummary(detail);
        if (!observations.some(value => canonical(sourceSummary(value)) === canonical(safe))) observations.push(detail);
        if (detail.error) this.events.add(detail.error);
        if (['ambiguous', 'error'].includes(detail.mappingStatus)) this.events.add('RESEARCH_OWNERSHIP_UNCONFIRMED');
        const signature = canonical(packet.scope?.filters || null);
        if (detail.mappingStatus === 'matched' && !detail.error) {
          const variants = this.variants[packet.kind] ||= [];
          let variant=variants.find(v=>v.signature===signature);
          if (!variant) { variant={signature,pages:new Map()}; variants.push(variant); }
          variant.pages.set(packet.scope?.page ?? packet.pagination?.page ?? 1,ctx.sources[packet.kind].data);
        }
        if (signatures[packet.kind] && signatures[packet.kind] !== signature) { this.events.add('RESEARCH_FILTER_SET_CHANGED'); continue; }
        if (packet.kind === 'lessonComments' && !detail.error && detail.mappingStatus !== 'matched' &&
            !packet.scope?.unrecognizedParameters && !packet.scope?.dateIssue && packet.parsed !== false && packet.status === 200 &&
            Array.isArray(packet.payload) && this.context.sources.marks.mappingStatus === 'matched' && this.context.sources.studentProfiles.mappingStatus === 'matched') {
          const knownStudents = new Set(this.context.sources.studentProfiles.data.map(row=>String(row.id ?? row.student_profile_id ?? row.studentProfileId)));
          const pairs = new Set(this.context.sources.marks.data.filter(row=>knownStudents.has(String(row.student_profile_id))).map(row=>row.student_profile_id+'|'+row.schedule_lesson_id));
          const lessons = new Set(packet.scope.lessonIds || []);
          const valid = row => this.model.id(row?.student_id) && this.model.id(row?.schedule_lesson_id) && typeof row.comment === 'string';
          const scoped = !packet.scope.groupIds?.length;
          this.commentRelations={confirmed:0,unassigned:packet.payload.length,shape:packet.payload.every(valid)?'known-fields':'unrecognized'};
          if (scoped && packet.payload.every(valid)) {
            const owned = packet.payload.filter(row=>lessons.has(String(row.schedule_lesson_id)) && pairs.has(row.student_id+'|'+row.schedule_lesson_id));
            this.commentRelations = { confirmed:owned.length, unassigned:packet.payload.length-owned.length,shape:'known-fields' };
            if (owned.length) (pagePools.lessonComments ||= new Map()).set(packet.scope.page ?? 1,owned);
            this.events.add('RESEARCH_COMMENT_RELATION_PARTIAL');
          }
        }
        if (detail.mappingStatus !== 'matched' || detail.error) continue;
        this.validatedResponseTimes.set(packet.kind,Math.max(this.validatedResponseTimes.get(packet.kind)||0,this.packetArrivalTimes.get(packet.requestId)));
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
      if (profiles.mappingStatus === 'matched' && !profiles.error) {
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
        if (aggregate[kind]) this.details[kind] = { ...aggregate[kind], researchCandidateRecords: this.pool[kind]?.length ?? null,
          ...(aggregate[kind].mappingStatus==='matched' && requestDetail && requestDetail.mappingStatus!=='matched' ?
            {mappingStatus:requestDetail.mappingStatus,mappingReason:requestDetail.mappingReason}: {}) };
      }
      Object.assign(this.details, this.sharedDetails); Object.assign(this.observations, this.sharedObservations);
      const profiles = this.pool.studentProfiles || [];
      const metadataIds = this.metadata?.student_ids;
      let roster={metadataObserved:!!this.metadata,profiles:profiles.length,sets:'unconfirmed'};
      if (Array.isArray(metadataIds) && metadataIds.every(v=>this.model.id(v))) {
        const meta=new Set(metadataIds.map(String));
        const profileIds=profiles.map(row=>String(row.id ?? row.student_profile_id ?? row.studentProfileId));
        const studentIds=profiles.map(row=>this.model.id(row.student_id));
        const ids=studentIds.every(Boolean) && studentIds.every(id=>meta.has(id)) ? studentIds : profileIds;
        const set=new Set(ids); const onlyProfiles=[...set].filter(id=>!meta.has(id)).length, onlyMetadata=[...meta].filter(id=>!set.has(id)).length;
        roster={...roster,metadata:meta.size,onlyProfiles,onlyMetadata,sets:!onlyProfiles&&!onlyMetadata&&ids.length===set.size&&meta.size===metadataIds.length?'matched':'different',relation:onlyProfiles||onlyMetadata?'UNCONFIRMED_ID_DOMAIN':ids===studentIds?'STUDENT_ID_EQUALITY':'PROFILE_ID_EQUALITY'};
      }
      const required=this.context.required, times=required.map(kind=>this.responseTimes.get(kind));
      const ownedTimes=required.map(kind=>Object.hasOwn(this.pool,kind)&&!aggregate[kind]?.error&&![...this.context.inFlight.values()].includes(kind)?this.validatedResponseTimes.get(kind):null);
      const lastRequiredResponseAt=ownedTimes.every(Number.isFinite)?Math.max(...ownedTimes):null;
      const observedTimes=times.filter(Number.isFinite);
      const homeworkPacket=[...this.entries.values()].filter(p=>p.kind==='homeworks').at(-1);
      const requestedIds=homeworkPacket?.scope?.filters?.ids?.flatMap(v=>String(v).split(','));
      const homeworkRows=Array.isArray(homeworkPacket?.payload)?homeworkPacket.payload:[];
      const refs=(this.pool.schedule||[]).flatMap(row=>[row.homeworks_to_give,row.homeworks_to_verify]).filter(v=>v!=null);
      const homeworkRelations={requestedIds:requestedIds?.every(v=>this.model.id(v))?new Set(requestedIds).size:null,
        responseIds:homeworkPacket?homeworkRows.filter(row=>this.model.id(row.id)).length:null,
        scheduleReferences:!refs.length?'null-or-absent':refs.every(v=>Array.isArray(v)&&v.every(id=>this.model.id(id)))?'observed-array-of-ids':'unrecognized-shape'};
      const variants=Object.fromEntries(Object.entries(this.variants).map(([kind,variants])=>[kind,variants.map(v=>({signature:v.signature,data:[...v.pages.values()].flat()}))]));
      return { roster, homeworkRelations, metadata:structuredClone(this.metadata), variants, commentRelations:this.commentRelations,
        lastRequiredResponseAt,lastObservedRequiredResponseAt:observedTimes.length?Math.max(...observedTimes):null,
        readyAt: this.readyAt, readyLost: this.readyLost, pool: structuredClone(this.pool), details: structuredClone(this.details), filters: Object.fromEntries(kinds.map(kind => [kind, [...new Set([...this.entries.values()].filter(p => p.kind === kind).map(p => canonical(p.scope?.filters || null)))]])),
        observations: structuredClone(this.observations), issues: [...new Set([...this.events, ...this.store.issues().map(issue => issue.code)])], lateResponses: this.store.lateResponses };
    }
  }
  globalThis.__MESH_RESEARCH_MODEL__ = { kinds, canonical, difference, sourceSummary, commentApplicability, rosterSummary, compare, report, Ledger };
})();

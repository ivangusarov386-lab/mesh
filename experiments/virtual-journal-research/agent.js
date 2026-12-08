(() => {
  const model = globalThis.__MESH_RESEARCH_MODEL__, vje = globalThis.__MESH_VIRTUAL_JOURNAL_MODEL__;
  const now = () => performance.timeOrigin + performance.now();
  const rpc = (type, fields = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('RESEARCH_WORKER_UNAVAILABLE')), 10000);
    chrome.runtime.sendMessage({ source: 'mesh-research', type, ...fields }, value => {
      clearTimeout(timer);
      if (chrome.runtime.lastError || !value) reject(Error('RESEARCH_WORKER_UNAVAILABLE')); else resolve(value);
    });
  });
  let accessStatus = null, pendingStatuses = [], hookConflict = false, pendingGaps = new Map();
  let boot, ledger, startedAt, snapshotSent = false, runningB = false, denied = false, stopped = false;
  let coreStarted = false, activated = false, controller = new AbortController();
  // Research-only bridge gate. A is original passthrough; B rejects untagged/old packets.
  window.__MESH_HELPER_VIRTUAL_ENGINE__ = { context: () => boot?.phase === 'B' && ledger ? {
    runId: ledger.context.runId, operationId: ledger.context.operationId, groupId: ledger.context.groupId,
  } : null };
  function fail(code) { if (!boot || stopped) return; stopped = true; controller.abort(); rpc(code === 'RESEARCH_ACCESS_DENIED' ? 'denied' : 'failure', { runId: boot.runId, code, status: accessStatus }).catch(() => {}); }
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.source === 'mesh-research-capture-gap') {
      const reason=['BEFORE_CONTEXT','NON_GET','UNCLASSIFIED_ROUTE','INVALID_SCOPE'].includes(event.data.reason)?event.data.reason:'UNCLASSIFIED';
      const phase=event.data.phase==='active'?'active':'before-context';
      if (boot) rpc('capture-gap', { runId:boot.runId, reason, phase }).catch(() => {});
      else { const key=reason+'/'+phase; pendingGaps.set(key,(pendingGaps.get(key)||0)+1); }
      return;
    }
    if (event.data?.source === 'mesh-research-conflict') { hookConflict = true; fail('RESEARCH_HOOK_CONFLICT'); return; }
    if (event.data?.source === 'mesh-research-access' && [401, 403].includes(event.data.status)) {
      denied = true; accessStatus = event.data.status; fail('RESEARCH_ACCESS_DENIED'); return;
    }
    if (event.data?.source === 'mesh-research-http-status' && Number.isInteger(event.data.status) && event.data.status >= 400 && event.data.status <= 599) {
      if (boot) rpc('network-status', { runId: boot.runId, status: event.data.status }).catch(() => {});
      else if (pendingStatuses.length < 100) pendingStatuses.push(event.data.status);
      return;
    }
    const packet = event.data;
    if (!ledger || stopped || packet?.source !== 'mesh-helper-vje' || packet.version !== 1 || packet.runId !== ledger.store.runId) return;
    if (!['request-start', 'response'].includes(packet.type)) return;
    try {
      if (JSON.stringify(packet).length > 8000000) { fail('RESEARCH_PACKET_LIMIT'); return; }
      if (packet.type === 'request-start') ledger.start(packet); else ledger.accept(packet);
      if (model.commentApplicability(boot.item, ledger.metadata).status==='applicable') { ledger.context.required=[...vje.requiredKinds,'lessonComments']; ledger.checkReady(); }
    } catch (error) { if (error?.code === 'RESEARCH_ACCESS_DENIED') fail(error.code); else ledger.events?.add('RESEARCH_PACKET_REJECTED'); }
  });
  async function activate() {
    const context = ledger.context;
    if (boot.phase === 'B') window.__MESH_HELPER_VIRTUAL_VIEW__?.reset(context.operationId);
    await new Promise((resolve, reject) => {
      const message = { source: 'mesh-helper-vje', type: 'context', version: 1, enabled: true,
        runId: context.runId, operationId: context.operationId, groupId: context.groupId, researchMode: boot.phase };
      const send = () => window.postMessage(message, location.origin);
      const finish = error => {
        clearTimeout(timer); window.removeEventListener('message', received); window.removeEventListener('mesh-vje-hook-ready', send);
        if (error) reject(error); else resolve();
      };
      const received = event => {
        const p = event.data;
        if (event.source === window && event.origin === location.origin && p?.source === 'mesh-helper-vje' && p.type === 'context-ready' && p.runId === context.runId && p.operationId === context.operationId) finish();
      };
      window.addEventListener('message', received); window.addEventListener('mesh-vje-hook-ready', send);
      const timer = setTimeout(() => finish(Error('RESEARCH_HOOK_UNAVAILABLE')), 2500); send();
    });
    activated = true;
  }
  function period() {
    const windows = [...new Set([...ledger.entries.values()].filter(p => p.kind === 'marks' &&
      p.scope?.groupIds?.length === 1 && String(p.scope.groupIds[0]) === ledger.context.groupId &&
      !p.scope.unrecognizedParameters && !p.scope.dateIssue && p.scope.dateFrom && p.scope.dateTo)
      .map(p => p.scope.dateFrom + '|' + p.scope.dateTo))];
    return windows.length === 1 ? { from: windows[0].split('|')[0], to: windows[0].split('|')[1], changed: false } : { changed: windows.length > 1 };
  }
  const commentRecords = snapshot => snapshot?.status === 'partial' ? Object.entries(snapshot.byStudent)
    .flatMap(([id, groups]) => groups.map(group => ({ id, text: group.text, count: group.count }))) : undefined;
  function assemble(result, extra, observed, issues, switchOutcome = null) {
    const raw = observed.pool;
    let dom = switchOutcome?.apiOnly ? [] : window.__MESH_RESEARCH_DOM__?.() || [];
    if (switchOutcome?.apiOnly) issues.push('RESEARCH_DOM_ROUTE_UNCONFIRMED');
    if (!dom.length) issues.push('RESEARCH_DOM_UNAVAILABLE');
    const knownStudents = new Set((extra.profiles || []).map(row => String(row.id ?? row.student_profile_id ?? row.studentProfileId)));
    if (dom.some(row => !knownStudents.has(row.id))) { dom = []; issues.push('RESEARCH_DOM_ROSTER_UNCONFIRMED'); }
    if (dom.length && dom.length !== knownStudents.size) issues.push('RESEARCH_DOM_PARTIAL');
    const candidate = boot.phase === 'B';
    const available = kind => !candidate || Object.hasOwn(raw, kind);
    if (result.lessonComments?.status === 'unavailable') issues.push('RESEARCH_COMMENTS_UNAVAILABLE');
    if (model.commentApplicability(boot.item, observed.metadata).status==='applicable' && !result.lessonComments) issues.push('RESEARCH_COMMENT_APPLICABILITY_MISMATCH');
    return {
      firstReadyMs: observed.readyAt == null ? null : Math.max(0, observed.readyAt - startedAt), readyLost: observed.readyLost,
      status: switchOutcome?.apiOnly ? 'research-api-only' : 'research-candidate', commentsApplicability: model.commentApplicability(boot.item, observed.metadata), switchOutcome,
      roster:observed.roster, homeworkRelations:observed.homeworkRelations, variants:observed.variants, commentRelations:observed.commentRelations,
      commentCapture:{status:result.lessonComments?.status || 'not-captured',reason:result.lessonComments?.reason},
      lastRequiredResponseMs:observed.lastRequiredResponseAt==null?null:Math.max(0,observed.lastRequiredResponseAt-startedAt),
      lastObservedRequiredResponseMs:observed.lastObservedRequiredResponseAt==null?null:Math.max(0,observed.lastObservedRequiredResponseAt-startedAt),
      requiredResponsesObserved:observed.lastRequiredResponseAt!=null, durationMs: now() - startedAt, hidden: document.hidden,
      data: { students: available('studentProfiles') ? result.students : undefined,
        marks: available('marks') ? result.marks : undefined, attendances: available('attendances') ? result.attendances : undefined,
        schedule: available('schedule') ? extra.schedule : undefined, studentProfiles: available('studentProfiles') ? extra.profiles : undefined,
        medicalRecommendations: available('medicalRecommendations') ? result.medicalRecommendations : undefined,
        lessonComments: raw.lessonComments, commentExport: commentRecords(result.lessonComments),
        calculations: vje.requiredKinds.every(available) ? window.__MESH_RESEARCH_CORE__.calculate(result, boot.settings?.finalGradeRanges) : undefined,
        dom: dom.length ? dom.map(row => ({ id: row.id, dom: row.dom, hybrid: row.hybrid, average: row.average })) : undefined,
        stacked: dom.length ? dom.map(row => ({ id: row.id, count: row.stackedCells })) : undefined,
        domFinals: dom.length ? dom.map(row => ({ id: row.id, final: row.final })) : undefined },
      html: { attributeCellsTestId: document.querySelectorAll('[data-test-id^="markCell-"]').length,
        attributeCellsLegacy: document.querySelectorAll('[data-test-component^="markCell-"]').length,
        uniqueMarkCells: new Set(document.querySelectorAll(':is([data-test-id^="markCell-"],[data-test-component^="markCell-"])')).size,
        recognizedRows: dom.length, expectedRoster: knownStudents.size },
      result, period: period(), filters: observed.filters, details: observed.details, observations: observed.observations,
      lateResponses: observed.lateResponses, issues: [...new Set([...observed.issues, ...issues])],
    };
  }
  async function saveA(batch) {
    if (!boot || boot.phase !== 'A' || snapshotSent || stopped) return;
    const result = batch?.results?.[boot.item.id];
    if ((!result && batch?.status!=='error') || batch.researchRunId !== boot.runId) return;
    snapshotSent = true;
    try {
      const extra = window.__MESH_RESEARCH_CORE__.extra();
      const observed = ledger.snapshot();
      const snapshot = result ? assemble(result, extra, observed, []) : {
        status:'unavailable', baselineCaptureFailed:true, period:period(), data:{}, details:observed.details, observations:observed.observations,
        roster:observed.roster, filters:observed.filters, commentsApplicability:model.commentApplicability(boot.item,observed.metadata),
        issues:[...observed.issues,'RESEARCH_BASELINE_CAPTURE_INCOMPLETE'], durationMs:now()-startedAt,
      };
      await rpc('snapshot', { runId: boot.runId, phase: 'A', index: boot.index, groupId: boot.item.id, snapshot });
    } catch { fail('RESEARCH_CAPTURE_UNAVAILABLE'); }
  }
  async function observeWindow(ms) {
    if (controller.signal.aborted) return;
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); controller.signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms); controller.signal.addEventListener('abort', done, { once: true });
    });
  }
  async function runB() {
    if (runningB || stopped || !boot || boot.phase !== 'B' || !window.__MESH_RESEARCH_CORE__) { return; }
    runningB = true;
    const switcher = new globalThis.__MESH_RESEARCH_SWITCHER__();
    let first = true;
    try {
      while (!stopped) {
        let route, switchOutcome, issues=[];
        try {
          route = await switcher.select(boot.item.id, first, controller.signal, boot.item.classLabel);
          switchOutcome={...switcher.trace,phase:'confirm'};
          ledger.store.confirm(ledger.context, route);
        } catch(error) {
          if (stopped) break;
          if (error?.code==='VJE_DOCUMENT_RELOADED') { fail('RESEARCH_DOCUMENT_RELOADED'); break; }
          const code = typeof error?.code==='string' && /^VJE_[A-Z_]{1,90}$/.test(error.code)?error.code:'VJE_SWITCH_DOM_ERROR';
          switchOutcome={...(switchOutcome||switcher.trace),code,apiOnly:true}; issues.push('RESEARCH_SWITCH_UNAVAILABLE',code);
        }
        await observeWindow(boot.observationMs);
        if (stopped) break;
        const observed=ledger.snapshot(); switchOutcome.apiGroupMatched=observed.details.marks?.mappingStatus==='matched'&&observed.details.studentProfiles?.mappingStatus==='matched';
        switchOutcome.metadataGroupMatched=!!observed.metadata; let snapshot;
        if (switchOutcome.apiOnly && !Object.keys(observed.pool).length) {
          snapshot={status:'unavailable',durationMs:now()-startedAt,period:period(),data:{},details:observed.details,observations:observed.observations,
            filters:observed.filters,roster:observed.roster,commentsApplicability:model.commentApplicability(boot.item,observed.metadata),
            switchOutcome,issues:[...observed.issues,...issues],lateResponses:observed.lateResponses};
        } else {
          try {
            switchOutcome.phase=switchOutcome.apiOnly?switchOutcome.phase:'prepare';
            const sources=Object.fromEntries(model.kinds.map(kind=>[kind,{data:observed.pool[kind]||[],status:'research-only'}]));
            const applicable=model.commentApplicability(boot.item,observed.metadata).status==='applicable';
            const comments=!switchOutcome.apiOnly&&applicable?await window.__MESH_HELPER_LESSON_COMMENTS__?.capture('Физическая культура'):null;
            window.__MESH_HELPER_VIRTUAL_VIEW__?.reset(ledger.context.operationId+'-research-snapshot');
            window.__MESH_HELPER_API__=Object.fromEntries(model.kinds.map(kind=>[kind,observed.pool[kind]||[]]));
            window.__MESH_HELPER_MARKS__={marks:observed.pool.marks||[]}; delete window.__MESH_HELPER_MARKS_DEBUG__;
            const result=window.__MESH_RESEARCH_CORE__.buildResult(boot.item,sources,comments);
            snapshot=assemble(result,{profiles:observed.pool.studentProfiles||[],schedule:observed.pool.schedule||[]},observed,issues,switchOutcome);
          } catch {
            snapshot={status:'unavailable',durationMs:now()-startedAt,period:period(),data:{},details:observed.details,observations:observed.observations,
              filters:observed.filters,roster:observed.roster,commentsApplicability:model.commentApplicability(boot.item,observed.metadata),
              switchOutcome:{...switchOutcome,phase:'prepare'},issues:[...observed.issues,...issues,'RESEARCH_PREPARE_UNAVAILABLE']};
          }
        }
        ledger.context.status='sealed'; ledger.context.sealedAt=now();
        const response=await rpc('snapshot',{runId:boot.runId,phase:'B',index:boot.index,groupId:boot.item.id,snapshot});
        if (!response.ok || !response.next) break;
        boot.index=response.next.index; boot.item=response.next.item;
        ledger.begin(boot.item.id); if (model.commentApplicability(boot.item,ledger.metadata).status==='applicable') ledger.context.required=[...vje.requiredKinds,'lessonComments'];
        ledger.trackReady(); startedAt=now(); activated=false; await activate(); first=false;
      }
    } catch { if (!stopped) fail('RESEARCH_CAPTURE_UNAVAILABLE'); }
  }
  async function ready() {
    if (!boot || !activated || stopped || !window.__MESH_RESEARCH_CORE__) return;
    window.__MESH_HELPER_FINAL_RANGES__ = boot.settings?.finalGradeRanges;
    if (window.__MESH_HELPER_LESSON_COMMENTS__?.isPhysicalEducation(boot.item.text)) ledger.context.required = [...vje.requiredKinds, 'lessonComments'];
    ledger.trackReady();
    if (boot.phase === 'A') {
      if (!coreStarted) { coreStarted = true; window.__MESH_RESEARCH_CORE__.resume().catch(() => fail('RESEARCH_CAPTURE_UNAVAILABLE')); }
    } else await runB();
  }
  window.addEventListener('mesh-research-core-ready', ready);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.meshResearchPrivate) {
      const run = changes.meshResearchPrivate.newValue;
      if (boot && (!run || run.runId !== boot.runId || run.status !== 'running')) { stopped = true; controller.abort(); }
    }
    if (changes.meshResearchBatch) saveA(changes.meshResearchBatch.newValue);
  });
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.source !== 'mesh-research' || message.type !== 'discover') return;
    const core = window.__MESH_RESEARCH_CORE__;
    if (!core) { respond({ queue: [] }); return; }
    const cards = core.collectMyClassesPage(); respond({ queue: cards.length ? cards : core.collectJournalsFromList() });
  });
  (async () => {
    // List pages have no active ownership; keep them passive for discovery.
    if (!/\/journal\/grade\/\d+\/?$/.test(location.pathname)) return;
    const attached = await rpc('attach', { origin: performance.timeOrigin });
    if (!attached.ok) return;
    boot = attached; startedAt = now();
    ledger = new model.Ledger(vje, boot.runId + '-' + boot.phase + (boot.phase === 'A' ? '-' + boot.index : ''));
    ledger.begin(boot.item.id);
    if (boot.phase==='A') ledger.store.confirm(ledger.context,boot.item.id);
    for (const status of pendingStatuses) await rpc('network-status', { runId: boot.runId, status }); pendingStatuses = [];
    for (const [key,count] of pendingGaps) { const [reason,phase]=key.split('/'); await rpc('capture-gap',{runId:boot.runId,reason,phase,count:Math.min(1000,count)}); } pendingGaps.clear();
    if (denied) { fail('RESEARCH_ACCESS_DENIED'); return; }
    if (hookConflict) { fail('RESEARCH_HOOK_CONFLICT'); return; }
    await activate(); await ready();
  })().catch(() => { if (boot) fail('RESEARCH_HOOK_UNAVAILABLE'); });
})();

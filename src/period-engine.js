// Pure period projection. Callers must supply independently verified selection,
// source coverage and freshness. No network, DOM assumptions or medical rules.
(() => {
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  const key = value => /^(?:[1-9]\d*)$/.test(String(value)) ? String(value) : null;
  function calendarDate(value) {
    let parts;
    if (Array.isArray(value) && value.length === 3 && value.every(Number.isInteger)) parts = value;
    else if (typeof value === 'string') {
      let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (m) parts = m.slice(1).map(Number);
      else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value))) parts = [Number(m[3]), Number(m[2]), Number(m[1])];
    }
    if (!parts) return null;
    const [y,m,d] = parts;
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    if (y < 100 || y > 9999 || m < 1 || m > 12 || d < 1 || d > [31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m-1]) return null;
    return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
  }
  const scopeKeys = ['groupId','academicYearId','session','revision'];
  const sameScope = (a,b) => scopeKeys.every(k => typeof a?.[k] === 'string' && a[k].length > 0 && a[k] === b?.[k]);
  class PeriodEngine {
    #periods = new Map(); #scope; #cache; #selected; #generation = 0; #final; #average;
    constructor({ dictionary, scope, finalPeriodId, averagePeriodId }) {
      if (!sameScope(scope,scope)) fail('CACHE_SCOPE_UNKNOWN');
      if (!key(dictionary?.id) || !Array.isArray(dictionary.periods) || !dictionary.periods.length) fail('PERIOD_DICTIONARY');
      for (const row of dictionary.periods) {
        const id = key(row.id), from = calendarDate(row.begin_date), to = calendarDate(row.end_date);
        if (!id || !from || !to || from > to || this.#periods.has(id) || row.deleted_at != null ||
            row.attestation_periods_schedule_id != null && String(row.attestation_periods_schedule_id) !== String(dictionary.id)) fail('PERIOD_DICTIONARY');
        this.#periods.set(id,{ id, from, to });
      }
      this.#scope = structuredClone(scope); this.#final = finalPeriodId || (row => row.attestation_period_id); this.#average = averagePeriodId;
    }
    select(periodId) {
      const next = this.#periods.get(key(periodId));
      if (next?.id !== this.#selected?.id) this.#generation++;
      this.#selected = next;
      if (!next) fail('PERIOD_UNKNOWN');
      return this.token();
    }
    token() {
      if (!this.#selected) fail('PERIOD_UNKNOWN');
      return { periodId:this.#selected.id, generation:this.#generation };
    }
    invalidate() { this.#cache = null; this.#generation++; }
    replace({ scope, data, evidence }) {
      this.invalidate();
      if (!sameScope(this.#scope,scope)) fail('CACHE_STALE');
      this.#cache = structuredClone({data,evidence});
    }
    snapshot(token = this.token()) {
      const current = this.token();
      if (token.periodId !== current.periodId || token.generation !== current.generation) fail('PERIOD_CHANGED');
      const {from,to} = this.#selected;
      const required = ['marks','studentProfiles','schedule','attendances','medicalRecommendations'];
      const data = this.#cache?.data, evidence = this.#cache?.evidence;
      if (!data || required.some(k=>!Array.isArray(data[k]))) fail('DATA_INCOMPLETE');
      for (const [kind,rows] of Object.entries(data)) {
        if (!Array.isArray(rows) || !['marks','studentProfiles','schedule','attendances','medicalRecommendations','finalMarks','averageMarks','lessonComments'].includes(kind)) fail('SOURCE_UNSUPPORTED');
        const proof = evidence?.[kind];
        if (proof?.complete !== true || !calendarDate(proof.from) || !calendarDate(proof.to) || calendarDate(proof.from) > from || calendarDate(proof.to) < to) fail('DATA_INCOMPLETE');
      }
      return this.projectObserved(data);
    }
    // Projection alone is not proof of API completeness. Legacy collectors retain
    // their own readiness/ownership guards; snapshot() remains the strict API.
    projectObserved(data) {
      const current = this.token();
      const {from,to} = this.#selected;
      const inside = value => {
        const date = calendarDate(value);
        if (!date) fail('DATE_UNKNOWN');
        return date >= from && date <= to;
      };
      const lessons = new Map();
      for (const row of data.schedule) {
        const id = key(row.id);
        if (!id || lessons.has(id)) fail('LESSON_AMBIGUOUS');
        lessons.set(id,inside(row.date));
      }
      const byLesson = row => {
        const id = key(row.schedule_lesson_id);
        if (!lessons.has(id)) fail('LESSON_UNKNOWN');
        return lessons.get(id);
      };
      const byPeriod = (row,adapter) => {
        const id = typeof adapter === 'function' && key(adapter(row));
        if (!id || !this.#periods.has(id)) fail('FINAL_PERIOD_UNKNOWN');
        return id === current.periodId;
      };
      const result = {}, unmapped = {};
      for (const [kind,rows] of Object.entries(data)) {
        result[kind] = rows.filter(row => {
          if (kind === 'studentProfiles') return true;
          if (kind === 'marks' || kind === 'lessonComments') return byLesson(row);
          if (kind === 'schedule' || kind === 'attendances' || kind === 'medicalRecommendations') return inside(row.date);
          return byPeriod(row,kind === 'finalMarks' ? this.#final : this.#average);
        });
      }
      result.studentProfiles = result.studentProfiles.map(profile => ({ ...profile,
        ...(profile.final_marks ? { final_marks: profile.final_marks.filter(row => byPeriod(row,this.#final)) } : {}) }));
      const students = new Set(result.studentProfiles.map(row=>key(row.id ?? row.student_profile_id ?? row.studentProfileId)));
      if (students.has(null) || students.size !== result.studentProfiles.length) fail('PROFILE_AMBIGUOUS');
      // Do not infer historical membership. Quarantine selected-period marks only.
      for (const kind of ['marks','finalMarks','averageMarks','attendances','medicalRecommendations','lessonComments']) {
        if (!result[kind]) continue;
        const student = row => key(kind === 'lessonComments' ? row.student_id :
          row.student_profile_id ?? row.studentProfileId ?? row.student_profile?.id ?? row.student?.id);
        unmapped[kind] = result[kind].filter(row=>!students.has(student(row)));
        result[kind] = result[kind].filter(row=>students.has(student(row)));
      }
      return structuredClone({ status:Object.values(unmapped).some(rows=>rows.length)?'unmapped':'ready', period:{...this.#selected}, data:result, unmapped });
    }
  }
  function projectVirtual({ selection, dictionary, sources, context, scope }) {
    if (!selection || !key(selection.periodId)) fail('VJE_PERIOD_UNKNOWN');
    if (selection.dictionaryId != null && key(selection.dictionaryId) !== key(dictionary?.id)) fail('VJE_PERIOD_DICTIONARY_MISMATCH');
    if (selection.academicYearId != null && key(selection.academicYearId) !== key(scope?.academicYearId)) fail('VJE_PERIOD_SCOPE_MISMATCH');
    const engine = new PeriodEngine({ dictionary, scope });
    engine.select(selection.periodId);
    const data = {}, evidence = {};
    for (const kind of ['marks','studentProfiles','schedule','attendances','medicalRecommendations','lessonComments']) {
      const source = sources[kind];
      if (!source || !['empty','nonempty'].includes(source.status)) {
        if (kind === 'lessonComments' && !context.required.includes(kind)) continue;
        fail('VJE_DATA_INCOMPLETE');
      }
      data[kind] = source.data;
      const range = context.sources[kind].fetchRange;
      // Profiles and lesson-keyed comments have no independent date interval.
      // Their coverage is established by complete roster / lesson joins.
      const fetchRange = context.fetchRange ?? context.period;
      evidence[kind] = { complete: source.completenessMethod != null,
        from: kind === 'studentProfiles' || kind === 'lessonComments' ? fetchRange?.from : range?.from,
        to: kind === 'studentProfiles' || kind === 'lessonComments' ? fetchRange?.to : range?.to };
    }
    engine.replace({ scope, data, evidence });
    const projected = engine.snapshot();
    if (projected.status !== 'ready') fail('VJE_STUDENT_MISMATCH');
    return { ...projected, sources:Object.fromEntries(Object.entries(projected.data).map(([kind,rows])=>[kind,{...sources[kind],data:rows}])) };
  }
  const FILTER = '[data-test-id="JournalControlPanelFiltersPopupSelectFilterBy-selectSingleChoiseOptionText"]';
  const TOPICS = 'li[data-test-id^="JournalControlPanelFiltersPopupTopic-"]';
  const SAVE = '[data-test-id="JournalControlPanelFiltersPopupSave"]';
  function readPeriodMenu(document) {
    const filter = document.querySelector(FILTER);
    if (!filter || filter.textContent.trim() !== 'Аттестационный период') return null;
    const rows = [...document.querySelectorAll(TOPICS)];
    if (!rows.length) return null;
    const ids = [], seen = new Set();
    for (const row of rows) {
      const id = key(row.getAttribute('data-test-id')?.match(/^JournalControlPanelFiltersPopupTopic-(\d+)$/)?.[1]);
      const input = row.querySelector('input[type="checkbox"]');
      if (!id || !input || seen.has(id)) fail('VJE_PERIOD_MENU_INVALID');
      seen.add(id);
      if (input.checked === true) ids.push(id);
    }
    return ids;
  }
  function calendarPeriod(dictionary, today) {
    const date = calendarDate(today);
    if (!date) fail('VJE_PERIOD_DATE_UNKNOWN');
    // Validate the entire dictionary before trusting any candidate.
    new PeriodEngine({dictionary,scope:{groupId:'calendar',academicYearId:'calendar',session:'calendar',revision:'calendar'}});
    const rows = dictionary.periods.filter(row => calendarDate(row.begin_date) <= date && calendarDate(row.end_date) >= date);
    // A year can coexist with terms; prefer a unique strictly smaller interval.
    const candidates = rows.filter(row => !dictionary.periods.some(other => other !== row &&
      calendarDate(other.begin_date) >= calendarDate(row.begin_date) && calendarDate(other.end_date) <= calendarDate(row.end_date) &&
      (calendarDate(other.begin_date) > calendarDate(row.begin_date) || calendarDate(other.end_date) < calendarDate(row.end_date))));
    if (candidates.length !== 1) fail(candidates.length ? 'VJE_PERIOD_MULTIPLE' : 'VJE_PERIOD_UNKNOWN');
    return key(candidates[0].id);
  }
  class AppliedPeriodSelection {
    constructor() { this.group = null; this.epoch = 0; this.revision = 0; this.applied = null; this.pending = null; }
    route(group) {
      if (group !== this.group) { this.group = group; this.applied = this.pending = null; this.revision++; this.epoch++; }
    }
    apply(document, group) {
      this.route(group);
      const previous = this.applied;
      this.applied = this.pending = null;
      this.revision++;
      const ids = readPeriodMenu(document);
      const unchanged = ids && previous && ids.length === previous.length && ids.every((id,index) => id === previous[index]);
      this.pending = {ids:ids || [], updated:!!unchanged};
      return true;
    }
    updated(group) {
      this.route(group);
      if (this.pending) this.pending.updated = true;
    }
    confirm(group, ready = false) {
      this.route(group);
      if (this.pending && this.pending.updated && ready) {
        this.applied = this.pending.ids;
        this.pending = null;
      }
    }
    handoff(group) {
      this.route(group);
      if (this.pending) fail('VJE_PERIOD_APPLY_PENDING');
      if (!this.applied || this.applied.length === 0) fail('VJE_PERIOD_UNKNOWN');
      if (this.applied.length !== 1) fail('VJE_PERIOD_MULTIPLE');
      return {groupId:group,periodId:this.applied[0],revision:this.revision};
    }
    resolve(dictionary, group, {ready=false} = {}) {
      this.route(group);
      if (this.pending) {
        if (!this.pending.updated || !ready) fail('VJE_PERIOD_APPLY_PENDING');
        this.applied = this.pending.ids;
        this.pending = null;
      }
      if (!this.applied) fail('VJE_PERIOD_UNKNOWN');
      if (this.applied.length !== 1) fail(this.applied.length ? 'VJE_PERIOD_MULTIPLE' : 'VJE_PERIOD_UNKNOWN');
      const id = this.applied[0];
      if (!dictionary?.periods?.some(row => key(row.id) === id)) fail('VJE_PERIOD_DICTIONARY_MISMATCH');
      return id;
    }
  }
  globalThis.__MESH_PERIOD_ENGINE__ = Object.freeze({ PeriodEngine, calendarDate, projectVirtual, readPeriodMenu, calendarPeriod, AppliedPeriodSelection, SAVE });
})();

const SLICES = {
  studentProfiles: "studentProfiles",
  marks: "marks",
  attendances: "attendances",
  schedule: "scheduleItems",
  homeworks: "homeworks",
  homeworkAbsences: "homeworkAbsences",
  lessonComments: "lessonComments",
  medicalRecommendations: "emiasMedicalRecommendations",
  physicalMedicalGroups: "healthGroups",
  attestationPeriods: "attestationPeriods",
  periods: "schedulePeriods",
  averageMarks: "averageMarks",
};

/** Read only named journal slices. Never traverse auth or unknown Redux slices.
 * apiStatus is deliberately not interpreted as a server completeness indicator.
 */
export function readLoadedJournalSources(journal, { includePhysicalMedicalGroups = false } = {}) {
  return Object.fromEntries(Object.entries(SLICES).map(([name, sliceName]) => {
    if (name === "physicalMedicalGroups" && !includePhysicalMedicalGroups) {
      return [name, { status: "not-required", data: null }];
    }
    const slice = journal?.[sliceName];
    let status = "unavailable";
    if (slice?.apiError != null) status = "error";
    else if (Array.isArray(slice?.apiData)) status = "loaded-cache";
    return [name, { status, data: status === "loaded-cache" ? structuredClone(slice.apiData) : null }];
  }));
}

export function verifyJournalSelection(group, selectedGroupId, pathname) {
  const match = pathname.match(/^\/teacher\/study-process\/journal\/grade\/(\d+)\/?$/);
  if (!match || String(selectedGroupId) !== group.groupId) {
    throw new Error("journal-selection-mismatch");
  }
  return { ...group, journalId: match[1] };
}

/**
 * Prepare the existing teacher result using unchanged core capture/calculation
 * functions. Every source remains a cache observation; this is never a full report.
 * coreFactory is supplied by the local probe built from the reviewed core file.
 */
export function prepareLoadedJournal({ group, sources, coreFactory, commentsSnapshot = null }) {
  if (!group.journalId) throw new Error("journal-selection-unverified");
  const required = ["studentProfiles", "marks", "attendances", "schedule", "medicalRecommendations"];
  if (required.some(name => sources[name]?.status !== "loaded-cache")) {
    throw new Error("required-cache-unavailable");
  }
  const api = Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, source.data]));
  for (const record of [...api.marks, ...api.schedule]) {
    if (String(record.group_id) !== group.groupId) throw new Error("record-group-unverified");
  }
  const core = coreFactory(api);
  const students = api.studentProfiles.map(profile => ({
    id: core.getProfileId(profile), name: core.getProfileName(profile),
  })).filter(student => student.id);
  if (new Set(students.map(student => student.id)).size !== students.length) {
    throw new Error("duplicate-students");
  }
  const lessonDates = core.captureLessonDates();
  const result = {
    text: group.subject,
    classLabel: group.classUnitName,
    count: api.marks.length,
    marks: api.marks,
    students,
    attendances: api.attendances,
    medicalRecommendations: api.medicalRecommendations,
    lessonDates,
    heldLessons: core.countHeldLessons(),
    ...(commentsSnapshot ? { lessonComments: commentsSnapshot } : {}),
    capturedAt: Date.now(),
  };
  return {
    status: "partial-cache",
    result,
    // Preserve unadapted sources, including student/lesson comment keys and finals
    // inside profiles. No guessed joins or interpretation of medical "O".
    sources,
    metrics: students.map(student => ({
      studentId: student.id,
      grades: core.expandGradeValues(result.marks, student.id),
      average: core.averageForStudent(result.marks, student.id),
      attendance: core.attendanceForStudent(result.attendances, student.id,
        result.heldLessons, result.medicalRecommendations, lessonDates),
    })),
  };
}

/** Aggregate comparisons only. Both inputs stay in the local browser's memory. */
export function compareJournalResults(oldResult, prepared) {
  const fields = ["text", "classLabel", "count", "marks", "students", "attendances",
    "medicalRecommendations", "lessonDates", "heldLessons", "lessonComments"];
  return fields.map(field => ({
    field,
    equal: JSON.stringify(oldResult[field]) === JSON.stringify(prepared.result[field]),
  }));
}

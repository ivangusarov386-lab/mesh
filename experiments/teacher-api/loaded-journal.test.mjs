import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

function probe() {
  const code = execFileSync(process.execPath, ["experiments/teacher-api/build-devtools-probe.mjs"], { encoding: "utf8" });
  const sandbox = { URLSearchParams, console, structuredClone };
  vm.runInNewContext(code, sandbox);
  return sandbox.meshTeacherProbe;
}
const p = probe();
const group = { groupId: "401", subject: "Тестовый предмет", classUnitName: "5 Тест" };
const journal = {
  studentProfiles: { apiData: [{ id: 101, short_name: "Тестовый ученик" }] },
  marks: { apiData: [{ group_id: 401, student_profile_id: 101, name: "4", weight: 3 },
    { group_id: 401, student_profile_id: 101, name: "5", weight: 1 }] },
  attendances: { apiData: [] },
  scheduleItems: { apiData: [{ id: 2001, group_id: 401, date: [2020, 9, 1] }] },
  emiasMedicalRecommendations: { apiData: [] },
  lessonComments: { apiData: [{ student_id: 101, schedule_lesson_id: 2001, comment: "Вымышленный текст" }] },
};

test("journal ID is verified independently and can differ from group ID", () => {
  const bound = p.verifyJournalSelection(group, 401, "/teacher/study-process/journal/grade/999");
  assert.equal(bound.journalId, "999");
  assert.throws(() => p.verifyJournalSelection(group, 402, "/teacher/study-process/journal/grade/401"));
});

test("loaded Redux cache produces teacher contract using original weighted core", () => {
  const sources = p.readLoadedJournalSources(journal);
  const bound = p.verifyJournalSelection(group, 401, "/teacher/study-process/journal/grade/999");
  const out = p.prepareLoadedJournal({ group: bound, sources });
  assert.equal(out.status, "partial-cache");
  assert.equal(out.result.heldLessons, 1);
  assert.equal(out.result.count, 2);
  assert.equal(out.metrics[0].average.count, 4);
  assert.equal(out.metrics[0].average.avg, 4.25);
  assert.equal(out.sources.lessonComments.data[0].schedule_lesson_id, 2001);
  assert.equal(out.sources.homeworks.status, "unavailable");
  assert.equal("lessonComments" in out.result, false);
  assert.ok(p.compareJournalResults(out.result, out).every(row => row.equal));
});

test("missing and errored data never become valid empty data; wrong group blocks preparation", () => {
  const bound = p.verifyJournalSelection(group, 401, "/teacher/study-process/journal/grade/999");
  const broken = p.readLoadedJournalSources({ ...journal, marks: { apiData: [], apiError: "denied" } });
  assert.equal(broken.marks.status, "error");
  assert.equal(broken.marks.data, null);
  assert.throws(() => p.prepareLoadedJournal({ group: bound, sources: broken }));
  const mixed = p.readLoadedJournalSources({ ...journal, scheduleItems: { apiData: [{ group_id: 402 }] } });
  assert.throws(() => p.prepareLoadedJournal({ group: bound, sources: mixed }));
  assert.throws(() => p.prepareLoadedJournal({ group, sources: p.readLoadedJournalSources(journal) }));
});

test("loaded teacher assignments share HTTP normalization and keep journal ID unknown", () => {
  const groups = p.normalizeLoadedTeacherGroups({
    profile: { assigned_group_ids: [401] }, academicYearId: 301,
    groups: [{ id: 401, subject_id: 501, class_level_id: 601, academic_year_id: 301 }],
  });
  assert.equal(groups[0].journalId, null);
});

test("cache snapshot is isolated from later Redux mutation and optional health data is omitted", () => {
  const local = structuredClone(journal);
  const sources = p.readLoadedJournalSources(local);
  local.marks.apiData.push({ group_id: 402 });
  assert.equal(sources.marks.data.length, 2);
  assert.equal(sources.physicalMedicalGroups.status, "not-required");
});

test("generated probe retains core comment grouping, lesson binding and unavailable status", () => {
  const code = execFileSync(process.execPath, ["experiments/teacher-api/build-devtools-probe.mjs"], { encoding: "utf8" });
  const store = { getState: () => ({ JR_GradeJournal: { journal: {
    lessonComments: { apiStatus: "observed", apiError: null, apiData: [
      { student_id: 101, schedule_lesson_id: 2001, comment: "Вымышленный текст" },
      { student_id: 101, schedule_lesson_id: 2002, comment: "Другой урок" },
    ] },
  } } }) };
  const cell = {
    getAttribute: () => "markCell-101_2001_1",
    __reactFiber$test: { memoizedProps: { value: { store } } },
  };
  const sandbox = { URLSearchParams, structuredClone,
    location: { pathname: "/teacher/study-process/journal/grade/999", search: "" },
    document: { querySelectorAll: () => [cell] } };
  vm.runInNewContext(code, sandbox);
  const localProbe = sandbox.meshTeacherProbe;
  const snapshot = localProbe.captureComments();
  assert.equal(snapshot.status, "partial");
  assert.equal(localProbe.formatComments(snapshot, 101), "1 — Вымышленный текст");
  assert.equal(localProbe.formatComments({ status: "unavailable", reason: "C06" }, 101), "Данные недоступны [C06]");
  assert.equal(localProbe.journalFromCell(cell).lessonComments.apiData.length, 2);
});

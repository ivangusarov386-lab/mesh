import assert from "node:assert/strict";
import test from "node:test";
import { collectTeacherGroups } from "./teacher-group-collector.mjs";

const context = { profileId: 101, schoolId: 201, academicYearId: 301 };
const group = {
  id: 401,
  subject_id: 501,
  subject_name: "Тестовый предмет",
  class_level_id: 601,
  class_unit_id: 701,
  class_unit_ids: [701, 702],
  academic_year_id: 301,
  periods_schedule_id: 801,
  attestation_periods_schedule_id: 901,
};

function reply(payload, status = 200) {
  return { status, json: async () => payload };
}

function scenario(...responses) {
  const calls = [];
  return {
    calls,
    run(options = {}) {
      return collectTeacherGroups({
        ...context,
        ...options,
        transport(request) {
          calls.push(request);
          assert.ok(responses.length, "Unexpected request");
          return responses.shift();
        },
      });
    },
  };
}

test("requests assigned groups in one batch and projects only collection context", async () => {
  const secondGroup = { ...group, id: 402, class_unit_id: null, attestation_periods_schedule_id: null };
  const flow = scenario(
    reply({ assigned_group_ids: [401, "402", "401"], group_ids: [], replacement_groups_ids: [403] }),
    reply([secondGroup, { ...group, student_ids: [999] }]),
  );
  const groups = await flow.run();

  assert.deepEqual(flow.calls.map(({ method, path, query }) => [method, path, query.toString()]), [
    ["GET", "/api/ej/core/teacher/v1/teacher_profiles/101", "with_assigned_groups=true&with_replacement_groups=true"],
    ["GET", "/api/ej/plan/teacher/v1/groups", "group_ids=401%2C402&academic_year_id=301&school_id=201&with_periods_schedule_id=true"],
  ]);
  assert.deepEqual(groups.map(item => item.groupId), ["401", "402"]);
  assert.deepEqual(groups[0], {
    groupId: "401", journalId: "401", subjectId: "501", subject: "Тестовый предмет",
    name: null, classUnitName: null, classLevelId: "601", classUnitId: "701",
    classUnitIds: ["701", "702"], academicYearId: "301",
    periodsScheduleId: "801", attestationPeriodsScheduleId: "901",
  });
  assert.equal(groups[1].attestationPeriodsScheduleId, null);
});

test("valid empty assignments skip metadata; a missing assignment field is an error", async () => {
  const empty = scenario(reply({ assigned_group_ids: [], replacement_groups_ids: [401] }));
  assert.deepEqual(await empty.run(), []);
  assert.equal(empty.calls.length, 1);
  await assert.rejects(scenario(reply({ group_ids: [] })).run(), { code: "invalid-payload", source: "profile" });
});

test("rejects incomplete, unexpected, duplicate and wrong-year metadata", async () => {
  for (const [payload, code] of [
    [[], "incomplete-groups"],
    [[group, { ...group, id: 402 }], "invalid-payload"],
    [[group, group], "invalid-payload"],
    [[{ ...group, academic_year_id: 302 }], "invalid-payload"],
    [[{ ...group, class_unit_ids: [null] }], "invalid-payload"],
    [{ data: [group] }, "invalid-payload"],
  ]) {
    await assert.rejects(scenario(reply({ assigned_group_ids: [401] }), reply(payload)).run(),
      { code, source: "groups" });
  }
});

test("401 and 403 terminate collection; other HTTP and JSON errors are distinct", async () => {
  const deniedProfile = scenario({ status: 401 });
  await assert.rejects(deniedProfile.run(), { code: "access-denied", status: 401, source: "profile" });
  assert.equal(deniedProfile.calls.length, 1);
  const deniedGroups = scenario(reply({ assigned_group_ids: [401] }), { status: 403 });
  await assert.rejects(deniedGroups.run(), { code: "access-denied", status: 403, source: "groups" });
  assert.equal(deniedGroups.calls.length, 2);
  await assert.rejects(scenario({ status: 500 }).run(), { code: "http-error", status: 500 });
  await assert.rejects(scenario({ status: 200, json: async () => JSON.parse("[") }).run(),
    { code: "invalid-json", source: "profile" });
});

test("requires explicit context and propagates abort without continuing", async () => {
  const empty = scenario();
  await assert.rejects(empty.run({ profileId: "../other" }), TypeError);
  const controller = new AbortController();
  const flow = scenario({
    status: 200,
    async json() {
      controller.abort();
      return { assigned_group_ids: [401] };
    },
  });
  await assert.rejects(flow.run({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(flow.calls[0].signal, controller.signal);
  assert.equal(flow.calls.length, 1);
  await assert.rejects(empty.run({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(empty.calls.length, 0);
});

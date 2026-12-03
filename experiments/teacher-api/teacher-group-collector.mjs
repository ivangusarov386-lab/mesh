const CORE = "/api/ej/core/teacher/v1";
const GROUPS = "/api/ej/plan/teacher/v1/groups";

export class TeacherGroupCollectionError extends Error {
  constructor(code, source, status) {
    super(`Teacher group collection failed (${source}: ${code})`);
    this.name = "TeacherGroupCollectionError";
    this.code = code;
    this.source = source;
    this.status = status;
  }
}

function id(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value);
  return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? text : null;
}

function requiredId(value, field) {
  const normalized = id(value);
  if (!normalized) throw new TypeError(`${field} must be a positive integer ID`);
  return normalized;
}

async function getJson(transport, path, query, source, signal) {
  signal?.throwIfAborted();
  const response = await transport({ method: "GET", path, query, signal });
  signal?.throwIfAborted();
  if (response.status === 401 || response.status === 403) {
    throw new TeacherGroupCollectionError("access-denied", source, response.status);
  }
  if (response.status < 200 || response.status >= 300 || !Number.isInteger(response.status)) {
    throw new TeacherGroupCollectionError("http-error", source, response.status);
  }
  try {
    const payload = await response.json();
    signal?.throwIfAborted();
    return payload;
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === "AbortError") throw error;
    throw new TeacherGroupCollectionError("invalid-json", source, response.status);
  }
}

function assignedGroupIds(profile) {
  const assigned = profile?.assigned_group_ids;
  if (!Array.isArray(assigned) || assigned.some(value => !id(value))) {
    throw new TeacherGroupCollectionError("invalid-payload", "profile");
  }
  return [...new Set(assigned.map(id))];
}

function normalizeGroups(payload, assigned, year) {
  if (!Array.isArray(payload)) {
    throw new TeacherGroupCollectionError("invalid-payload", "groups");
  }
  const expected = new Set(assigned);
  const groups = new Map();
  for (const raw of payload) {
    const groupId = id(raw?.id);
    const subjectId = id(raw?.subject_id);
    const classLevelId = id(raw?.class_level_id);
    if (!expected.has(groupId) || groups.has(groupId) || !subjectId || !classLevelId
        || id(raw.academic_year_id) !== year) {
      throw new TeacherGroupCollectionError("invalid-payload", "groups");
    }

    const classUnitIds = raw.class_unit_ids ?? [];
    const classUnitId = id(raw.class_unit_id);
    const periodsScheduleId = id(raw.periods_schedule_id);
    const attestationPeriodsScheduleId = id(raw.attestation_periods_schedule_id);
    if (!Array.isArray(classUnitIds) || classUnitIds.some(value => !id(value))
        || (raw.class_unit_id != null && !classUnitId)
        || (raw.periods_schedule_id != null && !periodsScheduleId)
        || (raw.attestation_periods_schedule_id != null && !attestationPeriodsScheduleId)) {
      throw new TeacherGroupCollectionError("invalid-payload", "groups");
    }

    groups.set(groupId, {
      groupId,
      journalId: null,
      subjectId,
      subject: typeof raw.subject_name === "string" ? raw.subject_name : null,
      name: typeof raw.name === "string" ? raw.name : null,
      classUnitName: typeof raw.class_unit_name === "string" ? raw.class_unit_name : null,
      classLevelId,
      classUnitId,
      classUnitIds: classUnitIds.map(id),
      academicYearId: year,
      periodsScheduleId,
      attestationPeriodsScheduleId,
    });
  }
  if (groups.size !== expected.size) {
    throw new TeacherGroupCollectionError("incomplete-groups", "groups");
  }
  return assigned.map(groupId => groups.get(groupId));
}

/** Normalize only data already loaded by the application; performs no requests. */
export function normalizeLoadedTeacherGroups({ profile, groups, academicYearId }) {
  return normalizeGroups(groups, assignedGroupIds(profile), requiredId(academicYearId, "academicYearId"));
}

/**
 * The caller supplies verified context and a supported session transport.
 * transport(request) returns a Response-like object with status and json().
 * This module does not access browser state, credentials or stable stores.
 */
export async function collectTeacherGroups({ transport, profileId, schoolId, academicYearId, signal }) {
  if (typeof transport !== "function") throw new TypeError("A session transport is required");
  const teacher = requiredId(profileId, "profileId");
  const school = requiredId(schoolId, "schoolId");
  const year = requiredId(academicYearId, "academicYearId");

  const profile = await getJson(transport, `${CORE}/teacher_profiles/${teacher}`, new URLSearchParams({
    with_assigned_groups: "true",
    with_replacement_groups: "true",
  }), "profile", signal);
  const assigned = assignedGroupIds(profile);
  if (!assigned.length) return [];

  const payload = await getJson(transport, GROUPS, new URLSearchParams({
    group_ids: assigned.join(","),
    academic_year_id: year,
    school_id: school,
    with_periods_schedule_id: "true",
  }), "groups", signal);
  return normalizeGroups(payload, assigned, year);
}

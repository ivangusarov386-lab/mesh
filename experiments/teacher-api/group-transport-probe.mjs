import { normalizeLoadedTeacherGroups } from "./teacher-group-collector.mjs";

/**
 * One same-origin request using browser-managed credentials.
 * Authorization compatibility is established only by the owner's real run.
 * The return value deliberately contains no response data or identifiers.
 */
export async function probeGroupTransport({
  groupId,
  request = globalThis.fetch.bind(globalThis),
  clock = () => performance.now(),
  timeoutMs = 15000,
}) {
  const startedAt = clock();
  let httpStatus = null;
  const report = structure => ({
    httpStatus,
    durationMs: Math.max(0, Math.round(clock() - startedAt)),
    structure,
  });
  if (!/^[1-9]\d*$/.test(String(groupId)) || !Number.isSafeInteger(Number(groupId))) {
    return report("INVALID_GROUP_ID");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await request(
      "https://school.mos.ru/api/ej/plan/teacher/v1/groups/" + groupId,
      {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      },
    );
    httpStatus = response.status;
    if (httpStatus === 401 || httpStatus === 403) return report("ACCESS_DENIED_STOPPED");
    if (httpStatus !== 200) return report("HTTP_ERROR_NOT_VALIDATED");

    const contentType = response.headers.get("content-type") || "";
    if (!/^application\/(?:[a-z0-9.-]+\+)?json(?:\s*;|$)/i.test(contentType)) {
      return report("NON_JSON_RESPONSE");
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      return report(controller.signal.aborted ? "TIMEOUT" : "INVALID_JSON");
    }
    if (controller.signal.aborted) return report("TIMEOUT");

    try {
      // Reuse the collector's metadata contract on this HTTP response.
      // No previously loaded page/cache data is supplied to normalization.
      normalizeLoadedTeacherGroups({
        profile: { assigned_group_ids: [groupId] },
        groups: [payload],
        academicYearId: payload?.academic_year_id,
      });
    } catch {
      return report("GROUP_SCHEMA_MISMATCH");
    }
    return report("GROUP_SCHEMA_VALID");
  } catch {
    return report(controller.signal.aborted ? "TIMEOUT" : "REQUEST_FAILED");
  } finally {
    clearTimeout(timeout);
  }
}

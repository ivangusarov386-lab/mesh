import test from "node:test";
import assert from "node:assert/strict";
import { probeGroupTransport } from "./group-transport-probe.mjs";

const metadata = {
  id: 401, subject_id: 501, class_level_id: 601,
  academic_year_id: 301, class_unit_ids: [701],
};

function response(payload = metadata) {
  return {
    status: 200,
    headers: { get: () => "application/json; charset=utf-8" },
    json: async () => payload,
  };
}

test("single fixed-route request validates metadata and returns only safe diagnostics", async () => {
  let count = 0;
  let time = 0;
  const result = await probeGroupTransport({
    groupId: "401",
    clock: () => time++ * 10,
    request: async (url, init) => {
      count++;
      assert.equal(url, "https://school.mos.ru/api/ej/plan/teacher/v1/groups/401");
      assert.equal(init.method, "GET");
      assert.equal(init.credentials, "include");
      assert.equal(init.redirect, "error");
      assert.deepEqual(init.headers, { Accept: "application/json" });
      return response();
    },
  });
  assert.equal(count, 1);
  assert.deepEqual(result, { httpStatus: 200, durationMs: 10, structure: "GROUP_SCHEMA_VALID" });
});

test("401/403 stop after one request without reading the response body", async () => {
  for (const status of [401, 403]) {
    let count = 0;
    const result = await probeGroupTransport({
      groupId: 401,
      request: async () => {
        count++;
        return { status, json() { assert.fail("Denied body must not be read"); } };
      },
    });
    assert.equal(count, 1);
    assert.equal(result.httpStatus, status);
    assert.equal(result.structure, "ACCESS_DENIED_STOPPED");
  }
});

test("invalid inputs, wrong ID, malformed JSON and HTML are distinguished", async () => {
  const invalid = await probeGroupTransport({
    groupId: "../other", request: () => assert.fail("Invalid ID must not be requested"),
  });
  assert.equal(invalid.structure, "INVALID_GROUP_ID");
  const wrongGroup = await probeGroupTransport({
    groupId: 401, request: async () => response({ ...metadata, id: 402 }),
  });
  assert.equal(wrongGroup.structure, "GROUP_SCHEMA_MISMATCH");
  const invalidJson = await probeGroupTransport({
    groupId: 401, request: async () => ({ ...response(), json: async () => { throw Error("private body"); } }),
  });
  assert.equal(invalidJson.structure, "INVALID_JSON");
  const html = await probeGroupTransport({
    groupId: 401, request: async () => ({ ...response(), headers: { get: () => "text/html" } }),
  });
  assert.equal(html.structure, "NON_JSON_RESPONSE");
});

test("network failure and timeout return static codes without error details or retry", async () => {
  const failed = await probeGroupTransport({
    groupId: 401, request: async () => { throw Error("private transport detail"); },
  });
  assert.equal(failed.structure, "REQUEST_FAILED");
  assert.equal(failed.httpStatus, null);
  const timedOut = await probeGroupTransport({
    groupId: 401, timeoutMs: 1,
    request: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(Error("private timeout detail")), { once: true });
    }),
  });
  assert.equal(timedOut.structure, "TIMEOUT");
});

test("ready DevTools bundle runs in extension context and prints only the three fields", async () => {
  const { execFileSync } = await import("node:child_process");
  const { runInNewContext } = await import("node:vm");
  const code = execFileSync(process.execPath, ["experiments/teacher-api/build-group-transport-probe.mjs"], { encoding: "utf8" });
  let calls = 0;
  let finish;
  const printed = new Promise(resolve => { finish = resolve; });
  runInNewContext(code, {
    location: { origin: "https://school.mos.ru" },
    chrome: { runtime: { id: "fixture", getManifest() {} } },
    prompt: () => "401",
    AbortController, setTimeout, clearTimeout, performance,
    fetch: async () => { calls++; return response(); },
    console: { table: finish },
  });
  const rows = await printed;
  assert.equal(calls, 1);
  assert.deepEqual(Object.keys(rows[0]), ["httpStatus", "durationMs", "structure"]);
  assert.equal(rows[0].structure, "GROUP_SCHEMA_VALID");
});

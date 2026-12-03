import { readFile } from "node:fs/promises";

const files = ["teacher-group-collector.mjs", "group-transport-probe.mjs"];
const modules = await Promise.all(files.map(name => readFile(new URL(name, import.meta.url), "utf8")));
const code = modules.map(module => module
  .replace(/^import .*;\n/gm, "")
  .replace(/^export /gm, "")).join("\n");

process.stdout.write(`void (async () => {
  "use strict";
  if (location.origin !== "https://school.mos.ru") {
    console.table([{ httpStatus: null, durationMs: 0, structure: "WRONG_ORIGIN" }]);
    return;
  }
  if (typeof chrome === "undefined" || !chrome.runtime?.id
      || typeof chrome.runtime.getManifest !== "function") {
    console.table([{ httpStatus: null, durationMs: 0, structure: "EXTENSION_CONTEXT_REQUIRED" }]);
    return;
  }
${code}
  const groupId = globalThis.prompt("Введите ID одной доступной предметной группы");
  if (groupId === null) {
    console.table([{ httpStatus: null, durationMs: 0, structure: "CANCELLED" }]);
    return;
  }
  const result = await probeGroupTransport({ groupId: groupId.trim() });
  console.table([result]);
})().catch(() => {
  console.table([{ httpStatus: null, durationMs: 0, structure: "PROBE_FAILED" }]);
});
`);

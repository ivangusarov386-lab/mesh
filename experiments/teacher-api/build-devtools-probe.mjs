import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const source = await readFile(new URL("src/class-auto-loader.js", root), "utf8");
// These declarations include all helpers used by the teacher calculation path.
// They run in a private closure over an explicitly supplied cache, without startup.
const start = source.indexOf("  function isLessonHeld(");
const end = source.indexOf("  function csvValue(", start);
if (start < 0 || end < 0) throw new Error("Core function boundaries changed");
const declarations = source.slice(start, end);
const exports = ["getProfileId", "getProfileName", "captureLessonDates", "countHeldLessons",
  "expandGradeValues", "averageForStudent", "attendanceForStudent"];
const modules = await Promise.all(["teacher-group-collector.mjs", "loaded-journal.mjs"]
  .map(name => readFile(new URL(name, import.meta.url), "utf8")));
const hook = await readFile(new URL("src/marks-api-hook.js", root), "utf8");
const commentCode = hook.slice(hook.indexOf("  const commentContexts ="), hook.indexOf('  window.addEventListener("message"'));
const bridge = await readFile(new URL("src/marks-api-bridge.js", root), "utf8");
const formatCode = bridge.slice(bridge.indexOf("  const isPhysicalEducation ="), bridge.indexOf("  window.__MESH_HELPER_LESSON_COMMENTS__ ="));
if (!commentCode.includes("function readLessonComments") || !formatCode.includes("function formatLessonComments")) {
  throw new Error("Comment function boundaries changed");
}
const bundle = modules.map(code => code.replace(/^export /gm, "")).join("\n");
process.stdout.write(`(() => {
"use strict";
${bundle}
function coreFactory(api) {
  const window = { __MESH_HELPER_API__: api };
${declarations}
  return { ${exports.join(", ")} };
}
${commentCode}
${formatCode}
function journalFromCell(cell) {
  const keys = Object.getOwnPropertyNames(cell).filter(key => key.startsWith("__reactFiber$"));
  if (keys.length !== 1) throw new Error("journal-fiber-unavailable");
  let fiber = cell[keys[0]];
  const seen = new Set();
  for (let depth = 0; fiber && depth < 150 && !seen.has(fiber); depth++) {
    seen.add(fiber);
    const store = fiber.memoizedProps?.value?.store;
    if (typeof store?.getState === "function") {
      const journal = store.getState()?.JR_GradeJournal?.journal;
      if (!journal) throw new Error("journal-slice-unavailable");
      return journal;
    }
    fiber = fiber.return;
  }
  throw new Error("journal-store-unavailable");
}
globalThis.meshTeacherProbe = Object.freeze({
  normalizeLoadedTeacherGroups, readLoadedJournalSources, verifyJournalSelection, journalFromCell,
  captureComments: readLessonComments, formatComments: formatLessonComments,
  prepareLoadedJournal: options => prepareLoadedJournal({ ...options, coreFactory }),
  compareJournalResults
});
return "meshTeacherProbe ready";
})();\n`);

import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const baseline = JSON.parse(await readFile(path.join(root, 'tests/fixtures/runtime-baseline.json')));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function once(code, from, to) {
  if (code.split(from).length !== 2) throw Error('Research build preimage mismatch');
  return code.replace(from, to);
}
export function coreAdapter(code) {
  // Research A is the historical full-range reference, not the production
  // period-filtered collector. Keep that reference explicit in this separate
  // generated build; the installed extension always uses Period Engine.
  const projectionStart = code.indexOf('  function projectCurrentPeriod(');
  const projectionEnd = code.indexOf('  function medicalAvailable(', projectionStart);
  if (projectionStart < 0 || projectionEnd < projectionStart) throw Error('Research baseline projection anchor missing');
  code = code.slice(0, projectionStart) + `  function projectCurrentPeriod(journalId) {
    const api = window.__MESH_HELPER_API__ || {};
    return {period:null,data:{...api,marks:captureMarksForJournal(journalId),
      attendances:captureAttendances(),studentProfiles:captureStudentProfiles(),
      medicalRecommendations:captureMedicalRecommendations(),schedule:api.schedule || []}};
  }
` + code.slice(projectionEnd);
  code = once(code, 'const STORAGE_KEY = "meshHelperClassBatch";', 'const STORAGE_KEY = "meshResearchBatch";');
  code = once(code, 'const LAST_PROBLEMS_KEY = "meshHelperLastProblems";', 'const LAST_PROBLEMS_KEY = "meshResearchPrivateProblems";');
  const start = code.indexOf('  window.__MESH_HELPER_CLASS_AUTO_LOADER__ = {');
  const end = code.indexOf('\n})();', start);
  if (start < 0 || end < 0) throw Error('Research core API anchor missing');
  return code.slice(0, start) + `
  window.__MESH_RESEARCH_CORE__ = Object.freeze({
    resume: resumeIfRunning, collectJournalsFromList, collectMyClassesPage,
    buildResult: buildVirtualResult,
    calculate(result, ranges) {
      return result.students.map(student => {
        const average = averageForStudent(result.marks, student.id);
        return { id: student.id, average,
          attendance: attendanceForStudent(result.attendances, student.id, result.heldLessons, result.medicalRecommendations, result.lessonDates),
          possibleFinal: average.count ? possibleFinal(average.avg, ranges) : '',
          gradesText: gradesTextForStudent(result.marks, student.id) };
      });
    },
    extra() { return { profiles: captureStudentProfiles(), schedule: window.__MESH_HELPER_API__?.schedule || [] }; }
  });
  window.dispatchEvent(new CustomEvent('mesh-research-core-ready'));
})();
`;
}
export function calcAdapter(code) {
  code = coreAdapter(code);
  code = once(code, 'const STORAGE_KEY = "meshResearchBatch";', 'const STORAGE_KEY = "meshResearchCalcBatch";');
  code = code.replaceAll('__meshHelperClassAutoLoaderInstalled', '__meshHelperResearchCalcInstalled');
  if (code.split('chrome.storage.sync.get(').length !== 4) throw Error('Research sync getter preimage mismatch');
  code = code.replaceAll('chrome.storage.sync.get(', 'window.__MESH_RESEARCH_SYNC_GET__(');
  const start = code.indexOf('  window.__MESH_RESEARCH_CORE__ =');
  return code.slice(0, start) + `
  window.__MESH_RESEARCH_CALC__ = Object.freeze({
    async analyze(item, result) {
      const workbook = window.__MESH_HELPER_CLASS_WORKBOOK__;
      if (!workbook || !result.students.length) return null;
      await chrome.storage.local.set({ [STORAGE_KEY]: { status: 'done', queue: [item], results: { [item.id]: result },
        studentProfiles: Object.fromEntries(result.students.map(student => [student.id, student])) } });
      const tables = [];
      let exporter = '';
      window.__MESH_HELPER_CLASS_WORKBOOK__ = { ...workbook,
        downloadWorkbook: (_filename, sheets) => sheets.forEach((sheet, index) => tables.push({ exporter, index, sheet })) };
      try {
        exporter = 'class'; const a = await exportWorkbook();
        exporter = 'subject'; const b = await exportAllClassesWorkbook();
        return a?.ok === false || b?.ok === false || !tables.length ? null : tables;
      } finally { window.__MESH_HELPER_CLASS_WORKBOOK__ = workbook; await chrome.storage.local.remove(STORAGE_KEY); }
    }
  });
})();
`;
}
export function commentFormatterAdapter(code) {
  const end = code.indexOf('  function injectHook()');
  if (end < 0) throw Error('Research comment formatter anchor missing');
  return code.slice(0, end) + '\n})();';
}
export function hookAdapter(code) {
  code = once(code, 'const kind = paths[url.pathname] ||', 'const metadata = url.pathname.match(/^\\/api\\/ej\\/plan\\/teacher\\/v1\\/groups(?:\\/(\\d+))?$/);\n      const kind = metadata ? "groupMetadata" : paths[url.pathname] ||');
  code = once(code, '.flatMap(key => url.searchParams.getAll(key)).flatMap(value => value.split(","));', '.flatMap(key => url.searchParams.getAll(key)).flatMap(value => value.split(",")).concat(metadata?.[1] ? [metadata[1]] : []);');
  code = once(code, 'const filterKeys = ["academic_year_id",', 'const filterKeys = [...(kind === "averageMarks" ? ["attestation_periods"] : []), ...(kind === "groupMetadata" ? ["school_id", "with_periods_schedule_id"] : []), "academic_year_id",');
  code = once(code, 'if (window.__meshHelperMarksHookInstalled) return;', "if (window.__meshHelperMarksHookInstalled) { window.postMessage({ source: 'mesh-research-conflict' }, location.origin); return; }");
  code = once(code, 'runId: data.runId, operationId: data.operationId, groupId: data.groupId,',
    'runId: data.runId, operationId: data.operationId, groupId: data.groupId, baselinePassthrough: data.researchMode === "A",');
  code = once(code, '...(request ? { virtual:', '...(request && !request.baselinePassthrough ? { virtual:');
  code = once(code, 'if (!request) saveDebugMarks(url, payload);', 'if (!request || request.baselinePassthrough) saveDebugMarks(url, payload);');
  code = once(code, '  function normalizeUrl(input) {', `  function researchAccess(url, status) {
    try {
      const target = new URL(url, location.origin);
      if (target.origin !== location.origin || !target.pathname.startsWith('/api/ej/')) return;
      if ([401, 403].includes(status)) window.postMessage({ source: 'mesh-research-access', status }, location.origin);
      else if (status >= 400 && status <= 599) window.postMessage({ source: 'mesh-research-http-status', status }, location.origin);
    } catch {}
  }
  function researchGap(url, method) {
    try {
      const target = new URL(url, location.origin);
      if (target.origin !== location.origin || !target.pathname.startsWith('/api/ej/')) return;
      const known = /\\/(marks|student_profiles|attendances|schedule_items|emias_medical_recommendations|homeworks|homework_absences|lesson_comments|average_marks_overall|physical_medical_groups)$/.test(target.pathname) ||
        /\\/(groups|periods_schedules|attestation_periods_schedules)(\\/\\d+)?$/.test(target.pathname);
      const reason = !virtualContext ? 'BEFORE_CONTEXT' : method !== 'GET' ? 'NON_GET' : !known ? 'UNCLASSIFIED_ROUTE' : 'INVALID_SCOPE';
      window.postMessage({ source:'mesh-research-capture-gap',reason,phase:virtualContext?'active':'before-context' }, location.origin);
    } catch {}
  }
  function researchWatch(url) {
    try { const target = new URL(url, location.origin); return target.origin === location.origin && target.pathname.startsWith('/api/ej/'); } catch { return false; }
  }
  function normalizeUrl(input) {`);
  code = once(code, 'if (!legacy && !request) return originalFetch.apply(this, arguments);', 'if (!legacy && !request && !researchWatch(url)) return originalFetch.apply(this, arguments);');
  code = once(code, 'const request = virtualRequest(url, method);', 'const request = virtualRequest(url, method);\n      if (!request) researchGap(url, method);');
  code = once(code, 'const request = virtualRequest(this.__meshHelperUrl, this.__meshHelperMethod || "GET");', 'const request = virtualRequest(this.__meshHelperUrl, this.__meshHelperMethod || "GET");\n      if (!request) researchGap(this.__meshHelperUrl, this.__meshHelperMethod || "GET");');
  code = once(code, 'return originalFetch.apply(this, arguments).then(response => {', 'return originalFetch.apply(this, arguments).then(response => {\n        researchAccess(url, response.status);');
  code = once(code, 'if (!isTargetUrl(this.__meshHelperUrl) && !request) return originalSend.apply(this, arguments);', 'if (!isTargetUrl(this.__meshHelperUrl) && !request && !researchWatch(this.__meshHelperUrl)) return originalSend.apply(this, arguments);');
  code = once(code, '        let pagination = null;', '        researchAccess(url, this.status);\n        if (!isTargetUrl(url) && !request) return;\n        let pagination = null;');
  return code;
}
export function switcherAdapter(code) {
  const start = code.indexOf('  function waitDOM'), end = code.indexOf('  function activate');
  if (start < 0 || end < start) throw Error('Research switcher anchor missing');
  return `(() => { const model = globalThis.__MESH_VIRTUAL_JOURNAL_MODEL__;
  const now = () => performance.timeOrigin + performance.now();
  const keyOf = element => element?.getAttribute('data-test-id') || element?.getAttribute('data-test-component') || '';
  const selector = value => \`:is([data-test-id="\${value}"],[data-test-component="\${value}"])\`;
  const routeId = () => location.pathname.match(/\\/journal\\/grade\\/(\\d+)\\/?$/)?.[1] || null;
${code.slice(start, end)
  .replace('      let timer;', '      let timer, poll;')
  .replace('        clearTimeout(timer);', '        clearTimeout(timer); clearInterval(poll);')
  .replace('        catch { finish(model.codeError("VJE_SWITCH_DOM_ERROR")); }', '        catch (error) { finish(error?.code ? error : model.codeError("VJE_SWITCH_DOM_ERROR")); }')
  .replace('      check();\n    });', '      poll = setInterval(check, 100); check();\n    });')
  .replaceAll('if (error.code === "VJE_STOPPED") throw error;', 'if (error.code !== "VJE_SWITCH_UNAVAILABLE") throw error;')}
  class ResearchSwitcher extends JournalSwitcher {
    constructor() { super(); this.trace = {}; }
    async select(groupId, first, signal, label) {
      const initialRoute=routeId();
      this.trace = {phase:'initial',routeMatched:false,routeChanged:false,clicked:false,targetFound:false,documentUnchanged:performance.timeOrigin===this.origin};
      try {
        if (!this.trace.documentUnchanged) throw model.codeError('VJE_DOCUMENT_RELOADED');
        if (!first) { this.trace.phase='find'; const node=await this.find(groupId,label,signal);
          this.trace.targetFound=true; this.trace.phase='click'; node.click(); this.trace.clicked=true; }
        this.trace.phase='route'; await waitDOM(()=>routeId()===groupId,signal);
        this.trace.documentUnchanged=performance.timeOrigin===this.origin;
        if (!this.trace.documentUnchanged) throw model.codeError('VJE_DOCUMENT_RELOADED');
        this.trace.routeMatched=true; this.trace.routeChanged=routeId()!==initialRoute; return routeId();
      } catch(error) { this.trace.code=error?.code || 'VJE_SWITCH_DOM_ERROR'; this.trace.routeMatched=routeId()===groupId; this.trace.routeChanged=routeId()!==initialRoute; this.trace.documentUnchanged=performance.timeOrigin===this.origin; throw error; }
    }
  }
  globalThis.__MESH_RESEARCH_SWITCHER__ = ResearchSwitcher;
})();`;
}
export function domAdapter(code) {
  const end = code.indexOf('  function targets(row)');
  if (end < 0) throw Error('Research DOM anchor missing');
  return code.slice(0, end) + `
  window.__MESH_RESEARCH_DOM__ = () => [...document.querySelectorAll('tr')].map(row => {
    const id = studentId(row); if (!id) return null;
    return { id: String(id), dom: domStats(row), hybrid: rowStats(row), average: averageFromRow(row), final: finalGradeFromRow(row),
      stackedCells: rowCellsBeforeFinal(row).filter(cell => hasStackIcon(markCellFromTd(cell))).length };
  }).filter(Boolean);
})();`;
}
const quiet = code => { const at = code.indexOf('(() => {'); if (at < 0) throw Error('IIFE missing'); return code.slice(0, at) + code.slice(at).replace('(() => {', '(() => {\n  const console = { log() {}, warn() {}, error() {} };'); };
export async function build(destination) {
  const output = path.resolve(destination);
  if (!output.startsWith('/workspace/mesh-artifacts/') && !output.startsWith('/tmp/mesh-research-')) throw Error('Dedicated artifact output required');
  await rm(output, { recursive: true, force: true }); await mkdir(path.join(output, 'research'), { recursive: true }); await mkdir(path.join(output, 'src'), { recursive: true });
  const read = async file => {
    const bytes = await readFile(path.join(root, file));
    if (hash(bytes) !== baseline.files[file]) throw Error('Unreviewed research source: ' + file);
    return bytes.toString();
  };
  const originals = {};
  for (const file of ['src/class-auto-loader.js', 'src/marks-api-hook.js', 'src/marks-api-bridge.js', 'src/virtual-journal-engine.js', 'src/hybrid-counter.js']) originals[file] = await read(file);
  const generated = {
    'research/core.js': quiet(coreAdapter(originals['src/class-auto-loader.js'])),
    'research/calc-core.js': quiet(calcAdapter(originals['src/class-auto-loader.js'])),
    'research/comments.js': quiet(commentFormatterAdapter(originals['src/marks-api-bridge.js'])),
    'research/hook.js': quiet(hookAdapter(originals['src/marks-api-hook.js'])),
    'research/bridge.js': quiet(once(originals['src/marks-api-bridge.js'], 'src/marks-api-hook.js', 'research/hook.js')),
    'research/switcher.js': switcherAdapter(originals['src/virtual-journal-engine.js']),
    'research/dom.js': quiet(domAdapter(originals['src/hybrid-counter.js'])),
    'src/virtual-journal-model.js': await read('src/virtual-journal-model.js'),
    'src/class-workbook.js': await read('src/class-workbook.js'),
  };
  for (const file of ['comparison-model.js', 'worker.js', 'agent.js', 'panel.js', 'panel.html', 'calculate.js', 'calculate.html']) generated['research/' + file] = await readFile(path.join(here, file), 'utf8');
  const manifest = JSON.parse(await read('manifest.json'));
  manifest.name += ' — Исследование A/B';
  manifest.background = { service_worker: 'research/worker.js' };
  manifest.action = { default_popup: 'research/panel.html' };
  manifest.web_accessible_resources = [{ resources: ['research/hook.js'], matches: ['https://school.mos.ru/*'] }];
  manifest.content_scripts = [
    { matches: ['https://school.mos.ru/*'], js: ['src/virtual-journal-model.js', 'research/comparison-model.js', 'research/switcher.js', 'research/agent.js', 'research/bridge.js'], run_at: 'document_start' },
    { matches: ['https://school.mos.ru/*'], js: ['src/class-workbook.js', 'research/dom.js', 'research/core.js'], run_at: 'document_idle' },
  ];
  generated['manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';
  generated['BUILD.json'] = JSON.stringify({ schema: 1, sourceRuntime: baseline.files, output: Object.fromEntries(Object.entries(generated).map(([file, bytes]) => [file, hash(bytes)])) }, null, 2);
  for (const [file, contents] of Object.entries(generated)) { await writeFile(path.join(output, file), contents); if (file.endsWith('.js')) execFileSync('node', ['--check', path.join(output, file)]); }
  return output;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await build(process.argv[2] || '/workspace/mesh-artifacts/research-extension'));

(async () => {
  const rpc = (type, fields = {}) => chrome.runtime.sendMessage({ source: 'mesh-research', type, ...fields });
  const allowed = await rpc('calculate-ready');
  if (!allowed?.ok) return;
  const run = (await chrome.storage.local.get('meshResearchPrivate')).meshResearchPrivate;
  if (run?.runId !== allowed.runId || run.status !== 'running' || run.phase !== 'calculation') return;
  window.__MESH_RESEARCH_SYNC_GET__ = (keys, callback) => callback(Object.fromEntries(keys.filter(key => Object.hasOwn(run.settings, key)).map(key => [key, run.settings[key]])));
  const tables = { A: [], B: [] };
  for (const mode of ['A', 'B']) for (const [index, item] of run.queue.entries()) {
    const snapshot = run[mode]?.[index];
    try {
      tables[mode][index] = snapshot?.result && snapshot.data?.calculations ? await window.__MESH_RESEARCH_CALC__.analyze(item, snapshot.result) : null;
    } catch { tables[mode][index] = null; }
    document.getElementById('status').textContent = 'Локальные расчёты: ' + mode + ' · ' + (index + 1) + '/' + run.queue.length;
  }
  await rpc('calculate-complete', { runId: run.runId, tables });
})().catch(() => {
  document.getElementById('status').textContent = 'RESEARCH_FINAL_CALC_UNAVAILABLE';
  chrome.runtime.sendMessage({ source: 'mesh-research', type: 'calculate-failure' }).catch(() => {});
});

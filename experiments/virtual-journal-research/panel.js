(() => {
  let runId = null, report = null;
  const status = text => { document.getElementById('status').textContent = text; };
  const rpc = (type, fields = {}) => chrome.runtime.sendMessage({ source: 'mesh-research', type, ...fields });
  async function read() {
    const current = await rpc('status'); runId = current.runId || null;
    report = runId ? await rpc('report', { runId }) : null;
    document.getElementById('report').textContent = report ? JSON.stringify(report, null, 2) : '';
    status(current.status + (runId ? ' · ' + runId : ''));
  }
  document.getElementById('start').onclick = async () => {
    report = null; document.getElementById('report').textContent = ''; status('Запуск…');
    const result = await rpc('start', { limit: Number(document.getElementById('limit').value) });
    runId = result.runId || null;
    status(result.ok ? `Запущено: ${result.total} журналов. После завершения откройте это окно снова.` : result.code || 'RESEARCH_START_UNAVAILABLE');
  };
  document.getElementById('stop').onclick = async () => { await rpc('stop'); await read(); };
  document.getElementById('read').onclick = read;
  document.getElementById('clear').onclick = async () => { await rpc('clear'); await read(); };
  document.getElementById('download').onclick = async () => {
    await read(); if (!report || report.runId !== runId) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'mesh-research-' + report.runId + '.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  read().catch(() => status('RESEARCH_WORKER_UNAVAILABLE'));
})();

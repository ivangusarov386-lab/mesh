import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, plain } from '../helpers/vm.mjs';

// Attribute-only fixture matcher. Each DOM node is returned once per query,
// including when both branches of a selector match it.
function select(nodes, selector) {
  const conditions = [...selector.matchAll(/\[(data-test-id|data-test-component)([\^*]?=)"([^"]*)"\]/g)];
  return nodes.filter(node => conditions.some(([, name, operator, value]) => {
    const actual = node.getAttribute(name);
    if (actual == null) return false;
    if (operator === '^=') return actual.startsWith(value);
    if (operator === '*=') return actual.includes(value);
    return actual === value;
  }));
}
function node(key, mode, value = '') {
  const attrs = {};
  if (mode !== 'old') attrs['data-test-id'] = key;
  if (mode !== 'new') attrs['data-test-component'] = key;
  const classes = new Set();
  const styles = new Map();
  return {
    innerText: value, textContent: value, innerHTML: '', dataset: {},
    getAttribute: name => attrs[name] ?? null,
    setAttribute: (name, value) => { attrs[name] = value; },
    removeAttribute: name => { delete attrs[name]; },
    querySelector: () => null,
    querySelectorAll: selector => selector === 'span' ? [{ innerText: value }] : [],
    classList: {
      contains: key => classes.has(key), add: (...keys) => keys.forEach(key => classes.add(key)),
      remove: (...keys) => keys.forEach(key => classes.delete(key)),
      toggle(key, on) { if (on) classes.add(key); else classes.delete(key); },
    },
    style: {
      getPropertyValue: key => styles.get(key) ?? '',
      setProperty: (key, value) => styles.set(key, value),
      removeProperty: key => styles.delete(key),
    },
  };
}
function fixture(mode, { bare = false } = {}) {
  const marks = [
    node(bare ? 'markCell-999' : 'markCell-101_200001_1', mode, '4'),
    node('markCell-101_200002_1', mode, 'Н'),
    node('markCell-101_200003_average', mode, '4,0'),
    node('markCell-101_55_finalResult', mode, '5'),
  ];
  const children = marks.map(mark => ({
    ...node('', mode, mark.innerText), tagName: 'TD',
    querySelector: selector => select([mark], selector)[0] ?? null,
    querySelectorAll: selector => select([mark], selector),
  }));
  children.forEach((cell, index) => { marks[index].closest = () => cell; });
  const row = {
    ...node('', mode), children,
    querySelector: selector => selector === 'span[title]'
      ? { getAttribute: () => 'Вымышленный ученик' }
      : select(marks, selector)[0] ?? null,
    querySelectorAll: selector => select(marks, selector),
  };
  return { row, marks };
}

for (const mode of ['old', 'new', 'both']) {
  test(`${mode} attribute preserves grades, attendance, final and CSV rows`, () => {
    const { row } = fixture(mode);
    const counter = loadModule('hybrid-counter.js', {
      expose: ['rowStats', 'studentId', 'finalGradeFromRow', 'reportRows'],
      document: { querySelectorAll: selector => selector === 'tr' ? [row] : [] },
    }).exposed;
    assert.equal(counter.studentId(row), 101);
    assert.deepEqual(plain(counter.rowStats(row)), { gradeCount: 1, absenceCount: 1, lessonCount: 2 });
    assert.equal(counter.finalGradeFromRow(row), 5);
    assert.equal(counter.reportRows('all').length, 1);
    assert.equal(counter.reportRows('all')[0]['Кол-во оценок'], 1);
  });

  test(`${mode} attribute finds final controls once and captures batch finals`, () => {
    const { row, marks } = fixture(mode);
    const control = loadModule('final-control.js', {
      expose: ['finalInners', 'isStudentRow', 'checkRow'],
      chrome: { storage: { sync: { get: (_keys, callback) => callback({}) } } },
    }).exposed;
    assert.equal(control.finalInners(row).length, 1);
    assert.equal(control.isStudentRow(row), true);
    marks[3].innerText = marks[3].textContent = '';
    control.checkRow(row, new Set());
    assert.equal(marks[3].classList.contains('mesh-helper-final-missing'), true);
    marks[3].innerText = marks[3].textContent = '5';
    control.checkRow(row, new Set());
    assert.equal(marks[3].classList.contains('mesh-helper-final-missing'), false);
    const admin = loadModule('admin-collector.js', {
      expose: ['captureFinalGradesForJournal'],
      document: { querySelectorAll: selector => selector === 'tr' ? [row] : [] },
    }).exposed;
    assert.deepEqual(plain(admin.captureFinalGradesForJournal()), [{ studentId: '101', periods: ['5'], yearFinal: '' }]);
  });

  test(`${mode} attribute keeps comment pairing and hook/bridge context identical`, () => {
    const mark = node('markCell-101_200001_1', mode);
    const store = { getState: () => ({ JR_GradeJournal: { journal: {
      lessonComments: { apiStatus: 'fixture', apiError: null,
        apiData: [{ student_id: 101, schedule_lesson_id: 200001, comment: 'Вымышленный текст' }] },
    } } }) };
    mark.__reactFiber$fixture = { memoizedProps: { value: { store } } };
    const document = { querySelectorAll: selector => select([mark], selector) };
    const hook = loadModule('marks-api-hook.js', { expose: ['readLessonComments', 'commentContext'], document }).exposed;
    const bridge = loadModule('marks-api-bridge.js', { expose: ['commentPageContext'], document }).exposed;
    assert.equal(hook.readLessonComments().status, 'partial');
    assert.equal(hook.readLessonComments().byStudent['101'][0].count, 1);
    assert.equal(hook.commentContext().token, bridge.commentPageContext());
  });
}

test('no recognized students show unavailable state and block misleading CSV success', async () => {
  const elements = { '#mh-list': { innerHTML: '' }, '#mh-summary': { textContent: '' }, '#mh-problem-count': { textContent: '' } };
  const alerts = [];
  const counter = loadModule('hybrid-counter.js', {
    expose: ['updatePanel', 'downloadCsv'],
    document: { getElementById: id => id === 'mesh-helper-panel' ? { querySelector: selector => elements[selector] } : null },
    globals: { alert: text => alerts.push(text) },
  }).exposed;
  counter.updatePanel([], 5);
  assert.match(elements['#mh-summary'].textContent, /недоступны/i);
  assert.doesNotMatch(elements['#mh-list'].innerHTML, /в норме/);
  await counter.downloadCsv('problems');
  assert.match(alerts[0], /недоступны/i);
});

for (const mode of ['old', 'new', 'both']) {
  test(`${mode} attribute keeps low-grade painting and final-check calculation`, () => {
    const { row, marks } = fixture(mode);
    const counter = loadModule('hybrid-counter.js', { expose: ['setHighlight'] }).exposed;
    counter.setHighlight(row, true);
    assert.equal(row.classList.contains('mesh-helper-low-grades-row'), true);
    assert.equal(marks[0].classList.contains('mesh-helper-low-grades-cell'), true);
    counter.setHighlight(row, false);
    assert.equal(marks[0].classList.contains('mesh-helper-low-grades-cell'), false);
    const finals = loadModule('final-summary-guard.js', { expose: ['checkPeriods'] }).exposed;
    finals.checkPeriods(row);
    assert.equal(marks[3].classList.contains('mesh-helper-wrong-final-cell'), true);
  });

  test(`${mode} attribute generates a real CSV and retains class-card discovery`, async () => {
    const { row } = fixture(mode);
    const downloads = [];
    const counter = loadModule('hybrid-counter.js', {
      expose: ['downloadCsv'],
      document: {
        querySelectorAll: selector => selector === 'tr' ? [row] : [],
        body: { appendChild() {} },
        createElement: () => ({ click() {}, remove() {} }),
      },
      globals: { URL: class extends URL {
        static createObjectURL(blob) { downloads.push(blob); return 'blob:fixture'; }
        static revokeObjectURL() {}
      } },
    }).exposed;
    await counter.downloadCsv('all');
    assert.equal(downloads.length, 1);
    const csv = await downloads[0].text();
    assert.match(csv, /Вымышленный ученик/);
    assert.match(csv, /"Кол-во оценок"/);
    assert.equal(csv.trim().split('\n').length, 2);
    const card = node('journalCardRoute', mode);
    card.querySelector = selector => selector.startsWith('a[')
      ? { href: 'https://school.mos.ru/journal/my/501', textContent: 'Тестовый предмет' }
      : { textContent: '5-Тест класс' };
    const loader = loadModule('class-auto-loader.js', {
      document: { querySelectorAll: selector => select([card], selector) },
    }).window.__MESH_HELPER_CLASS_AUTO_LOADER__;
    assert.deepEqual(plain(loader.collectMyClassesPage()), [{ id: '501', text: 'Тестовый предмет', classLabel: '5-Тест' }]);
  });
}

test('numeric-only mark keys use a confirmed final-result student key without inventing lesson IDs', () => {
  const { row } = fixture('new', { bare: true });
  const api = loadModule('hybrid-counter.js', { expose: ['studentId', 'parseLessonId', 'rowStats'] }).exposed;
  assert.equal(api.studentId(row), 101);
  assert.equal(api.parseLessonId(row.children[0].querySelector('[data-test-id^="markCell-"]')), null);
  assert.equal(api.rowStats(row).gradeCount, 1);
});

test('new attribute value takes precedence over a stale legacy value', () => {
  const { row, marks } = fixture('both');
  marks[0].setAttribute('data-test-id', 'markCell-202_300001_1');
  const counter = loadModule('hybrid-counter.js', { expose: ['studentId', 'parseLessonId'] }).exposed;
  assert.equal(counter.studentId(row), 202);
  assert.equal(counter.parseLessonId(marks[0]), 300001);
});

test('unsupported numeric-only comment keys remain unavailable instead of reporting no comments', () => {
  const mark = node('markCell-999', 'new');
  const hook = loadModule('marks-api-hook.js', {
    expose: ['readLessonComments'],
    document: { querySelectorAll: selector => select([mark], selector) },
  }).exposed;
  assert.deepEqual(plain(hook.readLessonComments()), { status: 'unavailable', reason: 'C01' });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { loadModule, plain } from '../helpers/vm.mjs';

const profiles = [{ id: 4010, short_name: 'Вымышленный А' }, { id: 4011, short_name: 'Вымышленный Б' }];
const marks = [
  { id: 1, group_id: 401, student_profile_id: 4010, schedule_lesson_id: 200001, name: '4', weight: 3 },
  { id: 2, group_id: 401, student_profile_id: 4010, schedule_lesson_id: 200001, name: '5', weight: 1 },
];
const api = {
  marks, studentProfiles: profiles, attendances: [{ id: 1, student_profile_id: 4011, date: '01.09.2020' }],
  schedule: [{ id: 200001, group_id: 401, date: [2020, 9, 1] }],
  medicalRecommendations: [{ student_profile_id: 4011, date: '2020-09-01', type: 'SICK' }],
};
const comments = { status: 'partial', byStudent: { 4010: [{ text: 'Вымышленный комментарий', count: 2 }] } };
function results() {
  const exposed = loadModule('class-auto-loader.js', {
    window: { __MESH_HELPER_API__: api },
    expose: ['buildVirtualResult', 'captureMarksForJournal', 'captureAttendances', 'captureMedicalRecommendations',
      'captureLessonDates', 'countHeldLessons', 'captureStudentProfiles', 'getProfileId', 'getProfileName'],
  }).exposed;
  const item = { id: '401', text: 'Физическая культура', classLabel: '5-Тест' };
  const old = {
    text: item.text, classLabel: item.classLabel, count: marks.length,
    marks: exposed.captureMarksForJournal('401'),
    attendances: exposed.captureAttendances(),
    medicalRecommendations: exposed.captureMedicalRecommendations(),
    lessonDates: exposed.captureLessonDates(), heldLessons: exposed.countHeldLessons(),
    students: exposed.captureStudentProfiles().map(profile => ({ id: exposed.getProfileId(profile), name: exposed.getProfileName(profile) })),
    lessonComments: comments, capturedAt: 0,
  };
  const sources = Object.fromEntries(Object.entries(api).map(([kind, data]) => [kind, { status: data.length ? 'nonempty' : 'empty', data }]));
  const next = exposed.buildVirtualResult(item, sources, comments);
  next.capturedAt = 0;
  return { old, next, item };
}
async function exportFiles(result, item) {
  const workbook = loadModule('class-workbook.js').window.__MESH_HELPER_CLASS_WORKBOOK__;
  const blobs = [], downloads = [];
  const values = {
    status: 'done', queue: [item],
    studentProfiles: Object.fromEntries(result.students.map(student => [student.id, student])),
    results: { 401: result },
  };
  const loader = loadModule('class-auto-loader.js', {
    window: {
      __MESH_HELPER_LESSON_COMMENTS__: loadModule('marks-api-bridge.js').window.__MESH_HELPER_LESSON_COMMENTS__,
      __MESH_HELPER_CLASS_WORKBOOK__: { ...workbook, downloadWorkbook: (_name, sheets, options) => blobs.push(workbook.buildWorkbookBlob(sheets, options)) },
    },
    chrome: { storage: { local: { get: (key, callback) => callback({ [key]: values }), set: (_values, callback) => callback() }, sync: { get: (_keys, callback) => callback({}) } } },
    document: { body: { appendChild() {} }, createElement: () => ({ click() {}, remove() {} }) },
    globals: { URL: class extends URL {
      static createObjectURL(blob) { downloads.push(blob); return 'blob:synthetic'; }
      static revokeObjectURL() {}
    } },
  }).window.__MESH_HELPER_CLASS_AUTO_LOADER__;
  await loader.exportWorkbook();
  await loader.exportAllClassesWorkbook();
  await loader.exportCsv();
  return { blobs, csv: await downloads[0].text() };
}

test('virtual result reuses old captures for profiles, weights, attendance, medical data and comments', () => {
  const { old, next } = results();
  assert.deepEqual(plain(next), {...plain(old),subject:old.text,medicalStatus:"observed"});
  assert.equal(next.students.length, 2);
  assert.equal(next.marks.length, 2);
  assert.equal(next.marks[0].weight, 3);
  assert.deepEqual(plain(next.medicalRecommendations), api.medicalRecommendations);
  assert.deepEqual(plain(next.lessonComments), comments);
});

test('old and virtual source paths create semantically identical real XLSX and CSV', async () => {
  const { old, next, item } = results();
  const a = await exportFiles(old, item), b = await exportFiles(next, item);
  assert.equal(a.csv, b.csv);
  assert.match(b.csv, /Вымышленный Б/);
  assert.match(b.csv, /Вымышленный комментарий/);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mesh-vje-'));
  try {
    for (let i = 0; i < a.blobs.length; i++) {
      const first = path.join(dir, `old-${i}.xlsx`), second = path.join(dir, `virtual-${i}.xlsx`);
      await writeFile(first, Buffer.from(await a.blobs[i].arrayBuffer()));
      await writeFile(second, Buffer.from(await b.blobs[i].arrayBuffer()));
      execFileSync('python3', ['-c', `
import zipfile,xml.etree.ElementTree as E,sys
def read(p):
 with zipfile.ZipFile(p) as z:
  assert z.testzip() is None
  return {n:E.canonicalize(z.read(n).decode()) for n in z.namelist() if n.endswith(('.xml','.rels'))}
assert read(sys.argv[1])==read(sys.argv[2])
`, first, second]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

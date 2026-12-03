# Практическая проверка одного учительского журнала

Рабочая ветка — feature/teacher-api-v2, ядро — 6c4eb9d.
Это локальная проверка владельцем в его текущей авторизованной МЭШ.
В среде Codex открытых вкладок не обнаружено. Ни список 23 групп, ни
результаты реального журнала в этом этапе не подтверждены.

## Подготовка пробы

В каталоге репозитория выполните

```sh
node experiments/teacher-api/build-devtools-probe.mjs > /tmp/mesh-teacher-probe.js
```

В Windows вместо /tmp укажите собственный временный путь. Файл содержит код.
Откройте его редактором, прочитайте и вставьте целиком в Console Chrome DevTools
на уже открытой странице МЭШ, контекст top. Ожидается «meshTeacherProbe ready».
Если браузер запрещает вставку или выполнение кода, остановитесь на этом шаге.
Объект meshTeacherProbe хранится только до перезагрузки страницы.

Проба не выполняет запросы и не устанавливает обработчики сети. Расчётные
функции и чтение/форматирование комментариев берутся непосредственно из
src/class-auto-loader.js, src/marks-api-hook.js и src/marks-api-bridge.js.
Штатные файлы расширения при генерации не меняются.

Не выгружайте HAR, headers, cookies, auth-срезы или полные Redux stores.
Рабочие данные остаются только в памяти локальной страницы. Не отправляйте
снимки учеников и медицинских записей в чат, Git или тестовые файлы.

## Список групп из загруженных ответов

В Network выберите уже выполненный приложением ответ teacher_profiles/{id}
с assigned_group_ids. В Preview используйте Store as global variable
только для массива assigned_group_ids. Chrome присвоит имя, например temp1.
Аналогично сохраните массив ответа PLAN groups как temp2. Если этих
ответов в DevTools нет, этот шаг имеет статус NOT RUN. Не воспроизводите
запрос через Copy as fetch и не переносите авторизационные заголовки.

Укажите фактический academic_year_id из метаданных выбранной группы

```js
var meshYear = temp2[0].academic_year_id;
var meshGroups = meshTeacherProbe.normalizeLoadedTeacherGroups({
  profile: { assigned_group_ids: temp1 },
  groups: temp2,
  academicYearId: meshYear
});
console.table(meshGroups.map(g => ({
  group_id: g.groupId, journalId: g.journalId,
  class_unit_id: g.classUnitId, subject_id: g.subjectId,
  class_level_id: g.classLevelId, className: g.classUnitName
})));
console.table(Object.entries(meshGroups.reduce((counts, g) => {
  counts[g.classLevelId] = (counts[g.classLevelId] || 0) + 1;
  return counts;
}, {})).map(([class_level_id, count]) => ({ class_level_id, count })));
```

Сопоставьте class_level_id с фактическими названиями классов. Контроль
ручного исследования — 23 группы, 5 пятых, 10 девятых, 8 десятых.
Другой текущий набор требует объяснения через назначения, год и фильтры.
Проверка отклоняет пропущенные, посторонние и дублирующиеся группы.
journalId пока null. Не используйте его как group_id.

## Один открытый журнал и Redux

После штатного открытия нужного журнала повторно вставьте пробу, если
произошла полная навигация. В Elements выберите ячейку с атрибутом
data-test-component вида markCell-<число>_<число>_<число>, чтобы она стала $0.
В Console top выполните

```js
var meshJournal = meshTeacherProbe.journalFromCell($0);
void 0;
```

Получение store ограничено цепочкой предков выбранной ячейки. Ошибка
journal-fiber-unavailable / journal-store-unavailable / journal-slice-unavailable
означает BLOCKED для этой страницы. Повторять обход всех stores не требуется.

Если список meshGroups потерян после навигации, повторите нормализацию
из доступных штатных ответов. Затем

```js
var meshGroup = meshGroups.find(g => g.groupId === String(meshJournal.selectedGroupId));
if (!meshGroup) throw new Error("Assigned group not found");
var meshBoundGroup = meshTeacherProbe.verifyJournalSelection(
  meshGroup, meshJournal.selectedGroupId, location.pathname
);
var meshSources = meshTeacherProbe.readLoadedJournalSources(meshJournal);
console.table(Object.entries(meshSources).map(([source, value]) => ({
  source, status: value.status, count: value.data?.length ?? null
})));
```

В Redux groupInfo и classUnit локально проверьте доступную метаинформацию
предмета, класса и параллели против meshGroup. Форма этих объектов в документе
не раскрыта. Не подбирайте им альтернативные поля автоматически.
Связь selectedGroupId с URL фиксирует только текущий выбор.
Для маршрута с другим journalId адаптер сохраняет оба разных ID.

Имена известных срезов берутся из документа. Проба принимает только массив
apiData без apiError. Вложенный объект или незагруженный срез помечается
unavailable, отказ — error. Это ограничение адаптации, которое нужно
зафиксировать до продолжения. Наличие массива, даже пустого, означает
loaded-cache и не подтверждает полноту периода или успешное завершение загрузки. Массивы копируются
в памяти, последующие изменения Redux не меняют снимок. healthGroups по умолчанию
имеет статус not-required. Связь healthGroups с HTTP physical_medical_groups
ещё не подтверждена.

```js
var meshComments = meshTeacherProbe.captureComments();
var meshPrepared = meshTeacherProbe.prepareLoadedJournal({
  group: meshBoundGroup, sources: meshSources,
  commentsSnapshot: meshComments
});
console.table(meshPrepared.metrics.map(m => ({
  weightedMarks: m.average.count,
  average: m.average.avg,
  absence: m.attendance.absences,
  illness: m.attendance.illnessAbsences
})));
console.log(meshPrepared.status, meshPrepared.result.students.length,
  meshPrepared.result.count, meshPrepared.result.heldLessons, meshComments.status);
```

Комментарии физкультуры читаются теми же ограниченными функциями ядра,
с привязкой к DOM-парам ученик/урок. Передайте снимок только для физкультуры.
Для другого предмета опустите commentsSnapshot и пропустите captureComments.
Отсутствие записей остаётся частичным результатом. Код Cxx означает
недоступность. Исходные lesson_comments сохраняют пары ученик/урок в
meshPrepared.sources.lessonComments, если массив был доступен.

Подготовка отклоняет marks или schedule без явного group_id выбранной
группы и недоступные обязательные массивы. Профили и посещаемость пока
принимаются из выбранного journal-среза. Их полнота и период не доказаны.
При обновлении страницы во время проверки заново получите снимок и контекст.

## Сравнение со штатным сбором

Сначала штатными кнопками расширения получите CSV текущего журнала и
учительский XLSX на том же журнале, периоде, настройках и состоянии данных.
Результаты содержат персональные данные, оставьте их локально.

Для просмотра сохранённого штатного результата переключите Console в
isolated context расширения. Выполните

```js
var meshOldBatch = await window.__MESH_HELPER_CLASS_AUTO_LOADER__.getResults();
void 0;
```

Найдите запись results по ID открытого маршрута. Если getResults вернул
пустое состояние после автоматической очистки, поставьте breakpoint в
class-auto-loader.js на строке сразу после присваивания batch.results[journalId]
и повторите один штатный сбор. На паузе доступны batch и journalId.
Не запускайте автоматический сбор всех 23 групп ради этой проверки.

Сравнивайте локально записи ученик за учеником между старым результатом
и meshPrepared в top. При наличии обеих записей в одном локальном
контексте compareJournalResults(oldResult, meshPrepared) возвращает только
названия полей и равенство. Сравнение массивов чувствительно к порядку.

| Показатель | Сверка и текущая граница |
| --- | --- |
| Ученики | ID и состав students, затем число строк CSV/XLSX |
| Оценки и веса | marks целиком с ID уроков, полями весов и нечисловыми отметками; grades и weightedMarks из неизменённого ядра |
| Средний | average для каждого ученика против штатного CSV/XLSX при одинаковом периоде |
| Итоговые | with_final_marks в studentProfiles сам по себе не подтверждает эквивалентность DOM. Сравнить значения с видимыми finalResult/yearResult. API-нормализация итогов пока отсутствует |
| Уроки | schedule, отмены, даты и heldLessons. Сверить набор уроков, включая несколько уроков одного дня |
| Н и Б | attendances, medicalRecommendations, даты и результат штатной attendanceForStudent |
| О | Семантика API ещё не установлена. Сверить освобождения вручную по журналу. Автоматического преобразования в пропуск нет |
| ДЗ | homeworks и schedule из доступных срезов. Связь ID заданий остаётся непроверенной |
| Без ДЗ | homeworkAbsences и штатная выгрузка. Учительский результат этого ядра не содержит отдельного вычисленного поля |
| Комментарии | Локально сравнить тексты/числа по каждому ученику, статус partial/unavailable, несколько уроков за день, вывод существующего formatComments |
| CSV/XLSX | Проверить прежние столбцы и комментарии в штатных файлах. Генерация нового файла непосредственно из подготовленного API-контракта пока не подключена |

Проба не записывает meshPrepared в meshHelperClassBatch. Сравнение итоговых
файлов нового пути остаётся NOT RUN до безопасного подключения и проверки
полноты источников. Равенство кэшей не подтверждает прямой API-сбор и скорость.

Для отчёта достаточно обезличенного итога — совпало/различается по строкам
таблицы, числа групп по параллелям, статусы источников и статический код отказа.
Исходные записи и идентификаторы для отчёта разработки не нужны.
После работы удалите временные переменные перезагрузкой страницы.

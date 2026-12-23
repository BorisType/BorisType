# Push, retry и архивы

ZIP и online push — два независимых потребителя готового `dist/`. Ни один
не выполняет build/link и не делает module pipeline безопасным по памяти.

[DeploySession](../../packages/bt-cli/src/core/pushing/session.ts) держит подключение Kestrel. В `dev` оно создаётся лениво и переиспользуется. [upload.ts](../../packages/bt-cli/src/core/pushing/upload.ts) передаёт `dist/*` в `WshcmUploader` с назначением `x-local://`. Передача идёт через `POST files`, инициализаторы используют `POST execute`. Временной библиотеки и отдельного logout нет.

В [SDK](../../packages/ws-client/src/uploader.ts) `prepareIncremental` вызывает `UploadPlan` для всего `dist/*`. Порядок путей и размеров задаёт соответствие ответу, где `null` означает отсутствие файла. Неизменённые записи исключаем до `UploadBegin`. При `--dry-run` принудительно используем ручную установку. План не создаёт серверную передачу. Обычная публикация с нулём изменений всё равно переходит к инициализации.

[Сервер](../../packages/dotnet/probes/HttpMapping/Cli/Uploads.cs) резервирует пути изменённых файлов на `UploadFinish`. Проверяет предыдущие SHA-256 всей выборки до записи и каждого файла перед заменой. Хеш нового содержимого сверяется при копировании из временного потока. При сбое `published` указывает длину опубликованного префикса, `failedIndex` указывает проблемную запись. При конфликте на предварительной проверке префикс пуст. Утерянная квитанция означает неизвестный итог. Повторная сверка не удаляет лишних файлов. Внешняя запись между проверкой и заменой всё ещё возможна. [Проверки v4](../research/dotnet/23-kestrel-v4.md).

Сначала push применяет глобальную регистрацию служебных объектов из `api_ext.xml`, если она есть. Затем сбрасывает кеш `bt.require` и вызывает инициализаторы компонентов (кроме `bt-runtime`) в порядке обхода каталогов, затем standalone OnInit в порядке XML. Для одной глобальной регистрации сброс кеша пропускается. Если все последующие вызовы относятся к компонентам с собственными объектами, сброс выполняется только при наличии `bt` на сервере. [Код reinit](../../packages/bt-cli/src/core/pushing/reinit.ts)

Для компонента с `bt-startup-objects/loader.js` push проверяет `tools_component.is_init(name)` и вызывает `GetSharedDoc(name).BtInitWithProjectXml()` один раз. Этот метод вызывает штатный `init()` компонента с его полями и методами. Литеральное имя поддерживает дефисы. Отключённый или ещё не загруженный компонент завершает push с диагностикой. Для обычных компонентов сохраняется вызов `<dirname>.init()`, которому требуется имя, допустимое как идентификатор. [Сбор вызовов](../../packages/bt-cli/src/core/pushing/init-scripts.ts)

На Linux HCM 2025.2.1333 C-runtime после замены JS на диске `GetSharedDoc(name)` возвращал прежний загруженный экземпляр. При первом добавлении XML в существующий компонент требуется перезапуск HCM для загрузки нового метода. Дальнейшие поставки XML вызывают этот же метод. Он перечитывает файлы из постоянных каталогов `objects/` и `custom-fields/`. При замене самого `loader.js` CLI предупреждает о перезапуске HCM после успешной загрузки. На этом стенде вызов по строковому имени подтверждён для именованной и универсальной форм SPXML, а также для имени с дефисом. В поставке HCM `tools_component.is_init` проверяет состояние инициализации в PackageManager. В сверенной ревизии деклараций отсутствуют и этот метод, и `GetSharedDoc`. [Описание кеша компонента в WebSoft](https://wshcm-docs.boristype.dev/news/platform/7117675939760107984.html), [декларации tools_component](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/tools_component/index.d.ts), [декларации core](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts), [приёмка объектов](startup-objects.md).

Ошибка init завершает push с указанием причины. Загрузка и инициализация автоматически не повторяются. Устаревшие файлы на сервере сохраняются.

[DebouncedPushQueue](../../packages/bt-cli/src/core/pushing/queue.ts) объединяет
запросы за 500 мс, сериализует push и планирует ещё один после изменений во
время текущего. Это замена устаревшего push stub; keyboard UI/HMR сюда не входят.
Shutdown вызывает session.close, но не содержит отдельного ожидания уже идущего
execute. Корректное graceful shutdown при активном upload остаётся конкретным
lifecycle вопросом, а не доказанным crash.

## Конфигурационные ловушки

[config.ts](../../packages/bt-cli/src/core/pushing/config.ts) сливает CLI/file/defaults.
Однако Commander задаёт default `--https=false`; поэтому one-shot push без
флага перекрывает `https=true` файла. Dev без CLI connection options этого не
делает. HTTPS не меняет port=80. [properties.ts](../../packages/bt-cli/src/core/utils/properties.ts)
использует split('=',2), режет пароль с `=`, не снимает quotes/escapes и не
делает env interpolation. Эти особенности документированы как действующие
ограничения; необходимость менять parser/HTTPS default — отдельные bugfixes.

## Почему один ZIP

[artifact pipeline](../../packages/bt-cli/src/core/artifacting/index.ts) проверяет
dist и вызывает [stageMainArchive](../../packages/bt-cli/src/core/artifacting/stages/main-archive.ts).
Он кладёт все root items, **включая components**, в `artifact/main.zip`.
Component splitting из старого public guide не реализован и удалён из контракта;
это исправление знания, не изменение упаковки. `--clean` удаляет artifact dir,
без него main.zip перезаписывается, прочие старые файлы остаются. Архив не
содержит автоматически generated manifest и не обещает deterministic bytes.

[Пользовательский push](../../docs/guides/push-deploy.md),
[properties](../../docs/reference/btconfig-properties.md), [artifact](../../docs/reference/artifact-command.md).

## Чтение физических файлов со стенда

`btc download` передаёт настройки и пути публичному `WshcmDownloader` из ws-client. Серверная часть проверяет атрибуты пути через штатный .NET-мост, перечисляет один уровень за запрос и читает диапазоны `[start,end)`. Это отдельная операция от передачи ZIP по operationId. Диапазоны и перечисление описаны в [LoadFileDataRange](https://wshcm-docs.boristype.dev/datex/common/7172076235998782836.html) и [ReadDirectoryByPath](https://wshcm-docs.boristype.dev/news/monolith/6722114995088217649.html). Декларации сверены в [wshcmx/types, lib/core/index.d.ts](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts).

На Linux HCM 2025.2.1333 C-runtime проверены передача дерева с чанками до 4 МиБ, точное совпадение текстовых и бинарных файлов, `push` и обновление через `dev`. [Проверка](../../packages/dotnet/probes/HttpMapping/Cli/verify.mjs) пропускает только ожидаемые HTTP-маршруты Kestrel. Согласованный снимок изменяемого дерева не гарантируется. Windows HCM требует отдельной проверки.

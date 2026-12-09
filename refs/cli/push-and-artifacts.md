# Push, retry и архивы

ZIP и online push — два независимых потребителя готового `dist/`. Ни один
не выполняет build/link и не делает module pipeline безопасным по памяти.

[DeploySession](../../packages/bt-cli/src/core/pushing/session.ts) держит клиент
и evaluator; one-shot создаёт/закрывает её, dev queue инициализирует лениво и
переиспользует. Close удаляет evaluator best-effort, не выполняет отдельный logout.
[upload.ts](../../packages/bt-cli/src/core/pushing/upload.ts) передаёт `dist/*`
в `WshcmUploader` с destination `x-local://`; старое описание per-file
`evaluator.eval(upload_code)` и ресурсов `btc/resources/upload_prepare.bs`
не является текущим кодом.

Сначала push применяет глобальную регистрацию служебных объектов из `api_ext.xml`, если она есть. Затем сбрасывает кеш `bt.require` и вызывает инициализаторы компонентов (кроме `bt-runtime`) в порядке обхода каталогов, затем standalone OnInit в порядке XML. Для одной глобальной регистрации сброс кеша пропускается. Если все последующие вызовы относятся к компонентам с собственными объектами, сброс выполняется только при наличии `bt` на сервере. [Код reinit](../../packages/bt-cli/src/core/pushing/reinit.ts)

Для компонента с `bt-startup-objects/active.txt` push проверяет `tools_component.is_init(name)` и вызывает `GetSharedDoc(name).BtInitWithStartupObjects()` один раз. Этот метод вызывает штатный `init()` компонента с его полями и методами. Литеральное имя поддерживает дефисы. Отключённый или ещё не загруженный компонент завершает push с диагностикой. Для обычных компонентов сохраняется вызов `<dirname>.init()`, которому требуется имя, допустимое как идентификатор. [Сбор вызовов](../../packages/bt-cli/src/core/pushing/init-scripts.ts)

На Linux HCM 2025.2.1333 C-runtime после замены JS на диске `GetSharedDoc(name)` возвращал прежний загруженный экземпляр. При первом добавлении XML в существующий компонент требуется перезапуск HCM для загрузки нового метода. Дальнейшие поставки XML используют его и читают текущий `active.txt`. На этом стенде вызов по строковому имени подтверждён для именованной и универсальной форм SPXML, а также для имени с дефисом. В поставке HCM `tools_component.is_init` проверяет состояние инициализации в PackageManager. В сверенной ревизии деклараций отсутствуют и этот метод, и `GetSharedDoc`. [Описание кеша компонента в WebSoft](https://wshcm-docs.boristype.dev/news/platform/7117675939760107984.html), [декларации tools_component](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/tools_component/index.d.ts), [декларации core](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts), [приёмка объектов](startup-objects.md).

Ошибка init завершает push с указанием причины. Повторная отправка после начала активации отключена. Kestrel также не повторяет загрузку после потери ответа. Для сетевой ошибки при загрузке SOAP сохраняет существующую попытку reconnect. Частичные эффекты initialization возможны до потери ответа. Транзакция deploy
и удаление серверных orphan files этим кодом не обещаются.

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

На Linux HCM 2025.2.1333 C-runtime через SDK и CLI проверено дерево с бинарным файлом 600013 байт (три чанка), скрытым и пустым файлами, пустым каталогом и ссылкой на родительский каталог. SHA-256 файла на стенде и после скачивания совпал. При скачивании одного XMD по `x-local://` размером чанка 50 байт SHA-256 также совпал. Дополнительно проверен чанк 4 МиБ с остатком 19 байт. На этом стенде `GetAttributes(...).ToString()` через `mscorlib` вернул флаг `ReparsePoint` для символической ссылки. Для `x-local://wt` и `/WebsoftServer/wt/` нативно сверены списки с включённой и отключённой фильтрацией временного модуля: разница состояла ровно из файла текущего evaluator. Подтверждения из Windows HCM пока нет. Операция не блокирует изменения источника. Для копирования живого дерева с гарантией снимка нужен другой контракт.

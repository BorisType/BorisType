# Поставка Kestrel и установщик SDK

`packages/ws-client/src/hcm` владеет платформенными операциями, BS resources,
input/response validation и read grants. `WshcmApi(evaluator)` не владеет
инициализацией/закрытием evaluator. MCP содержит адаптеры формата и регистрации;
тот же API доступен другим Node consumers, включая CLI. XML остаётся XML,
XQuery возвращает typed данные: integer как bigint, real как number.
MCP выбирает JSON-представление отдельно; [контракт](../../docs/reference/ws-client-values.md).

## Первый запрос к поколению

[AdminAccess](../../packages/dotnet/probes/HttpMapping/Cli/AdminAccess.cs)
ожидает [очередь прогрева](../../packages/dotnet/probes/HttpMapping/Cli/ScriptWarmup.cs)
до создания контекста Datex. Это защищает и первое обращение к `access.bs`.
После проверки прав вызываются девять служебных функций. Проверяем имя каждой
библиотеки. Авторизация и нативные вызовы остаются на одном потоке.
Отказ, исключение или несовпадение имени оставляют поколение неподготовленным.
Следующий запрос может выполнить новую попытку. После успешного прогрева
готовность принадлежит конкретной сборке в процессе, проверка прав выполняется
заново на каждом запросе.

Семафор `bs-warmup` общий для поддерживающих прогрев поколений. У готового
поколения рабочий запрос проходит без ожидания этого семафора. Загрузчик v2
сохраняет прежнюю очередь `firstQuery` для первого XQuery, в том числе у старых
клиентов. Старые DLL не получают новый прогрев автоматически.
[Проверки и ограничения](../research/dotnet/20-script-warmup.md).

## Состав npm-пакета

- [prepare-kestrel.mjs](../../packages/ws-client/tools/prepare-kestrel.mjs) готовит
  `resources/kestrel` с загрузчиком, транспортом, серверными ресурсами и манифестом.
  Исходники файловых операций компилируются в транспорт. Упаковка проверяет
  закреплённый манифест, состав, SHA-256 и идентификаторы сборок.
- [prepare-runtime.mjs](../../packages/ws-client/tools/prepare-runtime.mjs) готовит
  `resources/dotnet` с манифестом схемы 2, DLL установщика и `.deps.json`.
  SHA-256 предварительной сборки задаёт уникальное имя
  `BorisType.RuntimeBootstrap.B<hash>` при повторной публикации. Это защищает от
  совпадения имён в кеше `GetAssembly`. Метаданные читаются из PE.
- [Проверка архива](../../tools/release.mjs) сверяет фактические файлы npm-пакета.
  Устаревший дескриптор `component` и дополнительная файловая библиотека
  в комплект не входят.

## Установка

[SDK](../../packages/ws-client/src/hcm/runtime/kestrel.ts) использует
одноразовые вызовы через административный SOAP только для установки. Все инструменты, включая `execute`, используют прямые [маршруты Kestrel](../mcp/transport-and-lifecycle.md). Сначала проверяется доступ
и комплект транспорта. [Подготовка установщика](../../packages/ws-client/src/hcm/runtime/runtime.ts)
сверяет манифест, размер и хеш обоих локальных файлов. После записи в
`dotnetcore/shared/.boristype-runtime/bootstrap/<id>` SDK повторно проверяет
полученные с ноды байты перед загрузкой сборки.
[KestrelInstaller](../../packages/dotnet/src/BorisType.RuntimeBootstrap/KestrelInstaller.cs)
публикует поколение в `components/bt_cli_transport_v1`. Ответ сверяется с
`transportId` и `buildId`, активация проверяется через HTTP.

`wshcm_runtime_status` и `btc transport status` проверяют поколение без установки.
Первая обычная операция при `auto` может запустить установку. См.
[режимы, состояния и перезапуск](../../docs/guides/kestrel.md).
Файловые операции используют [маршрут Kestrel](bridge.md) без предварительного
SOAP-вызова для отдельной DLL. Старые каталоги на ноде автоматически не удаляются.

## Проверка перехода

На отдельной Linux HCM `websoft/hcm:2025.2.1333` с PostgreSQL 16 без
`BorisType.FileSystem.dll` установка через `btc transport install` перевела
поколение `d291255cf0c385097e9223b904e8adbfe9f8d5d383894c00ada173769fba5d4d`
из `missing` в `active` с `registration=hot`. После перезапуска той же ноды
получены `registration=startup` и `restart=none`.
[Файловые серии](../../packages/mcp-server/test/e2e/) `files.test`, `edit`,
`read-aware` и `search` прошли в обоих режимах регистрации, по 32 проверки.
После перезапуска также прошли две проверки журналов через SOAP и Kestrel.
Проверены `buildId`, SHA-256 установленного транспорта и отсутствие отдельной
файловой DLL в каталоге приложения. Windows HCM и балансировка между нодами
в эту проверку не входили.

## Основания и пределы

Datex.Core из Linux HCM2025.2.1333 показывает by-name lookup, root restrictions,
recursive resolver и cache, включая null path. Поэтому helper нельзя сначала
запрашивать отсутствующим. Произвольный каталог под AppDirectoryPath недостаточен:
используется настроенный `dotnetcore/shared`; SDK не меняет DOTNETLIBS-PATH.
Нестандартная конфигурация без shared даст диагностическую ошибку bootstrap.

[Исследование загрузчика](../research/ws-client-runtime/loader-research.md),
[уточнение путей](../research/ws-client-runtime/loader-paths.md),
[native acceptance и ошибки BS](../research/ws-client-runtime/results.md).
Эти исследования относятся к прежней установке отдельной файловой DLL.

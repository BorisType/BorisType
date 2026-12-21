# BorisType .NET workspace

Файловый код `src/BorisType.FileSystem` входит в сборку
`BorisType.CliTransport.<transportId>.dll`. Его отдельный проект нужен для
разработки, managed-тестов и локальных проб. Отдельная файловая DLL и
установочный ZIP больше не поставляются. `BorisType.RuntimeBootstrap` остаётся
установщиком Kestrel. [Настройка для пользователя](../../docs/guides/kestrel.md).

## Требования и команды

- Сборка ws-client из исходников готовит bundled DLL, поэтому требует SDK из
  корневого `global.json`: **9.0.320**, с разрешёнными более новыми patch этой feature band.
- Target framework библиотек — **net9.0**, без RID/AOT и self-contained CLR.
  SDK машины сборки и CLR внутри HCM — разные установки.
- Node.js/pnpm используются из `.node-version` и root `package.json`.

Из корня BorisType:

```sh
pnpm install --frozen-lockfile
pnpm build:dotnet
pnpm test:dotnet
pnpm test:dotnet:pack
```

Private npm wrapper `@boristype/dotnet-workspace` содержит только эти команды.
Turbo build ws-client вызывает отдельную подготовку runtime bundle. C# зависимости задаются `ProjectReference`,
а версии NuGet packages — в `Directory.Packages.props`. Wrapper не публикуется
и исключён из Changesets; версию каждой C# библиотеки задаёт её `.csproj`.

Прямой .NET путь, без pnpm:

```sh
dotnet restore packages/dotnet/BorisType.DotNet.slnx --locked-mode
dotnet build packages/dotnet/BorisType.DotNet.slnx -c Release --no-restore
dotnet test packages/dotnet/BorisType.DotNet.slnx -c Release --no-build --no-restore
```

NuGet lock files включены в git. После намеренного обновления dependencies:
`dotnet restore packages/dotnet/BorisType.DotNet.slnx --force-evaluate`, затем
проверить и закоммитить lock diff. Bin/obj/dist исключены из git и Prettier.

## Структура

```text
packages/dotnet/
  BorisType.DotNet.slnx
  Directory.Build.props
  Directory.Packages.props
  src/BorisType.FileSystem/
  src/BorisType.RuntimeBootstrap/
  tests/BorisType.FileSystem.Tests/
  tests/BorisType.RuntimeBootstrap.Tests/
  probes/PlainProbe/
  probes/DatexProbe/                   # отдельная manual сборка, вне solution
  tools/AssemblyIdentity/              # execution-free PE metadata reader
  test/runtime-bundle.test.mjs
```

Новая библиотека получает соседний проект в `src/`, отдельный test project и
запись в solution. Общие props применяются автоматически. Не создавать пустые
адаптеры или дополнительные assemblies без конкретного потребителя.

## Сборка транспорта и установщика

При заданном `KestrelTransportId` проект [CliTransport](probes/HttpMapping/Cli/CliTransport.csproj)
компилирует исходники файловых операций непосредственно в транспорт.
Без этого параметра локальные пробы используют обычный `ProjectReference`.
`LibraryInfo.GetMetadataJson()` сообщает версию файлового API для проверки обработчиком.
Изменение файлового ядра требует пересборки и обновления закреплённого поколения Kestrel.

`pnpm test:dotnet:pack` проверяет поставку установщика SDK. Тест публикует
его в отдельный каталог и сверяет состав, метаданные PE и хеши файлов.
[Проверки поставки](../../refs/dotnet/managed-runtime.md).

## Probes и платформенные ссылки

[Ручные native probes](probes/README.md) перенесены из MCP-пакета без изменения
BS. PlainProbe входит в default build. DatexProbe требует отдельного
`WebsoftReferenceDir` с Datex.Global.dll из целевого сервера, **вне git**, и не
входит в solution. Для platform references используется `Private=false`.

Известный callback `DatexGlobal.EncodeJson` завершал HCM 2025.2.1333 с exit 139
в SOAP evaluator. Он сохранён для исследования и исключён из обычного runner.
Причина не установлена; результат не обобщается на все Datex API.

Происхождение и evidence: [дизайн](https://github.com/BorisType/BorisType/blob/main/refs/dotnet/workspace.md),
[native DLL experiment](https://github.com/BorisType/BorisType/blob/main/refs/research/mcp/06-dotnet-probe.md),
[референс wshcmx/net](https://github.com/BorisType/BorisType/blob/main/refs/research/mcp/07-wshcmx-net-reference.md).

## Файловый поиск

Статический string ABI: `BorisType.FileSystem.Search.FindJson(rootPath, requestJson)`.
`rootPath` — абсолютный физический путь существующего каталога; относительный путь
отвергается. Файловый обработчик Kestrel разрешает `x-local://` на ноде.
Core не знает платформенные URL и не выполняет callbacks в Datex.

System.IO не воспроизводит платформенный storage hook: существующий физический
путь и логический `x-local` URL могут обозначать разные данные на диске и в
`spxml_blobs`. DLL оперирует физическими байтами; изменение диска не обновляет
SQL blob. [Native сравнение](https://github.com/BorisType/BorisType/blob/main/refs/research/dotnet/15-url-storage-routing-research.md).

```csharp
string json = BorisType.FileSystem.Search.FindJson(
    physicalRoot,
    "{\"pattern\":\"**/*.bs\",\"query\":\"needle\",\"excludePatterns\":[\"vendor/**\"]}");
```

Без query API возвращает совпавшие имена без чтения содержимого. Query по умолчанию
literal; `regex=true` включает .NET regex по отдельным строкам с timeout 50 ms.
`ignoreCase` относится к содержимому, globs остаются ordinal case-sensitive.
Поддержаны `*`, `?`, полный segment `**`; patterns без `/` проверяют basename на
любой глубине. `vendor/**` исключает и обход каталога. Нет brace/class globs.

Ответ: apiVersion, matches, limitReason, stats, skipped. Для содержимого hit
содержит relative path, line/column (1-based, UTF-16) и text строки без newline;
для имён — только path. Разделитель segments всегда `/`; backslash и colon в
Linux-имени сохраняются как данные. Это не путь для разрешения на ОС клиента.

Default budgets: 200 results, 10000 entries, depth 10, 1 MiB/file, 16 MiB/read,
2000 ms, 2000 UTF-16 units/line. Hard maxima и все options — в
[контракте поиска](https://github.com/BorisType/BorisType/blob/main/refs/dotnet/search.md). JSON DLL и финальный
MCP JSON ограничены 256 KiB. При нехватке budget limitReason явно указывает
results/entries/bytes/time/regex/output. Пустой matches при limitReason != null
не означает отсутствие совпадений. Счётчики skipped показывают пропуски links,
depth, tooLarge, binary, invalidEncoding, longLines и ioErrors.

UTF-8 декодируется строго, начальный BOM убирается; NUL означает binary. Другие
кодировки не угадываются. Symlink/junction не обходятся, root и ancestors не
могут быть reparse points. Это не защита от конкурентной подмены filesystem paths.
Deadline cooperative: блокирующий syscall/сетевая FS может задержать возврат.
Специальные файлы и VFS аттестацию не проходили.

Управляемый потребитель может вызвать `FindJsonWithCancellation` с
CancellationToken. Отдельное имя сохраняет однозначность bridge entry FindJson.

### Установка для MCP

SDK поставляет поколение Kestrel вместе с обработчиком файлов. Сборка
`pnpm --filter @boristype/ws-client build` проверяет комплект Kestrel и готовит
установщик в `resources/dotnet`. При `auto` установить поколение может первый запрос
на чтение. Для самостоятельной проверки используйте `btc transport status --json`.

Для `test:e2e:search` и остальных файловых проверок заранее установите
поколение из того же SDK. Тесты не запускают и не перезапускают HCM.
[Историческая проверка поиска по SOAP](../../refs/research/dotnet/06-search-results.md).

## Файловое API 2 и учёт чтений в MCP

`BorisType.FileSystem.Files` предоставляет методы ReadJson, WriteJson, WriteTextJson,
ListJson, DeleteJson, EditJson, EditTextJson, CreateDirectoryJson, InfoJson и MoveJson. Каждый принимает `(string physicalPath, string requestJson)` и возвращает
JSON string API 2. Пути абсолютные; links/junctions и их ancestors отвергаются.
Для MoveJson request.destination — тоже physical path, преобразуемый BS bridge.

ReadJson принимает optional startLine/endLine и возвращает exact content, sha256
исходных bytes с BOM, bom, line/UTF-16 coordinates. Text file/result <=1 MiB;
диапазон не позволяет читать oversized file. WriteJson mode=create по умолчанию
запрещает overwrite. Mode overwrite требует expectedSha256 и повторной проверки
bytes перед commit. Write добавляет BOM; edit сохраняет BOM и остальные newlines.

WriteTextJson и EditTextJson принимают разовую команду CLI. Для замены или правки можно передать expectedSha256. Сервер сравнивает его с исходными байтами перед изменением.

EditJson требует expectedSha256 и allowedRanges `{start,end}` исходного UTF-16
текста. Непустые oldText должны быть unique (включая overlapping matches) и целиком
лежать в покрытии. Последовательные edits сдвигают покрытие и учитывают введённый
newText. Все patches проверяются до записи; dryRun возвращает полный preview без
записи. JSON <=8 MiB, listing <=10000 entries, edits <=100. Errors versioned,
с code/message и 1-based editIndex, если применимо.

MCP хранит read-token/ranges отдельно для createServer; DLL не хранит сессий и не
доказывает предшествующее чтение сама. Клиент использует только token/ranges,
предоставленные MCP. Подробности накопления диапазонов, TTL, invalidation и
отсутствующей гарантии границ чата — в [MCP README](https://github.com/BorisType/BorisType/blob/main/packages/mcp-server/README.md).

CreateDirectoryJson создаёт missing parents, existing directory — created=false;
цепочка не транзакционна. InfoJson не читает содержимое: name/isDirectory,
modifiedUtc и sizeBytes для файла, включая binary/large files. ListJson ordinal,
nonrecursive, отмечает links без traversal. DeleteJson только для existing file.

MoveJson использует Linux renameat2(RENAME_NOREPLACE) или Windows MoveFileExW без
COPY_ALLOWED/REPLACE_EXISTING. Нет скрытого copy/delete: CrossDevice либо explicit
unsupported error. Другие ОС не поддержаны этим методом. Binary bytes не
декодируются и не переписываются. Windows native branch предназначена для managed CI;
локальный запуск на Linux не подтверждает загрузку DLL в Windows HCM.

Write/edit готовят temp рядом с target, flush и rename. Mutation lock защищает
собственные вызовы одного экземпляра DLL. Последняя проверка bytes и rename не
составляют атомарный cross-process CAS; строгая защита окна отложена. Existing
Unix rwx сохраняются, новые файлы имеют 0600 с учётом umask; owner/ACL/inode/hardlinks
без гарантии. VFS, special files и hard syscall cancellation не обещаются.

Версия файлового API поставляется вместе с поколением Kestrel.
[Контракт](https://github.com/BorisType/BorisType/blob/main/refs/dotnet/files-and-read-grants.md),
[план проверки](https://github.com/BorisType/BorisType/blob/main/refs/dotnet/files-and-read-grants.md).

До перехода на Kestrel DLL alpha.4/API 2 прошла native acceptance всех девяти файловых MCP tools и read guards на
Linux HCM 2025.2.1333 / CLR 9.0.11. [Результаты](https://github.com/BorisType/BorisType/blob/main/refs/research/dotnet/13-read-aware-files-results.md).

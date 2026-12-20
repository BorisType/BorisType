# Независимые DLL: сборка, metadata и упаковка

`packages/dotnet` объединяет независимые C# проекты общей solution, SDK и
настройками сборки. У каждой библиотеки свой `.csproj`, assembly, зависимости
и версия. Первая — `BorisType.FileSystem`; будущие библиотеки не обязаны
становиться её модулями. [Принятое решение](../decisions/2026-11-06-dotnet-workspace.md).

SDK выбирается из [global.json](../../global.json), target framework — из
[Directory.Build.props](../../packages/dotnet/Directory.Build.props), NuGet
versions — из [Directory.Packages.props](../../packages/dotnet/Directory.Packages.props).
SDK разработчика, target framework DLL и CLR работающего HCM — разные параметры.
Сборка ws-client теперь готовит managed bundle и требует SDK; npm consumers
получают готовые bytes. Private npm wrapper предоставляет отдельные build/test
задачи, а C# project graph определяется `ProjectReference`/solution.

## Идентичность локальной библиотеки

`BorisType.FileSystem.LibraryInfo.GetMetadataJson() -> string` доступен без
Datex context. JSON содержит `id`, `version`, `apiVersion`, `capabilities`.
Version берётся из AssemblyInformationalVersion, API — из MSBuild-generated
assembly metadata `BorisType.ApiVersion`; git revision автоматически к версии
не добавляется. Сверять следует metadata собранного локально проекта,
[csproj](../../packages/dotnet/src/BorisType.FileSystem/BorisType.FileSystem.csproj)
и [LibraryInfo](../../packages/dotnet/src/BorisType.FileSystem/LibraryInfo.cs).

Текущий исходный контракт — **0.1.0-alpha.5 / API 2**, capabilities
`search/files/edit/read-ranges/read-preconditions/mkdir/info/move/text-mutations`.
Alpha.1/API 1 была metadata-only, alpha.2 добавила search, alpha.3 — files/edit.
В поставке версию файлового кода определяет поколение Kestrel.
[CliTransport.csproj](../../packages/dotnet/probes/HttpMapping/Cli/CliTransport.csproj)
при заданном `KestrelTransportId` включает `BorisType.FileSystem/*.cs` напрямую.
Для локальных проб без этого параметра остаётся `ProjectReference`.

## Поставка

[Подготовка SDK](../../packages/ws-client/tools/prepare-runtime.mjs) выпускает только
установщик Kestrel. Состав пакета и проверка PE описаны в [managed runtime](managed-runtime.md).
Установочный ZIP отдельной файловой библиотеки больше не создаётся.

## Проверки и границы

Из корня checkout с доступным SDK:

```sh
pnpm build:dotnet
pnpm test:dotnet
pnpm test:dotnet:pack
```

Managed tests проверяют reflection string ABI и настоящую временную ФС.
[Проверка поставки](../../packages/dotnet/test/runtime-bundle.test.mjs)
запускает реальную публикацию установщика в двух каталогах и сверяет
состав, идентификаторы и хеши.
[CI](../../.github/workflows/dotnet.yml) выполняет managed/build/pack на Ubuntu
и Windows; это **не Windows HCM acceptance**. Исторический результат этой
матрицы для `a399e44` сохранён в [checkpoint](../research/mcp/08-filesystem-checkpoint.md).

Default solution не требует vendor reference. DatexProbe собирается отдельно
с `WebsoftReferenceDir`, `Private=false`; vendor DLL не копируется в output.
[Ручные probes](../../packages/dotnet/probes/README.md) не входят в CI и не
поднимают stand. Первоначальная локальная managed проверка 2026-11-06 шла на
CLR 9.0.22; native bridge — на HCM CLR 9.0.11. Она не повторялась при миграции
документации. Build/pack/lock hashes не решают host ABI, hot replacement или
совместимость сторонних dependencies: это отдельные проверки целевого HCM.

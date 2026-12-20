# Тестовая .NET DLL для WebSoft HCM

Исследовательский пример, не новый MCP tool. Подробности и ограничения:
[результат native-проверки](https://github.com/BorisType/BorisType/blob/main/refs/research/mcp/06-dotnet-probe.md).
До переноса в общий workspace на Linux HCM 2025.2.1333 / .NET 9.0.11
проверены **19/19** условий smoke-прогона. Перенос путей сам по себе не является
новой native-проверкой.

2026-12-20 повторная проверка через Kestrel прошла **19/19** на Linux HCM
2025.2.1333 C-runtime, .NET 9.0.11 и Datex.Global 2.25.12.4. Обе проверки
очистки прошли. SHA256 отправленного `bridge.bs` совпал с локальным
`484e64837f6351560c178c7be7afeabecbe40c178697a1f4c24a063c2de1f7e8`.

## Что требуется

- .NET **9 SDK** на машине сборки и собранный `packages/ws-client` в этом workspace.
- Существующий локальный HCM с работающим DotNetCoreHost и доступом к Docker
  с Linux-хоста; стенд запускается и останавливается отдельно от runner.
- Установленное поколение Kestrel из текущего SDK. `run.mjs` использует
  `transportInstall: "manual"`. Проверить установку можно через `btc transport status`.
- Для `PlainProbe` сторонние сборки и NuGet packages не нужны.
- Для `DatexProbe` нужна `Datex.Global.dll` **из целевой установки** вне git.

`PlainProbe` содержит обычные статические методы и JSON serializer из .NET.
`DatexProbe` отдельно проверяет compile-time reference и переданный HCM-контекст.
Обе сборки — class library, net9.0 / AnyCPU, без RuntimeIdentifier и NativeAOT.
`bin/obj` игнорируются; probes не включены в публикуемый MCP package.

## Извлечение платформенной ссылки

Из корня репозитория, подставив контейнер своего **локального тестового стенда**:

```sh
WSHCM_PROBE_CONTAINER=boristype-c-runtime-net9-wt-1
WSHCM_PROBE_REFS=/absolute/path/outside-repository/references/linux
mkdir -p "$WSHCM_PROBE_REFS"
docker cp "$WSHCM_PROBE_CONTAINER:/WebsoftServer/dotnetcore/core/linux/Datex.Global.dll" "$WSHCM_PROBE_REFS/Datex.Global.dll"
sha256sum "$WSHCM_PROBE_REFS/Datex.Global.dll"
```

`docker cp` работает и с остановленным контейнером. Не добавлять vendor DLL в git.
`Private=false` в csproj исключает её копирование в output; на runtime используется
сборка самой платформы. Другие платформенные зависимости этому примеру не нужны.

Документация указывает `dotnetcore/core/windows` для Windows и
`dotnetcore/core/linux` для Linux. Исследованный контейнер содержит только Linux
вариант Datex.Global. Для API другой установки следует извлекать её собственные
ссылки; совместимость версий и переносимость DatexProbe на Windows здесь не проверены.
Native `.so`/Windows DLL не нужно копировать в собственный проект без конкретной
зависимости. Наличие расширения `.dll` само по себе не означает зависимость от Windows.

## Сборка

```sh
dotnet build packages/dotnet/probes/PlainProbe/PlainProbe.csproj -c Release
dotnet build packages/dotnet/probes/DatexProbe/DatexProbe.csproj -c Release -p:WebsoftReferenceDir="$WSHCM_PROBE_REFS"
```

Получатся `BorisType.PlainProbe.dll` и `BorisType.DatexProbe.dll` в
соответствующих `bin/Release/net9.0/`. Self-contained publish, копирование CLR и
извлечение всего dotnetcore не требуются: код исполняется в CLR сервера.

## Ограниченный native smoke

Следующие действия предназначены только для выбранного тестового стенда.
Перед запуском должны пройти HTTP/authentication smoke; нужен эксклюзивный доступ.
`DOTNETLIBS-PATH` должен включать `dotnetcore/shared` — в исследованной установке
он уже включён. Этот пример не меняет xHttp.ini и не регистрирует компонент.

```sh
docker exec "$WSHCM_PROBE_CONTAINER" mkdir -p /WebsoftServer/dotnetcore/shared
docker cp packages/dotnet/probes/PlainProbe/bin/Release/net9.0/BorisType.PlainProbe.dll "$WSHCM_PROBE_CONTAINER:/WebsoftServer/dotnetcore/shared/BorisType.PlainProbe.dll"
docker cp packages/dotnet/probes/DatexProbe/bin/Release/net9.0/BorisType.DatexProbe.dll "$WSHCM_PROBE_CONTAINER:/WebsoftServer/dotnetcore/shared/BorisType.DatexProbe.dll"
pnpm --filter @boristype/ws-client build
export WSHCM_PROBE_CONTAINER
# Передать WSHCM_USER и WSHCM_PASSWORD через environment своего тестового стенда.
NODE_USE_ENV_PROXY=0 node packages/dotnet/probes/run.mjs
```

Runner читает `bridge.bs` без изменений, печатает image ID, SHA256 кода и DLL,
проверяет арифметику через `POST execute` и вызывает скрипт один раз.
Node сравнивает значения и типы, декодирует JSON независимо от платформы.
После `Evaluator.close()` runner через Docker сверяет список `unsafe_eval_*.bs`
с исходным. Kestrel не создаёт таких файлов. Повторной отправки при ошибке нет.
Таймаут HTTP не отменяет работу на сервере. Перед следующим запуском проверьте
состояние стенда.

Ожидаются `result: "OK"`, `checks: 19`, `evaluatorCleanup: true` и
`independentCleanup: true`. Runtime/version берутся из реально исполняемой DLL.
Проверки Windows или других версий HCM этим результатом не заявляются.

Фактически работающая форма вызова:

```js
var assembly = tools.dotnet_host.Object.GetAssembly("BorisType.PlainProbe.dll");
return assembly.CallClassStaticMethod("BorisType.Probes.PlainBridge", "Ping", []);
```

У результата `GetAssembly` в этом пути метод вызывается **без `.Object`**.
`bridge.bs` собирает результаты в один отчёт и возвращает `EncodeJson(report)`.
В прежней версии JSON также [защищал текст при передаче через SOAP](https://github.com/BorisType/BorisType/blob/main/refs/research/mcp/04-local-e2e.md).
Текущий runner получает строку отчёта через Kestrel.

## Известное падение: обратный вызов EncodeJson

`DatexBridge.EncodeViaPlatform(value, DatexGlobal context)` успешно компилируется,
но на исследованном C-runtime вызов `context.EncodeJson(value)` завершал весь
HCM с **exit 139**, OOM false. Получение контекста отдельно работает. Причина
не установлена; запрещать по этому результату все Datex API или другие carriers
оснований нет.

Метод оставлен для исследования. `unsafe-platform-encode.bs` сохраняет вызов и
payload первого сбоя как отдельный кандидат для изоляции; сам файл отдельно не
запускался. Он **не входит в run.mjs**. Два исходных failing sequence описаны
в отчёте. Обычный smoke использует .NET JSON serialization и не вызывает этот метод.

## Очистка

Runner удаляет свой evaluator, но не DLL. После серии удалить только свои файлы
и остановить стенд, если он запускался для этого эксперимента:

```sh
docker exec "$WSHCM_PROBE_CONTAINER" rm -- /WebsoftServer/dotnetcore/shared/BorisType.PlainProbe.dll /WebsoftServer/dotnetcore/shared/BorisType.DatexProbe.dll
```

Managed-сборка может оставаться загруженной до завершения процесса. Обновление
уже загруженной DLL, unload/hot reload и долговременное использование не проверены.

Источники: [подключение Datex.Global](https://wshcm-docs.boristype.dev/news/platform/7117698192299190042.html),
[вызов C# библиотек](https://wshcm-docs.boristype.dev/news/platform/7181083125928132263.html).

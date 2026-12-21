# Транспорт, упаковка и жизненный цикл MCP

`@boristype/mcp-server` работает по stdio. От MCP, CLI и SDK до HCM все инструменты используют Kestrel. SOAP нужен только для установки серверного комплекта. Это правило распространяется на скрипты и инициализацию проекта.

## Граница установки

1. [Клиент SDK](../../packages/ws-client/src/client.ts) проверяет `GET /api/boristype/builds/<transportId>/status` и сравнивает идентификатор сборки с комплектом. Явный статус не устанавливает транспорт.
2. Только явная установка или отсутствие поколения (HTTP 404 без маркера при `auto`) открывает отдельную [сессию SOAP](../../packages/ws-client/src/installer-soap.ts). У неё собственные cookies. При `manual` обычная операция до установки завершается ошибкой. Отказ в доступе, отключение поколения или конфликт сборки не запускают установщик.
3. [Установщик](../../packages/ws-client/src/hcm/runtime/kestrel.ts) проверяет права, подготавливает bootstrap и публикует комплект. Каждый одноразовый `bt_install_*.bs` содержит одну фиксированную задачу, проверяет возраст и удаляется до её выполнения. После сбоя возможна попытка удалить только свой файл. Неопределённый результат установки проверяется статусом. Автоматического повтора команды нет.

Ответ `put_url_text_server` на Linux HCM 2025.2.1333 содержал `<Result VALUE-TYPE="undefined"/>`. Допускается также `true`. Ложный, отсутствующий или неоднозначный результат запрещает запуск. [Парсер](../../packages/ws-client/src/soap-utils.ts) различает типизированный `undefined` и отсутствие элемента и ищет подтверждение только в `Envelope/Body/CallMethodResponse/ResultData/Result`. Выполнение проверяет отдельную квитанцию и хеши. Чистые функции кодирования XML не выполняют HTTP-запросов.

## Рабочие запросы

[Таблица маршрутов](../../docs/reference/hcm-cli.md#маршруты-kestrel) общая для клиентов. Прежний JSON-адаптер `/api/spxml/CallMethod` конвертировал запросы в SOAP в памяти HCM. В текущем поколении адаптер и сериализатор удалены. [Загрузчик v4](../../packages/dotnet/probes/HttpMapping/Loader/Loader.cs) отклоняет старые вызовы с типом содержимого BorisType JSON. Прежние поколения без общего [механизма блокировок](../dotnet/managed-runtime.md#resource-gates) не получают запросы. Штатный SOAP HCM остаётся доступен другим клиентам.

`POST execute` принимает код как данные. [ExecuteEndpoint](../../packages/dotnet/probes/HttpMapping/Cli/ExecuteEndpoint.cs) вызывает `BtExecuteJson` из установленной библиотеки. Сервер проверяет полные права администратора и связывает вызов с автором запроса. Временные `unsafe_eval_*.bs` для инструментов не нужны. В npm входят готовое поколение и ресурсы установки. Отдельная файловая DLL не поставляется.

Для добавления инструмента реализуйте маршрут или используйте подходящую прямую операцию SDK. Не добавляйте вызовы SOAP, повтор через другой транспорт или публикацию кода во временном модуле. [Проверка npm](../../packages/ws-client/test/runtime-package.test.mjs) ограничивает место отправки SOAP и состав ресурсов. [Проверка восстановления](resilient-connection.md) контролирует трафик при реальном вызове.

`wshcm_runtime_diagnostics` использует `WshcmClient.getTransportDiagnostics` напрямую. Отсутствие маршрута не вызывает установку. Прогрев и последняя ошибка библиотеки относятся к поколению клиента. Снимки очередей, запросов и передач общие для процесса. Отказ до исполнения по HTTP 429 с известной причиной возвращается рабочему инструменту с `HcmBusy`. Запись не повторяем. [Результаты на Linux](../research/dotnet/23-kestrel-v4.md).

## Lifetime и неизвестный исход

`createServer(connection)` принимает внешнюю сессию. CLI запускает [ConnectionManager](../../packages/mcp-server/src/connection-manager.ts) лениво, параллельные вызовы ждут общей подготовки. Токены чтения живут в экземпляре API. После потери ответа выясните результат перед повтором. EOF, SIGINT и SIGTERM закрывают локальные ресурсы.

## SDK/dependencies и опубликованный artifact

Используется раздельная v2 линия `@modelcontextprotocol/server`/`client`,
StdioServerTransport импортируется из `server/stdio`, Zod schemas передаются
явным `z.object`/strictObject. Текущие версии — из
[manifest](../../packages/mcp-server/package.json)/lockfile: SDK ^2.4.0.
Переход сначала на legacy SDK 1.32.x, затем 2.3.1 с 14-дневным cooldown был
промежуточным этапом. Проверка только dist-tag старого имени пропустила stable
major с новыми package names. Для обновления нужны upstream release lines,
replacement names, engines/migration docs и repository supply-chain policy.

Источники migration:
[SDK README](https://github.com/modelcontextprotocol/typescript-sdk#readme),
[v2 guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2),
[npm server](https://www.npmjs.com/package/@modelcontextprotocol/server),
[npm client](https://www.npmjs.com/package/@modelcontextprotocol/client).
Документация main может описывать более свежий API; acceptance относится к
версии lockfile. [Датированный audit](../research/mcp/03-dependency-review.md)
сохраняет metadata и причины остаться на TS 6 Compiler API; его «latest» и
advisory status не являются свежей проверкой registry.

`test:pack` работает с настоящим tarball и workspace dependencies, проверяет
resources, отсутствие удалённых stubs, import/help/version. Это не fresh
registry install и не HCM connection. InMemoryTransport и subprocess stdio
проверяют initialize/list/call, unknown-tool InvalidParams, schema descriptions
и настоящий stdin/stdout с fake connection. VM выполняет настоящий BS template
с doubled platform/CLR. Ни один из них не доказывает C-runtime поведение.

Native `test:e2e*` требуют отдельного подготовленного Linux Docker stand,
для files/search заранее установленное поколение Kestrel, explicit credentials/container,
доступного IPv4/HTTP и эксклюзивного fixture scope. Они не разворачивают stand;
missing env — явная ошибка, не silent skip. Команды и prerequisites — в
[package README](../../packages/mcp-server/README.md). Для изменения prose
повторять HCM, crash/hang probes или устанавливать DLL не требуется.

## Что не следует восстанавливать из старых stubs

Прототип полагал, что MoveFile отсутствует и нужен text copy/delete. Но
[MoveFile documentation](https://wshcm-docs.boristype.dev/news/monolith/6722114747369980167.html#movefile)
и types core:2048 давали native API candidate; его binary/overwrite guarantees
тем аудитом не проверялись. Текущий managed move имеет собственный no-copy
contract. [ObtainDirectory](https://wshcm-docs.boristype.dev/datex/common/5620276892448878688.html#obtaindirectory)
описывает второй recursion argument; без него предположение mkdir-p не доказано.
В закреплённом [types core](https://github.com/wshcmx/types/blob/a3b1e43d0b2add53bbc1f2acc2c5128360e8c97b/lib/core/index.d.ts)
были GetFileModDate/UrlFileSize, а не имена FileModDate/FileSize из TODO.
Отсутствие этих имён в declarations не доказывало их отсутствия во всех HCM.
[LoadUrlText options](https://wshcm-docs.boristype.dev/datex/common/7172076235998782839.html#%D1%81%D0%B8%D0%BD%D1%82%D0%B0%D0%BA%D1%81%D0%B8%D1%81)
не заменяли native BOM/charset проверку; helpers в
[types tools](https://github.com/wshcmx/types/blob/a3b1e43d0b2add53bbc1f2acc2c5128360e8c97b/lib/tools/index.d.ts)
содержали unknown overload results, не подтверждение записи.

Старая feature-ветка также содержала duplicate htmlEntities в object literal
(TS1117), отсутствовавший в тогдашнем main. Перенос scoped MCP на новый main
предпочтён переносу старого root lockfile. Это исправленный исторический дефект,
Исторические ограничения SOAP относятся к прежнему пути выполнения.
проверяются отдельно от обновлений зависимостей.

[Установщик и проверка Kestrel](../dotnet/managed-runtime.md) описывает поставку,
регистрацию и проверку версии. Статус одного процесса не подтверждает
готовность других узлов.

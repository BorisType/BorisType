# Доступность MCP при выключенном HCM

MCP запускается независимо от HCM. `initialize`, `tools/list` и `ping` работают без сетевых запросов к стенду. Явный статус проверяет установленное поколение. Конфигурация с `soap` отклоняется до запуска.

## Поведение

[ConnectionManager](../../packages/mcp-server/src/connection-manager.ts) разделяет одну подготовку между параллельными запросами. При обрыве сессия сбрасывает признак готовности. Следующая явно запрошенная операция проверяет Kestrel заново. Токены чтения и локальные пакеты сохраняют свои сроки жизни. Фоновых опросов и автоматической повторной отправки нет.

## Ошибки и SDK

- До отправки кода `executionStatus` равен `not_started`. До попытки одиночной записи `writeStatus` равен `not_attempted`.
- HTTP 401/403 даёт `HcmAuthenticationFailed`, включая отказ при уже открытой сессии. Другие ошибки соединения дают `HcmUnavailable`. Ответ не включает секреты или тело ошибки HTTP.
- После потери подтверждения результат неизвестен. Для пакетов учитывайте `lastKnownOperation` и проверяйте квитанцию по `operationId`.
- `--connection-timeout-ms` задаёт срок каждого запроса подготовки, по умолчанию 5000 мс. Таймаут клиента не прекращает выполнение на сервере.

## Shutdown и проверки

EOF, SIGINT и SIGTERM завершают локальную сессию. Текущий клиент не создаёт и не восстанавливает временные библиотеки. [Старая диагностика #116](https://github.com/BorisType/BorisType/blob/25f41da3/refs/mcp/resilient-connection.md) применима к прежним клиентам.

[Сценарий с прокси](../../packages/mcp-server/test/e2e/connection-recovery.mjs) запускается через `node --test packages/mcp-server/test/e2e/connection-recovery.mjs` на отдельном стенде. Укажите `WSHCM_CONTAINER`, `WSHCM_HOST`, `WSHCM_PORT`, `WSHCM_USERNAME` и `WSHCM_PASSWORD`. Нужен установленный комплект. Прокси пропускает только маршруты поколений Kestrel. Он имитирует недоступность, отказ в доступе и обрыв после завершения записи, проверяет единственный запрос и фактическое изменение документа.

2026-12-20 на Linux HCM 2025.2.1333 C-runtime с .NET 9 и PostgreSQL 16 этот сценарий прошёл и при временной регистрации, и после перезапуска. Через прокси прошли `status`, `execute`, `packages`, `system/info`, `objects/mutate` и `objects/read`. Ответ на одну запись потерян намеренно. Повторного исполнения не было. Проверены токен чтения, ZIP, квитанции и очистка тестовых объектов. На обеих нодах после проверок не осталось `bt_install_*.bs` или `unsafe_eval_*.bs`.

## Два поколения Kestrel через stdio

[Приёмка stdio](../../packages/mcp-server/test/e2e/kestrel-stdio.mjs)
останавливает и запускает указанный контейнер HCM, устанавливает два поколения
и перезапускает HCM. Используйте только выделенный одноразовый Linux-стенд
без установленного транспорта, с доступным Docker IPv4 и портом 80.
Укажите `WSHCM_E2E_CONTAINER`, `WSHCM_E2E_USERNAME` и `WSHCM_E2E_PASSWORD`.

В двух копиях репозитория соберите SDK и MCP с разными `transportId` и одинаковым загрузчиком v3.
Запускайте из корня первой копии.

```sh
node packages/mcp-server/test/e2e/kestrel-stdio.mjs --restart-container /path/to/second-checkout
```

[Проверка на загрузчике v3](../research/dotnet/22-loader-v3.md). Данные ниже относятся к прежнему загрузчику.

2026-12-20 на Linux HCM 2025.2.1333 первой копией был SDK
(`transportId` начинается с `a098106d`), второй — SDK из `33dcfdbd`
(`d291255c`). Оба процесса stdio отдали `tools/list` при остановленном HCM.
После старта `wshcm_runtime_status` вернул `missing` для обоих поколений.
Первый MCP установил свой комплект через `wshcm_get_system_info`. SDK
отправил первые три байта файла. Второй MCP установил своё поколение
тем же вызовом. Первый SDK завершил передачу, первый MCP прочитал
`abcdef` и удалил файл.

На обоих соединениях до и после перезапуска прошли `wshcm_xquery` и
`wshcm_execute`. Поколение `a098106d` выполняло код через `POST execute`.
Регистрация сменилась с `hot` на `startup`. Передача завершилась до
перезапуска ноды. Сохранность незаконченных загрузок при перезапуске
здесь не проверялась.

## Основания и установка в клиенты

Это разделение следует [MCP lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)
и [tool execution errors](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#error-handling).
[MCP ping](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/ping)
проверяет MCP counterpart, а не обещает доступность downstream HCM.

[Claude Code](https://code.claude.com/docs/en/mcp#automatic-reconnection)
различает remote retry и stdio startup failure. В interactive stdio failure
может требовать ручного reconnect. [Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
имеет startup timeout и cached catalog readiness; opt-in lazy stdio startup
добавлен в [PR60039](https://github.com/openai/codex/pull/60039), merged 2026-11-07.
Кэш не заменяет живое соединение для tool call. Source проверен на
`openai/codex@bd3eaf7829187f18d05205222bf2f67c0af80fb4`,
`codex-rs/core/tests/suite/mcp_tool_cache.rs` (cached stdio first-use test).
[VS Code](https://code.visualstudio.com/docs/agents/run/manage-mcp-servers)
исключает error state из editor autostart; harness может иметь свои правила.
[Cursor](https://cursor.com/docs/mcp) документирует failed call/retry без общего
обещания бесконечного перезапуска stdio. Это сведения docs/source, не live tests
этих клиентов. Ссылки проверены 2026-11-18.

Регистрация через CLI клиента или будущий `boristype-mcp install` — отдельный
сценарий. В этой реализации клиентские конфиги не меняются. Исследуются штатные
`codex mcp add`, `claude mcp add`, явные client/scope/name, preview и сохранение
соседних записей; набор поддержанных клиентов ещё не утверждён.
[Варианты регистрации и источники](../research/mcp/connection-recovery/installer-research.md).

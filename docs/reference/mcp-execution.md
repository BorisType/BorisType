# Стенд, запросы и выполнение кода

Для проверки подключения начните со сводки стенда. Для чтения строк каталога используйте XQuery, для разового библиотечного вызова — BorisScript, для запуска уже настроенного агента — его ID. Все эти операции выполняются на стороне HCM под настроенной учётной записью.

[Все инструменты MCP](./mcp/) · [Подключение и ошибки](../guides/mcp-server.md)

## Как получить документ по коду

1. Через [`wshcm_list_object_types`](./mcp/wshcm_list_object_types.md) уточните имя каталога, например `cost_centers`.
2. Выполните [`wshcm_xquery`](./mcp/wshcm_xquery.md) с фильтром по коду. Если записей несколько, уточните выбор до изменения данных.
3. Передайте десятичный ID в [`wshcm_get_object`](./mcp/wshcm_get_object.md). В ответе будет полный экспортируемый XML и токен для правки. Проекции полей из запроса достаточно, если нужна только таблица значений.

## wshcm_get_system_info

[Узнать версии HCM, ОС и СУБД](./mcp/wshcm_get_system_info.md)

## wshcm_runtime_status

[Проверить поколение Kestrel без установки](./mcp/wshcm_runtime_status.md)

## wshcm_xquery

[Получить строки каталога или результат SQL](./mcp/wshcm_xquery.md)

## wshcm_execute

[Выполнить BorisScript и прочитать возвращённое значение](./mcp/wshcm_execute.md)

## wshcm_run_agent

[Запустить существующего серверного агента](./mcp/wshcm_run_agent.md)

## Журналы ноды

[Найти файл](./mcp/wshcm_list_logs.md) и [прочитать строки по метке или позиции](./mcp/wshcm_read_log.md).

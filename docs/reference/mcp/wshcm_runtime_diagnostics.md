# wshcm_runtime_diagnostics

Проверить состояние Kestrel на ответившей ноде. Требуется полный администратор. Инструмент доступен в стандартном сервере MCP и работает без установки и вызова SOAP.

## Пример вызова

```json
{}
```

Результат совпадает с [`btc transport diagnostics --json`](../cli/transport-diagnostics.md). Сверьте `warmup` и `failedLibrary`, затем `metrics.queues`, `metrics.requests`, `metrics.uploads` и `metrics.generations`. Счётчики общие для процесса. Прогрев относится к поколению текущего SDK. Диагностика не запускает общий прогрев и не меняет состояние поколений.

При отказе из-за перегрузки проверьте [условия HTTP 429](../../guides/kestrel.md#concurrency) перед новым вызовом.

## Связанные страницы

[`wshcm_runtime_status`](./wshcm_runtime_status.md) · [Все инструменты MCP](./)

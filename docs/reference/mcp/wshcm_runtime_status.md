# wshcm_runtime_status

Проверить поколение Kestrel на ответившей ноде без установки и без обращения к SOAP.

## Пример вызова

```json
{}
```

## Kestrel

Этот режим используется по умолчанию. Если скрипт обрабатывал статус `ready`, при переходе на Kestrel проверяйте `active` и `runtime.restart`.

Запрос проверяет поколение текущего SDK без установки даже при `auto`. Он может загрузить уже установленную DLL в память.

- `active` — маршрут и сборка совпали. Поля `transportId`, `buildId` и `runtime` имеют тот же смысл, что в [`btc transport status`](../cli/transport-status.md).
- `missing` — SDK не нашёл ожидаемый маршрут. Сравните `expected` с версией устанавливаемого SDK и проверьте, требуется ли перезапуск.
- `conflict` — под тем же `transportId` установлена другая сборка. Сравните `expected.buildId` и `buildId` до работы с нодой.

При HTTP 409 с `incompatible-transport` обновите MCP до версии с совместимым комплектом Kestrel. При `runtime.restart` со значением `recommended` или `required` следуйте [инструкции по перезапуску](../../guides/kestrel.md#restart).

За балансировщиком два запроса могут попасть в разные процессы. Для сведений о версии самой HCM используйте [`wshcm_get_system_info`](./wshcm_get_system_info.md).

## Связанные страницы

[Все инструменты MCP](./) · [Стенд, запросы и выполнение кода](../mcp-execution.md)

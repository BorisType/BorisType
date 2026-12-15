# btc packages status

Проверить квитанцию операции над пакетом по UUID.

```text
btc packages status <operation-id> [опции]
```

## Параметры

| Параметр | Назначение                                    |
| -------- | --------------------------------------------- |
| `--json` | Вывести структурированный результат в stdout. |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc packages status "$operation_id" --json
```

Используйте UUID операции, например из stderr команды импорта. Обратитесь к той же ноде под той же учётной записью. Запрос читает состояние операции без повторного импорта.

Возможны `running`, `completed`, `partial`, `failed` и `unknown`. Последние три дают код выхода 1. У `running` команда может завершиться с кодом 0 до окончания операции. Проверьте поле `status` и сверьте `verification`, `reportIds`, `downloadIds`. При недоступной квитанции проверьте целевые записи вручную.

## Связанные страницы

[`btc packages import`](./packages-import.md) · [`btc objects get`](./objects-get.md) · [`wshcm_get_package_operation`](../mcp/wshcm_get_package_operation.md) · [Все команды](./)

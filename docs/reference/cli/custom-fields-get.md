# btc custom-fields get

Прочитать упорядоченные поля и страницы одной области.

```text
btc custom-fields get <type> [опции]
```

## Параметры

| Параметр             | Назначение                                                               |
| -------------------- | ------------------------------------------------------------------------ |
| `--json`             | Вывести структурированный результат в stdout.                            |
| `--template-id <id>` | Десятичный ID владельца шаблона. Без параметра выбирается общая область. |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc custom-fields get subdivision --json
btc custom-fields get request_type --template-id "$request_type_id" --json
```

Первая команда читает общую область подразделений. Вторая открывает шаблон конкретного типа заявок. Для области без настроек возможны `exists: false` и пустые списки.

В JSON проверьте `scope`, `pages`, `fields` и `fieldTypes`. Сохраните `revision` для условного изменения определений. Изменение другой области общего реестра тоже может повлиять на ревизию.

## Связанные страницы

[`btc custom-fields list`](./custom-fields-list.md) · [`btc custom-fields patch`](./custom-fields-patch.md) · [`wshcm_get_custom_field_definitions`](../mcp/wshcm_get_custom_field_definitions.md) · [Все команды](./)

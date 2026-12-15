# btc custom-fields patch

Изменить определения полей и страниц одной области.

```text
btc custom-fields patch <type> --ops <json> [опции]
```

## Параметры

| Параметр                | Назначение                                                               |
| ----------------------- | ------------------------------------------------------------------------ |
| `--json`                | Вывести структурированный результат в stdout.                            |
| `--ops <json>` (обяз.)  | JSON-массив действий или `-` для чтения из stdin.                        |
| `--template-id <id>`    | Десятичный ID владельца шаблона. Без параметра выбирается общая область. |
| `--if-match <revision>` | Ревизия из `custom-fields get` для той же области.                       |
| `--dry-run`             | Показать результат без записи.                                           |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc custom-fields patch request_type --template-id "$request_type_id" \
  --ops '[{"op":"upsertPage","id":"delivery","set":{"title":"Получение"}}]' \
  --if-match "$revision" --dry-run --json
```

Передайте от 1 до 100 операций. Команда читает текущую конфигурацию и передаёт её ревизию при изменении. `--if-match` дополнительно сверяет ревизию с ранее прочитанной вами. Для файла используйте `--ops - < operations.json`. [Формат операций и правила доступа](../mcp/wshcm_patch_custom_field_definitions.md).

Проверьте `changed`, `writeStatus`, `fields` и `pages`. Чтобы применить результат, уберите `--dry-run`. Если задача касается значения поля в одной заявке, измените XML самой заявки через `objects patch`.

## Связанные страницы

[`btc custom-fields get`](./custom-fields-get.md) · [`btc objects patch`](./objects-patch.md) · [`wshcm_patch_custom_field_definitions`](../mcp/wshcm_patch_custom_field_definitions.md) · [Все команды](./)

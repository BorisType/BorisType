# btc custom-fields list

Найти шаблоны и общие определения полей для типа документа.

```text
btc custom-fields list <type> [опции]
```

## Параметры

| Параметр       | Назначение                                          |
| -------------- | --------------------------------------------------- |
| `--json`       | Вывести структурированный результат в stdout.       |
| `--offset <n>` | Пропустить указанное число записей, по умолчанию 0. |
| `--limit <n>`  | От 1 до 100 шаблонов на странице, по умолчанию 50.  |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc custom-fields list request --limit 20 --json
```

Команда возвращает `common` со счётчиками общей области, список `templates` и `total`. Для заявок `request` проверьте `templateType` и `templateSelector`. Обычно они содержат `request_type` и `request_type_id`.

Чтобы прочитать поля конкретной заявки, возьмите ID из её поля-селектора и передайте этот ID с найденным типом шаблона в `custom-fields get`. Пустые шаблоны тоже могут присутствовать в реестре.

## Связанные страницы

[`btc custom-fields get`](./custom-fields-get.md) · [`btc objects get`](./objects-get.md) · [`wshcm_get_custom_field_definitions`](../mcp/wshcm_get_custom_field_definitions.md) · [Все команды](./)

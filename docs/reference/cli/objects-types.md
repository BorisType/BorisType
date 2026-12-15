# btc objects types

Найти точное имя каталога и URL формы для типа документа.

```text
btc objects types [опции]
```

## Параметры

| Параметр               | Назначение                                          |
| ---------------------- | --------------------------------------------------- |
| `--json`               | Вывести структурированный результат в stdout.       |
| `--object-type <name>` | Точное имя типа документа.                          |
| `--offset <count>`     | Пропустить указанное число записей, по умолчанию 0. |
| `--limit <count>`      | Размер страницы от 1 до 250, по умолчанию 100.      |
| `--kind <kind>`        | Ограничить реестр значением `object` или `catalog`. |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc objects types --object-type cost_center --json
btc objects types --kind catalog --offset 0 --limit 20
```

Без фильтров команда читает оба реестра. Для XQuery возьмите `name` у строки `kind: "catalog"`. Чтобы прочитать форму, выберите `formUrl` нужной записи.

В JSON есть `items`, `total`, `offset`, `limit` и `sources`. Если `sources.registeredCatalogs` равен `unavailable`, нода не предоставила список каталогов. Признак `supportsCustomFields` показывает возможность использовать настраиваемые поля. Их фактические определения читайте отдельно.

## Связанные страницы

[`btc objects form`](./objects-form.md) · [`btc xquery`](./xquery.md) · [`btc custom-fields list`](./custom-fields-list.md) · [`wshcm_list_object_types`](../mcp/wshcm_list_object_types.md) · [Все команды](./)

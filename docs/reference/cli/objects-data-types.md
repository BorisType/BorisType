# btc objects data-types

Найти определения дополнительных данных по стороне связи.

```text
btc objects data-types [опции]
```

## Параметры

| Параметр                         | Назначение                                          |
| -------------------------------- | --------------------------------------------------- |
| `--json`                         | Вывести структурированный результат в stdout.       |
| `--object-type <name>`           | Искать тип с любой стороны связи.                   |
| `--offset <count>`               | Пропустить указанное число записей, по умолчанию 0. |
| `--limit <count>`                | Размер страницы от 1 до 250, по умолчанию 100.      |
| `--primary-object-type <name>`   | Фильтр по основной стороне связи.                   |
| `--secondary-object-type <name>` | Фильтр по второй стороне связи.                     |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc objects data-types --object-type collaborator --limit 10 --json
btc objects data-types --primary-object-type collaborator --secondary-object-type subdivision
```

Выборка идёт по `object_data_types`. Фильтры действуют совместно. Если один тип встречается с обеих сторон, строка остаётся одна.

Команда возвращает страницу определений с `id`, `code`, `name`, `primaryObjectType` и `secondaryObjectType`. Для поиска самих записей используйте XQuery по `object_datas` с условием на `object_data_type_id`. Для настроенных полей используйте найденный ID шаблона типа `object_data_type`.

## Связанные страницы

[`btc objects types`](./objects-types.md) · [`btc xquery`](./xquery.md) · [`btc custom-fields get`](./custom-fields-get.md) · [`wshcm_list_object_data_types`](../mcp/wshcm_list_object_data_types.md) · [Все команды](./)

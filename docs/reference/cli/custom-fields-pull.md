# btc custom-fields pull

Создать [декларацию полей и страниц](../../guides/custom-fields-xml.md) в текущем проекте.

```text
btc custom-fields pull <type> [--template-id <id>] [--json]
```

Без `--template-id` выбирается общая область типа, с ним укажите тип владельца шаблона и десятичный ID. Для поиска владельца используйте [`custom-fields list`](./custom-fields-list.md).

```sh
btc custom-fields pull subdivision
btc custom-fields pull request_type --template-id "$request_type_id" --json
```

Команда выводит путь к новому `custom-fields/<тип>/common.xml` или `custom-fields/<владелец>/<ID>.xml`. С `--json` возвращает `file.path`, `file.storage`, `scope` и `revision`. Существующие файлы защищены от перезаписи. Если поля и страницы отсутствуют, создайте файл вручную. Выгрузка проверяет, что весь файл поместится в одну операцию применения.

[Параметры подключения и транспорта](./#connection) · [`btc custom-fields apply`](./custom-fields-apply.md) · [`wshcm_pull_custom_field_definitions`](../mcp/wshcm_pull_custom_field_definitions.md) · [Все команды](./)

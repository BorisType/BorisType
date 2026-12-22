# wshcm_pull_custom_field_definitions

Сохранить поля и страницы одной области как [XML-декларацию проекта](../../guides/custom-fields-xml.md).

```json
{ "scope": { "objectType": "request_type", "templateId": "6405466310999430311" } }
```

Для общих полей передайте только `scope.objectType`, например `subdivision`. Тип владельца и строковый ID для шаблона можно найти через [`wshcm_get_custom_field_definitions`](./wshcm_get_custom_field_definitions.md).

На машине MCP нужен один корень проекта от клиента или `--project-directory` при отсутствии корней. Инструмент создаёт `custom-fields/<тип>/common.xml` или `custom-fields/<владелец>/<ID>.xml` и возвращает `file.path`, `file.storage`, `scope` и `revision`. Существующий файл и каталоги назначения с символическими ссылками отклоняются. Перед поставкой проверьте права доступа и содержимое формул.

[`btc custom-fields pull`](../cli/custom-fields-pull.md) · [`btc custom-fields apply`](../cli/custom-fields-apply.md) · [Все инструменты](./)

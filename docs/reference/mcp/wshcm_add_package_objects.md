# wshcm_add_package_objects

Добавить объекты в существующую схему. Обязательны `schemaId`, `revision` и непустой `objectIds`, до 10 000 ID.

Возьмите `schemaId` и свежую `revision` из [`wshcm_get_package_schema`](./wshcm_get_package_schema.md) в том же экземпляре MCP.

## Пример вызова

```json
{ "schemaId": "example", "revision": "<revision>", "objectIds": ["9007199254740993"], "includeRelatedObjects": true }
```

## Аргументы

| Аргумент                 | Тип           | Назначение                                                                  |
| ------------------------ | ------------- | --------------------------------------------------------------------------- |
| `operationId`            | строка        | UUID операции. Сохраните его до вызова для проверки квитанции.              |
| `schemaId`               | строка, обяз. | Идентификатор именованной схемы с учётом регистра.                          |
| `revision`               | строка, обяз. | Ревизия общего реестра из чтения в этом экземпляре MCP.                     |
| `objectIds`              | массив, обяз. | ID объектов в виде десятичных строк.                                        |
| `includeCategories`      | boolean       | Включить категории. По умолчанию `false`.                                   |
| `includeRelatedObjects`  | boolean       | Добавить связанные объекты по типизированным ссылкам. По умолчанию `false`. |
| `includeFiles`           | boolean       | Включить файлы. По умолчанию `false`.                                       |
| `includeAssessmentItems` | boolean       | Включить вопросы выбранных разделов тестов. По умолчанию `false`.           |

## Результат и ограничения

Настройки включения `includeCategories`, `includeRelatedObjects`, `includeFiles` и `includeAssessmentItems` по умолчанию выключены. Связанные объекты выбирает штатная логика по типизированным ссылкам XMD. Например, шестнадцатеричные ID в `wvars` у веб-шаблонов и текстовый `mode`, указывающий на `web_mode`, могут потребовать явных ID. Проверьте `errors`, результат `operation` и состав через [`wshcm_get_package_schema`](./wshcm_get_package_schema.md). Для следующей правки используйте свежую `revision`.

При потере ответа проверьте [квитанцию по UUID](./wshcm_get_package_operation.md) на том же стенде под тем же пользователем.

## Связанные страницы

[Все инструменты MCP](./) · [Пакеты объектов и ZIP](../mcp-packages.md)

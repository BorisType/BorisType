# wshcm_import_package

Применить просмотренный состав на целевом стенде. Подставьте `inspectionId` из [`wshcm_inspect_package`](./wshcm_inspect_package.md) в том же экземпляре MCP. Этот пример включает определения полей и страниц.

## Пример вызова

```json
{ "inspectionId": "<inspectionId>", "includeCustomTemplates": true, "operationId": "22222222-2222-4222-8222-222222222222" }
```

## Аргументы

| Аргумент                 | Тип           | Назначение                                                        |
| ------------------------ | ------------- | ----------------------------------------------------------------- |
| `operationId`            | строка        | UUID операции. Сохраните его до вызова для проверки квитанции.    |
| `inspectionId`           | строка, обяз. | Идентификатор снимка из проверки ZIP в этом экземпляре MCP.       |
| `packageIds`             | массив        | Идентификаторы вложенных пакетов из предпросмотра.                |
| `objectIds`              | массив        | ID объектов в виде десятичных строк.                              |
| `skipConflictingIds`     | boolean       | Пропустить ID, принадлежащие другому типу. По умолчанию `false`.  |
| `allowVersionMismatch`   | boolean       | Разрешить несовпадение версий HCM. По умолчанию `false`.          |
| `allowReimport`          | boolean       | Разрешить повторный импорт. По умолчанию `false`.                 |
| `includeCustomTemplates` | boolean       | Применить определения полей и страниц. По умолчанию `false`.      |
| `includeAccessRoles`     | boolean       | Применить роли доступа. По умолчанию `false`.                     |
| `includeFiles`           | boolean       | Включить файлы. По умолчанию `false`.                             |
| `includeDeletions`       | boolean       | Выполнить предусмотренные пакетом удаления. По умолчанию `false`. |
| `includeLists`           | boolean       | Импортировать списки. По умолчанию `false`.                       |

## Результат и ограничения

**По умолчанию выбирается весь просмотренный снимок**, независимо от страниц, открытых клиентом. Для подмножества задайте `packageIds` или `objectIds` из этого снимка. Отдельные составляющие требуют явных флагов `includeCustomTemplates`, `includeAccessRoles`, `includeFiles`, `includeDeletions`, `includeLists`. По умолчанию также выключены `skipConflictingIds`, `allowVersionMismatch`, `allowReimport`. Перед применением проверяются целевая среда, целостность архива и конфликты. Поддерживаются типы пакетов `objects`, `courses`, `web`, `custom_file`. Для последнего назначение должно быть внутри `x-local://custom/`.

Ответ — запись операции с `operationId`, `status`, `phase`, `reportIds`, `downloadIds` и `verification`. Значение `completed` с `platform_report_only` подтверждает завершение штатной обработки. Для проверки конкретной записи прочитайте её по ID на целевой стороне, а для шаблона перечитайте определения.

При потере ответа проверьте [квитанцию по UUID](./wshcm_get_package_operation.md) на том же стенде под тем же пользователем.

## Связанные страницы

[Все инструменты MCP](./) · [Пакеты объектов и ZIP](../mcp-packages.md) · [`btc packages import`](../cli/packages-import.md)

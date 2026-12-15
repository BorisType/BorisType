# Пакеты объектов и ZIP

Для разового переноса достаточно трёх вызовов. На исходном стенде [`wshcm_export_package`](./mcp/wshcm_export_package.md) собирает ZIP по ID. На целевом стенде [`wshcm_inspect_package`](./mcp/wshcm_inspect_package.md) показывает состав, а [`wshcm_import_package`](./mcp/wshcm_import_package.md) применяет выбранное. Если набор понадобится снова, создайте именованную схему и редактируйте её состав. Эти операции адресуют схему по `schemaId` и сохраняют текущий выбор в веб-админке.

| Значение                                    | Где действует и для чего нужно                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaId` и `revision`                     | Именованная схема HCM и снимок общего документа схем, прочитанный в данном экземпляре MCP.                                                                    |
| `artifact.artifactId`, `artifact.localPath` | ZIP на машине **процесса MCP**. Handle действует 24 часа, файл сохраняется на диске.                                                                          |
| `file.path`                                 | Абсолютный путь к готовому ZIP для передачи между проектами и стендами.                                                                                       |
| `inspectionId`                              | Проверенный неизменяемый снимок архива для импорта на целевом стенде в этом экземпляре MCP. После перезапуска повторите просмотр.                             |
| `operationId`                               | UUID одной операции. Назначьте его до вызова, если понадобится узнать исход после таймаута. Для следующей операции с побочными эффектами возьмите новый UUID. |

Все ID объектов передавайте положительными десятичными строками. Для UUID допустим любой регистр, в ответе они приводятся к нижнему. У `schemaId` и `packageId` регистр значим. В примерах замените обозначения в угловых скобках значениями из предыдущего ответа.

[Все инструменты MCP](./mcp/) · [Подключение и ошибки](../guides/mcp-server.md)

## wshcm_list_package_schemas

[Найти сохранённую схему пакета](./mcp/wshcm_list_package_schemas.md)

## wshcm_get_package_schema

[Прочитать состав, настройки и ревизию схемы](./mcp/wshcm_get_package_schema.md)

## wshcm_save_package_schema

[Создать схему или изменить настройки](./mcp/wshcm_save_package_schema.md)

## wshcm_add_package_objects

[Добавить объекты в схему](./mcp/wshcm_add_package_objects.md)

## wshcm_remove_package_objects

[Исключить объекты из схемы](./mcp/wshcm_remove_package_objects.md)

## wshcm_delete_package_schema

[Удалить схему с сохранением объектов](./mcp/wshcm_delete_package_schema.md)

## wshcm_export_package

[Собрать ZIP на исходном стенде](./mcp/wshcm_export_package.md)

## wshcm_inspect_package

[Проверить состав и конфликты на целевом стенде](./mcp/wshcm_inspect_package.md)

## wshcm_import_package

[Применить проверенный снимок ZIP](./mcp/wshcm_import_package.md)

## wshcm_get_package_operation

[Проверить квитанцию операции по UUID](./mcp/wshcm_get_package_operation.md)

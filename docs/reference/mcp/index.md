# Инструменты MCP

[Подключите сервер](../../guides/mcp-server.md) и откройте `tools/list` в клиенте. Этот список доступен даже при выключенном HCM. Только в режиме Kestrel в нём есть [девять файловых инструментов](../mcp-files.md), `wshcm_runtime_status`, `wshcm_runtime_diagnostics`, `wshcm_inspect_resource`, `wshcm_page_cache` и `wshcm_document_cache`. Для первого запроса к стенду вызовите [`wshcm_get_system_info`](./wshcm_get_system_info.md) с `{}`.

На странице каждого инструмента приведён объект `arguments` для `tools/call`. В ответе проверьте `isError` и прочитайте `content[0].text`. Обычно это JSON. У записи и удаления файла ответ текстовый. ID документов передавайте десятичными строками.

Заменяйте `<readToken>`, `<revision>` и `<inspectionId>` значениями из предыдущих ответов **того же экземпляра MCP**. После перезапуска сервера заново прочитайте нужный ресурс или проверьте архив. Для каждого нового действия с `operationId` создайте свой UUID и сохраните его до отправки.

В последнем столбце указаны [похожие команды CLI](../cli/). Условия записи различаются. MCP хранит токены чтения, а `btc` поддерживает явную проверку хеша или ревизии через `--if-match`. [Как работает Kestrel в CLI и SDK](../../guides/kestrel.md).

## [Стенд, запросы и выполнение кода](../mcp-execution.md)

| Инструмент                                                    | Задача                                                  | CLI                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| [`wshcm_get_system_info`](./wshcm_get_system_info.md)         | Узнать версии HCM, ОС и СУБД                            | [`btc system info`](../cli/system-info.md)                                |
| [`wshcm_runtime_status`](./wshcm_runtime_status.md)           | Проверить поколение Kestrel без установки               | [`btc transport status`](../cli/transport-status.md)                      |
| [`wshcm_runtime_diagnostics`](./wshcm_runtime_diagnostics.md) | Проверить прогрев, очереди и поколения Kestrel          | [`btc transport diagnostics`](../cli/transport-diagnostics.md)            |
| [`wshcm_xquery`](./wshcm_xquery.md)                           | Получить строки каталога или результат SQL              | [`btc xquery`](../cli/xquery.md)                                          |
| [`wshcm_execute`](./wshcm_execute.md)                         | Выполнить BorisScript и прочитать возвращённое значение | [`btc exec`](../cli/exec.md)                                              |
| [`wshcm_run_agent`](./wshcm_run_agent.md)                     | Запустить существующего серверного агента               | [`btc agents run`](../cli/agents-run.md)                                  |
| [`wshcm_list_logs`](./wshcm_list_logs.md)                     | Найти журналы ноды                                      | [`btc logs list`](../cli/logs-list.md)                                    |
| [`wshcm_read_log`](./wshcm_read_log.md)                       | Прочитать последние строки или продолжить поиск         | [`btc logs tail`](../cli/logs-tail.md), [`search`](../cli/logs-search.md) |
| [`wshcm_inspect_resource`](./wshcm_inspect_resource.md)       | Сравнить ресурс HCM с файлом на ноде                    | [`btc resources inspect`](../cli/resources-inspect.md)                    |
| [`wshcm_page_cache`](./wshcm_page_cache.md)                   | Сверить кеш main и сбросить одну копию на ноде          | [`btc cache page`](../cli/cache-page.md)                                  |
| [`wshcm_document_cache`](./wshcm_document_cache.md)           | Сверить и обновить кеш документа на ноде                | [`btc cache document`](../cli/cache-document.md)                          |

## [Каталоги, формы и документы](../mcp-objects.md)

| Инструмент                                                          | Задача                                                     | CLI                                                                                                  |
| ------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`wshcm_list_object_types`](./wshcm_list_object_types.md)           | Найти тип документа, имя каталога и URL формы              | [`btc objects types`](../cli/objects-types.md)                                                       |
| [`wshcm_list_object_data_types`](./wshcm_list_object_data_types.md) | Найти определения связей между типами                      | [`btc objects data-types`](../cli/objects-data-types.md)                                             |
| [`wshcm_get_form`](./wshcm_get_form.md)                             | Прочитать XMD с раскрытым наследованием                    | [`btc objects form`](../cli/objects-form.md)                                                         |
| [`wshcm_get_object`](./wshcm_get_object.md)                         | Получить XML, ревизию и токен чтения документа             | [`btc objects get`](../cli/objects-get.md)                                                           |
| [`wshcm_pull_object`](./wshcm_pull_object.md)                       | Создать декларацию проекта по ID документа                 | [`btc objects pull`](../cli/objects-pull.md)                                                         |
| [`wshcm_diff_object`](./wshcm_diff_object.md)                       | Сравнить поля с XML или документом на другой ноде          | [`btc objects diff`](../cli/objects-diff.md)                                                         |
| [`wshcm_get_object_references`](./wshcm_get_object_references.md)   | Показать исходящие ссылки документа                        | [`btc objects references`](../cli/objects-references.md)                                             |
| [`wshcm_get_object_usages`](./wshcm_get_object_usages.md)           | Найти поля, ссылающиеся на ID                              | [`btc objects usages`](../cli/objects-usages.md)                                                     |
| [`wshcm_patch_object`](./wshcm_patch_object.md)                     | Изменить выбранные поля по XML                             | [`btc objects patch`](../cli/objects-patch.md)                                                       |
| [`wshcm_copy_object`](./wshcm_copy_object.md)                       | Создать копию документа и получить новый ID                | [`btc objects copy`](../cli/objects-copy.md)                                                         |
| [`wshcm_copy_page_type`](./wshcm_copy_page_type.md)                 | Скопировать тип страницы LPE вместе с элементами шаблонов  | [`btc page-types copy`](../cli/page-types-copy.md)                                                   |
| [`wshcm_get_page_tree`](./wshcm_get_page_tree.md)                   | Показать дерево блоков, настройки и ошибки размещения      | [`btc page-types tree`](../cli/page-types-tree.md)                                                   |
| [`wshcm_edit_page_tree`](./wshcm_edit_page_tree.md)                 | Вставить, переместить, настроить или удалить блок страницы | [`btc page-types edit`](../cli/page-types-edit.md)                                                   |
| [`wshcm_save_object`](./wshcm_save_object.md)                       | Создать документ или заменить его целиком                  | [`btc objects create`](../cli/objects-create.md), [`btc objects replace`](../cli/objects-replace.md) |
| [`wshcm_delete_object`](./wshcm_delete_object.md)                   | Переместить документ в корзину                             | [`btc objects trash`](../cli/objects-trash.md)                                                       |

## [Настраиваемые поля и страницы](../mcp-custom-fields.md)

| Инструмент                                                                          | Задача                                   | CLI                                                                                                              |
| ----------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [`wshcm_get_custom_field_definitions`](./wshcm_get_custom_field_definitions.md)     | Найти шаблоны, прочитать страницы и поля | [`btc custom-fields list`](../cli/custom-fields-list.md), [`btc custom-fields get`](../cli/custom-fields-get.md) |
| [`wshcm_pull_custom_field_definitions`](./wshcm_pull_custom_field_definitions.md)   | Сохранить поля и страницы в XML проекта  | [`btc custom-fields pull`](../cli/custom-fields-pull.md)                                                         |
| [`wshcm_patch_custom_field_definitions`](./wshcm_patch_custom_field_definitions.md) | Изменить определения полей или страниц   | [`btc custom-fields patch`](../cli/custom-fields-patch.md)                                                       |

## [Файлы и каталоги HCM](../mcp-files.md)

| Инструмент                                              | Задача                                      | CLI                                          |
| ------------------------------------------------------- | ------------------------------------------- | -------------------------------------------- |
| [`wshcm_list_directory`](./wshcm_list_directory.md)     | Посмотреть один уровень каталога            | [`btc files list`](../cli/files-list.md)     |
| [`wshcm_search_files`](./wshcm_search_files.md)         | Найти файлы по имени или содержимому        | [`btc files search`](../cli/files-search.md) |
| [`wshcm_get_file_info`](./wshcm_get_file_info.md)       | Проверить размер и время изменения          | [`btc files info`](../cli/files-info.md)     |
| [`wshcm_read_file`](./wshcm_read_file.md)               | Прочитать UTF-8 и получить токен для правки | [`btc files read`](../cli/files-read.md)     |
| [`wshcm_edit_file`](./wshcm_edit_file.md)               | Заменить точные фрагменты текста            | [`btc files edit`](../cli/files-edit.md)     |
| [`wshcm_write_file`](./wshcm_write_file.md)             | Создать или перезаписать текстовый файл     | [`btc files write`](../cli/files-write.md)   |
| [`wshcm_create_directory`](./wshcm_create_directory.md) | Создать каталог вместе с родителями         | [`btc files mkdir`](../cli/files-mkdir.md)   |
| [`wshcm_move_file`](./wshcm_move_file.md)               | Перенести или переименовать файл            | [`btc files move`](../cli/files-move.md)     |
| [`wshcm_delete_file`](./wshcm_delete_file.md)           | Удалить один файл с диска                   | [`btc files delete`](../cli/files-delete.md) |

## [Пакеты объектов и ZIP](../mcp-packages.md)

| Инструмент                                                                  | Задача                                         | CLI                                                  |
| --------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------- |
| [`wshcm_list_package_schemas`](./wshcm_list_package_schemas.md)             | Найти сохранённую схему пакета                 | —                                                    |
| [`wshcm_get_package_schema`](./wshcm_get_package_schema.md)                 | Прочитать состав, настройки и ревизию схемы    | —                                                    |
| [`wshcm_save_package_schema`](./wshcm_save_package_schema.md)               | Создать схему или изменить настройки           | —                                                    |
| [`wshcm_add_package_objects`](./wshcm_add_package_objects.md)               | Добавить объекты в схему                       | —                                                    |
| [`wshcm_remove_package_objects`](./wshcm_remove_package_objects.md)         | Исключить объекты из схемы                     | —                                                    |
| [`wshcm_delete_package_schema`](./wshcm_delete_package_schema.md)           | Удалить схему с сохранением объектов           | —                                                    |
| [`wshcm_export_package`](./wshcm_export_package.md)                         | Собрать ZIP на исходном стенде                 | [`btc packages export`](../cli/packages-export.md)   |
| [`wshcm_check_package_dependencies`](./wshcm_check_package_dependencies.md) | Найти пропущенные зависимости перед экспортом  | [`btc packages check`](../cli/packages-check.md)     |
| [`wshcm_inspect_package`](./wshcm_inspect_package.md)                       | Проверить состав и конфликты на целевом стенде | [`btc packages inspect`](../cli/packages-inspect.md) |
| [`wshcm_import_package`](./wshcm_import_package.md)                         | Применить проверенный снимок ZIP               | [`btc packages import`](../cli/packages-import.md)   |
| [`wshcm_get_package_operation`](./wshcm_get_package_operation.md)           | Проверить квитанцию операции по UUID           | [`btc packages status`](../cli/packages-status.md)   |

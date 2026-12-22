# Команды CLI

`btc` входит в [пакет @boristype/bt-cli](../../guides/getting-started.md). При локальной установке используйте `npx btc`. Для просмотра доступных команд запустите `btc --help`, для параметров конкретной команды — например, `btc objects patch --help`.

[Сценарии работы со стендом](../hcm-cli.md) · [Транспорт Kestrel](../../guides/kestrel.md) · [Инструменты MCP](../mcp/)

## Подключение к HCM {#connection}

Запускайте серверные команды из каталога с [btconfig.properties](../btconfig-properties.md). Параметры команды имеют приоритет над файлом. Адрес и учётную запись `dev` читает только из файла или значений по умолчанию. Команды `transport` всегда управляют Kestrel и принимают параметры подключения и `--json`. Для изменения поколений требуется `--apply`.

| Параметр                                  | Что задаёт                                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `--host <host>`, `--port <port>`          | Хост без схемы и порт. По умолчанию `localhost` и `80`.                                              |
| `--https`                                 | Включить HTTPS. Порт укажите явно. Для HTTPS в `push` флаг обязателен даже при `https=true` в файле. |
| `--username <name>`, `--password <value>` | Учётная запись HCM. Берегите пароль от истории оболочки и логов.                                     |
| `--transport <name>`                      | Только `kestrel`. Для установки недостающего поколения нужен административный SOAP.                  |
| `--transport-install <mode>`              | `auto` разрешает установить недостающее поколение. `manual` оставляет установку отдельной команде.   |

Примеры на страницах рассчитаны на Bash. Подставьте значения своих переменных, например `"$id"` для десятичного ID документа. Для скриптов используйте `--json` там, где параметр указан. Читайте данные из stdout и отдельно проверяйте код выхода и stderr. Предупреждение о рекомендуемом перезапуске приходит в stderr.

## Стенд и транспорт

| Команда                                                   | Действие                                                      | MCP                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`btc system info`](./system-info.md)                     | Получить версии HCM, ОС и базы данных на ответившей ноде      | [`wshcm_get_system_info`](../mcp/wshcm_get_system_info.md)         |
| [`btc transport status`](./transport-status.md)           | Проверить доступность своего поколения Kestrel без установки  | —                                                                  |
| [`btc transport install`](./transport-install.md)         | Установить комплект Kestrel из текущего SDK на выбранную ноду | —                                                                  |
| [`btc transport diagnostics`](./transport-diagnostics.md) | Проверить нагрузку и прогрев BorisScript                      | [`wshcm_runtime_diagnostics`](../mcp/wshcm_runtime_diagnostics.md) |
| [`btc transport generations`](./transport-generations.md) | Показать установленные поколения и время использования        | —                                                                  |
| [`btc transport disable`](./transport-disable.md)         | Отключить поколение при следующем запуске                     | —                                                                  |
| [`btc transport enable`](./transport-enable.md)           | Снять отметку отключения                                      | —                                                                  |
| [`btc transport prune`](./transport-prune.md)             | Удалить одно отключённое поколение                            | —                                                                  |

## Запросы и выполнение кода

| Команда                                           | Действие                                              | MCP                                                          |
| ------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [`btc xquery`](./xquery.md)                       | Выполнить XQuery или SQL и получить строки результата | [`wshcm_xquery`](../mcp/wshcm_xquery.md)                     |
| [`btc exec`](./exec.md)                           | Выполнить локальный файл BorisScript на сервере HCM   | [`wshcm_execute`](../mcp/wshcm_execute.md)                   |
| [`btc agents run`](./agents-run.md)               | Запустить существующего серверного агента по ID       | [`wshcm_run_agent`](../mcp/wshcm_run_agent.md)               |
| [`btc logs list`](./logs-list.md)                 | Найти журналы ноды                                    | [`wshcm_list_logs`](../mcp/wshcm_list_logs.md)               |
| [`btc logs tail`](./logs-tail.md)                 | Показать последние строки и следить за записью        | [`wshcm_read_log`](../mcp/wshcm_read_log.md)                 |
| [`btc logs search`](./logs-search.md)             | Найти строки по фрагменту текста                      | [`wshcm_read_log`](../mcp/wshcm_read_log.md)                 |
| [`btc resources inspect`](./resources-inspect.md) | Сравнить ресурс HCM с файлом на ноде                  | [`wshcm_inspect_resource`](../mcp/wshcm_inspect_resource.md) |
| [`btc cache page`](./cache-page.md)               | Сверить кеш main и сбросить одну копию на ноде        | [`wshcm_page_cache`](../mcp/wshcm_page_cache.md)             |
| [`btc cache document`](./cache-document.md)       | Сверить и обновить кеш документа на ноде              | [`wshcm_document_cache`](../mcp/wshcm_document_cache.md)     |

## Документы и типы страниц

| Команда                                             | Действие                                                             | MCP                                                                      |
| --------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`btc objects types`](./objects-types.md)           | Найти точное имя каталога и URL формы для типа документа             | [`wshcm_list_object_types`](../mcp/wshcm_list_object_types.md)           |
| [`btc objects data-types`](./objects-data-types.md) | Найти определения дополнительных данных по стороне связи             | [`wshcm_list_object_data_types`](../mcp/wshcm_list_object_data_types.md) |
| [`btc objects form`](./objects-form.md)             | Прочитать раскрытую XMD-форму документа                              | [`wshcm_get_form`](../mcp/wshcm_get_form.md)                             |
| [`btc objects get`](./objects-get.md)               | Прочитать XML документа и получить ревизию для условной записи       | [`wshcm_get_object`](../mcp/wshcm_get_object.md)                         |
| [`btc objects pull`](./objects-pull.md)             | Создать декларацию проекта по ID документа                           | [`wshcm_pull_object`](../mcp/wshcm_pull_object.md)                       |
| [`btc objects diff`](./objects-diff.md)             | Сравнить поля с XML или документом на другой ноде                    | [`wshcm_diff_object`](../mcp/wshcm_diff_object.md)                       |
| [`btc objects references`](./objects-references.md) | Показать исходящие ссылки документа                                  | [`wshcm_get_object_references`](../mcp/wshcm_get_object_references.md)   |
| [`btc objects usages`](./objects-usages.md)         | Найти поля, ссылающиеся на ID                                        | [`wshcm_get_object_usages`](../mcp/wshcm_get_object_usages.md)           |
| [`btc objects patch`](./objects-patch.md)           | Обновить часть документа по XML с сохранением соседних полей         | [`wshcm_patch_object`](../mcp/wshcm_patch_object.md)                     |
| [`btc objects create`](./objects-create.md)         | Создать документ по форме с ID, который назначит платформа           | [`wshcm_save_object`](../mcp/wshcm_save_object.md)                       |
| [`btc objects replace`](./objects-replace.md)       | Полностью заменить XML существующего документа                       | [`wshcm_save_object`](../mcp/wshcm_save_object.md)                       |
| [`btc objects apply`](./objects-apply.md)           | Создать или обновить объект с фиксированным ID из декларации проекта | —                                                                        |
| [`btc objects copy`](./objects-copy.md)             | Скопировать документ по правилам главного окна администратора HCM    | [`wshcm_copy_object`](../mcp/wshcm_copy_object.md)                       |
| [`btc objects trash`](./objects-trash.md)           | Переместить документ в корзину HCM                                   | [`wshcm_delete_object`](../mcp/wshcm_delete_object.md)                   |
| [`btc page-types copy`](./page-types-copy.md)       | Скопировать тип страницы LPE вместе с элементами шаблонов            | [`wshcm_copy_page_type`](../mcp/wshcm_copy_page_type.md)                 |
| [`btc page-types tree`](./page-types-tree.md)       | Показать дерево блоков, настройки и ошибки размещения                | [`wshcm_get_page_tree`](../mcp/wshcm_get_page_tree.md)                   |
| [`btc page-types edit`](./page-types-edit.md)       | Вставить, переместить, настроить или удалить блок страницы           | [`wshcm_edit_page_tree`](../mcp/wshcm_edit_page_tree.md)                 |

## Поля и страницы

| Команда                                               | Действие                                                   | MCP                                                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [`btc custom-fields list`](./custom-fields-list.md)   | Найти шаблоны и общие определения полей для типа документа | [`wshcm_get_custom_field_definitions`](../mcp/wshcm_get_custom_field_definitions.md)     |
| [`btc custom-fields get`](./custom-fields-get.md)     | Прочитать упорядоченные поля и страницы одной области      | [`wshcm_get_custom_field_definitions`](../mcp/wshcm_get_custom_field_definitions.md)     |
| [`btc custom-fields pull`](./custom-fields-pull.md)   | Создать XML-декларацию полей и страниц проекта             | [`wshcm_pull_custom_field_definitions`](../mcp/wshcm_pull_custom_field_definitions.md)   |
| [`btc custom-fields apply`](./custom-fields-apply.md) | Проверить или применить XML-декларацию одной области       | —                                                                                        |
| [`btc custom-fields patch`](./custom-fields-patch.md) | Изменить определения полей и страниц одной области         | [`wshcm_patch_custom_field_definitions`](../mcp/wshcm_patch_custom_field_definitions.md) |

## Файлы на сервере

`btc files`, `btc upload` и `btc download` используют файловый маршрут Kestrel. Для проверки без установки используйте `btc transport status --json`.

| Команда                                 | Действие                                                     | MCP                                                          |
| --------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| [`btc files list`](./files-list.md)     | Посмотреть непосредственное содержимое каталога HCM          | [`wshcm_list_directory`](../mcp/wshcm_list_directory.md)     |
| [`btc files search`](./files-search.md) | Найти файлы по шаблону пути или строке в содержимом          | [`wshcm_search_files`](../mcp/wshcm_search_files.md)         |
| [`btc files info`](./files-info.md)     | Узнать размер и время изменения файла или каталога           | [`wshcm_get_file_info`](../mcp/wshcm_get_file_info.md)       |
| [`btc files read`](./files-read.md)     | Прочитать текст файла или включительный диапазон строк       | [`wshcm_read_file`](../mcp/wshcm_read_file.md)               |
| [`btc files edit`](./files-edit.md)     | Последовательно заменить уникальные фрагменты текста         | [`wshcm_edit_file`](../mcp/wshcm_edit_file.md)               |
| [`btc files write`](./files-write.md)   | Создать текстовый файл или целиком перезаписать существующий | [`wshcm_write_file`](../mcp/wshcm_write_file.md)             |
| [`btc files mkdir`](./files-mkdir.md)   | Создать каталог HCM и недостающие родительские каталоги      | [`wshcm_create_directory`](../mcp/wshcm_create_directory.md) |
| [`btc files move`](./files-move.md)     | Переместить или переименовать один физический файл           | [`wshcm_move_file`](../mcp/wshcm_move_file.md)               |
| [`btc files delete`](./files-delete.md) | Удалить один физический файл на ноде HCM                     | [`wshcm_delete_file`](../mcp/wshcm_delete_file.md)           |
| [`btc upload`](./upload.md)             | Передать локальный файл или дерево файлов на HCM по частям   | —                                                            |
| [`btc download`](./download.md)         | Скачать физический файл или дерево в новый локальный путь    | —                                                            |

## Перенос пакетов

| Команда                                         | Действие                                                             | MCP                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [`btc packages export`](./packages-export.md)   | Собрать ZIP из выбранных объектов, определений или сохранённой схемы | [`wshcm_export_package`](../mcp/wshcm_export_package.md)                         |
| [`btc packages check`](./packages-check.md)     | Найти пропущенные зависимости перед экспортом                        | [`wshcm_check_package_dependencies`](../mcp/wshcm_check_package_dependencies.md) |
| [`btc packages inspect`](./packages-inspect.md) | Проверить ZIP и увидеть конфликты на целевом стенде                  | [`wshcm_inspect_package`](../mcp/wshcm_inspect_package.md)                       |
| [`btc packages import`](./packages-import.md)   | Импортировать в HCM локальный ZIP или выбранную часть его состава    | [`wshcm_import_package`](../mcp/wshcm_import_package.md)                         |
| [`btc packages status`](./packages-status.md)   | Проверить квитанцию операции над пакетом по UUID                     | [`wshcm_get_package_operation`](../mcp/wshcm_get_package_operation.md)           |

## Проект и поставка кода

| Команда                         | Действие                                                          | MCP |
| ------------------------------- | ----------------------------------------------------------------- | --- |
| [`btc init`](./init.md)         | Создать начальный tsconfig.json в текущем каталоге                | —   |
| [`btc build`](./build.md)       | Скомпилировать TypeScript в BorisScript                           | —   |
| [`btc link`](./link.md)         | Собрать дерево поставки dist из проекта и зависимостей            | —   |
| [`btc artifact`](./artifact.md) | Упаковать готовое дерево dist в artifact/main.zip                 | —   |
| [`btc dev`](./dev.md)           | Следить за исходниками и пересобирать проект при изменениях       | —   |
| [`btc push`](./push.md)         | Опубликовать готовое дерево dist и запустить инициализацию на HCM | —   |

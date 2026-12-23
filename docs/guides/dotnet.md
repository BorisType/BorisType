# .NET на сервере HCM

CLI, MCP и SDK выполняют операции на стенде через [Kestrel](./kestrel.md) в процессе HCM с .NET 9. Компонент загружает обработчики из `BorisType.CliTransport.<transportId>.dll`. У каждой версии серверного комплекта свой префикс маршрутов `/api/boristype/builds/<transportId>/`.

[Девять файловых инструментов MCP](../reference/mcp-files.md), [`btc files`](../reference/cli/files-read.md) и `WshcmApi.files` используют маршрут `files` этого же комплекта. Отдельная установка `BorisType.FileSystem.dll` больше не требуется.

## Переход с SOAP

1. Выберите `transport=kestrel` в `btconfig.properties`, `WSHCM_TRANSPORT=kestrel` в MCP или `transport: "kestrel"` в SDK. Для общей ноды настройте [ручную установку](./kestrel.md#manual).
2. Проверьте [`btc transport status --json`](../reference/cli/transport-status.md) или [`wshcm_runtime_status`](../reference/mcp/wshcm_runtime_status.md). Проверка не устанавливает комплект. При `active` проверьте `runtime.restart`.
3. При `missing` проверьте, ожидается ли перезапуск. Для установки недостающего поколения используйте [`btc transport install`](../reference/cli/transport-install.md). При `auto` установить его может и первый запрос на чтение. Установщик использует административный SOAP и вспомогательную сборку `BorisType.RuntimeBootstrap`.

При [переходе с загрузчика v1–v3 на v4](./upgrading.md) обновите клиенты и перезапустите ноду. Старые поколения на диске могут сохраниться. Их маршруты после перезапуска вернут HTTP 409.

## Использование через MCP

| Tool                     | Назначение                                         |
| ------------------------ | -------------------------------------------------- |
| `wshcm_read_file`        | UTF-8 текст или диапазон строк, hash и readToken   |
| `wshcm_write_file`       | Создание файла либо overwrite после полного чтения |
| `wshcm_edit_file`        | Точные замены в прочитанном тексте                 |
| `wshcm_list_directory`   | Непосредственные элементы каталога                 |
| `wshcm_search_files`     | Поиск имён и UTF-8 содержимого                     |
| `wshcm_delete_file`      | Удаление отдельного файла                          |
| `wshcm_create_directory` | Создание каталога и отсутствующих родителей        |
| `wshcm_move_file`        | Rename без overwrite и copy/delete fallback        |
| `wshcm_get_file_info`    | Metadata без чтения содержимого                    |

Kestrel разрешает `x-local://` относительно корня установки HCM на ответившей ноде.

Text IO использует strict UTF-8 и ограничение файла 1 MiB; write добавляет BOM,
edit сохраняет исходный BOM. MCP требует `readToken` и прочитанное покрытие
перед edit или overwrite. Поиск и metadata не заменяют чтение.
[Учёт чтений, token и ошибки](./mcp-server#чтение-перед-изменением) описаны
в руководстве MCP.

## Ограничения

Физический путь и логический URL могут обозначать разные данные. Например,
`LoadUrlData` с SQL storage hook может читать blob из `spxml_blobs`, а Kestrel —
другие байты на диске. Изменение или удаление дисковой копии не обновляет blob.
ReadToken и hash относятся к физическому файлу.

Links/junctions и их ancestors отвергаются; special files и VFS не аттестованы.
Write/edit используют временный файл рядом с target и rename, но финальная
проверка bytes и rename не образуют атомарный cross-process CAS. Сохранение
owner/ACL/inode/hardlinks не гарантируется. Move не заменяет существующий
путь и не копирует данные между файловыми системами.

Полный string ABI, параметры и лимиты доступны в
[README библиотеки](https://github.com/BorisType/BorisType/blob/main/packages/dotnet/README.md).

## Границы проверок

Старые отчёты об отдельной DLL относятся к прежнему пути через SOAP.
На [Linux HCM 2025.2.1333](https://github.com/BorisType/BorisType/blob/main/refs/dotnet/managed-runtime.md) файловые проверки прошли через Kestrel сразу после установки и после перезапуска ноды. Для Windows HCM и других версий нужна отдельная проверка.

[Основания и результаты](https://github.com/BorisType/BorisType/blob/main/refs/dotnet/README.md)
собраны во внутренней базе. Подготовка SDK, сборка, упаковка, vendor references
и native probes относятся к [разработке инструментария](https://github.com/BorisType/BorisType/blob/main/refs/development.md).

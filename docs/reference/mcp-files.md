# Файлы и каталоги HCM

Девять файловых инструментов работают с физическими файлами **на сервере HCM**. Передавайте полный URL `x-local://`. Если приложение читает тот же URL через `LoadUrlData`, источником может быть SQL-хранилище `spxml_blobs`. Хеш, поиск и правка относятся к дисковой копии. Для этих инструментов нужен [Kestrel](../guides/kestrel.md). При `auto` первое обращение может установить серверный комплект. [Проверка без установки](./mcp/wshcm_runtime_status.md)

[Все инструменты MCP](./mcp/) · [Подключение и ошибки](../guides/mcp-server.md)

## Как изменить одну строку

1. Найдите файл через [`wshcm_search_files`](./mcp/wshcm_search_files.md). Прочитайте нужные строки через [`wshcm_read_file`](./mcp/wshcm_read_file.md) и проверьте их содержимое. Поиск сам по себе не выдаёт `readToken`.
2. Передайте в [`wshcm_edit_file`](./mcp/wshcm_edit_file.md) путь, токен, массив `edits` с парой `oldText` и `newText` и флаг `dryRun: true`. Сравните предложенный текст с исходным.
3. Чтобы применить изменения, повторите вызов с тем же токеном и `dryRun: false`. При конфликте заново прочитайте файл и проверьте правку.

Для [правки XML документа](./mcp/wshcm_patch_object.md) действуют другие правила. Там даже предпросмотр расходует токен.

## wshcm_list_directory

[Посмотреть один уровень каталога](./mcp/wshcm_list_directory.md)

## wshcm_search_files

[Найти файлы по имени или содержимому](./mcp/wshcm_search_files.md)

## wshcm_get_file_info

[Проверить размер и время изменения](./mcp/wshcm_get_file_info.md)

## wshcm_read_file

[Прочитать UTF-8 и получить токен для правки](./mcp/wshcm_read_file.md)

## wshcm_edit_file

[Заменить точные фрагменты текста](./mcp/wshcm_edit_file.md)

## wshcm_write_file

[Создать или перезаписать текстовый файл](./mcp/wshcm_write_file.md)

## wshcm_create_directory

[Создать каталог вместе с родителями](./mcp/wshcm_create_directory.md)

## wshcm_move_file

[Перенести или переименовать файл](./mcp/wshcm_move_file.md)

## wshcm_delete_file

[Удалить один файл с диска](./mcp/wshcm_delete_file.md)

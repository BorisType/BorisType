# btc files write

Создать текстовый файл или целиком перезаписать существующий.

```text
btc files write <url> --from <file> [опции]
```

## Параметры

| Параметр                | Назначение                                              |
| ----------------------- | ------------------------------------------------------- |
| `--json`                | Вывести структурированный результат в stdout.           |
| `--if-match <sha256>`   | Сверить SHA-256 исходного файла. Требует `--overwrite`. |
| `--from <file>` (обяз.) | Локальный файл UTF-8 или `-` для чтения из stdin.       |
| `--overwrite`           | Заменить существующий файл целиком.                     |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc files write x-local://custom/example/message.txt --from ./message.txt --json
btc files write x-local://custom/example/message.txt --from ./updated.txt --overwrite --if-match "$sha256" --json
```

Выберите вариант для создания или перезаписи. Родительский каталог должен существовать. По умолчанию занятое имя вызывает ошибку. Чтобы защитить существующий файл от потери изменений, возьмите хеш из `files read --json`.

Результат сохраняется в UTF-8 с BOM, до 1 МиБ вместе с BOM. Команда сообщает `bytesWritten` и `sha256`. Для передачи исходных байтов без перекодирования используйте `upload`.

## Связанные страницы

[`btc files mkdir`](./files-mkdir.md) · [`btc files read`](./files-read.md) · [`btc upload`](./upload.md) · [`wshcm_write_file`](../mcp/wshcm_write_file.md) · [Все команды](./)

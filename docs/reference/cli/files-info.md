# btc files info

Узнать размер и время изменения файла или каталога.

```text
btc files info <url> [опции]
```

## Параметры

| Параметр | Назначение                                    |
| -------- | --------------------------------------------- |
| `--json` | Вывести структурированный результат в stdout. |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc files info x-local://wt/web/app.bs --json
```

Можно запросить сведения о бинарном или крупном файле. Результат содержит `name`, `isDirectory`, `modifiedUtc`, а для обычного файла — размер `sizeBytes`. Для ссылок и junction запрос отклоняется.

Для получения SHA-256 текста используйте `files read --json`. Если нужен сам бинарный файл, скачайте его командой `download`.

## Связанные страницы

[`btc files read`](./files-read.md) · [`btc download`](./download.md) · [`wshcm_get_file_info`](../mcp/wshcm_get_file_info.md) · [Все команды](./)

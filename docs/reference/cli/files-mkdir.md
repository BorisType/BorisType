# btc files mkdir

Создать каталог HCM и недостающие родительские каталоги.

```text
btc files mkdir <url> [опции]
```

## Параметры

| Параметр | Назначение                                    |
| -------- | --------------------------------------------- |
| `--json` | Вывести структурированный результат в stdout. |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc files mkdir x-local://custom/example/ --json
```

Передайте полный URL каталога. `created: true` означает, что каталог создан, `false` — что он уже существовал. Если часть пути занята обычным файлом, операция завершается ошибкой. Проверьте результат через `files list`.

## Связанные страницы

[`btc files list`](./files-list.md) · [`btc files write`](./files-write.md) · [`wshcm_create_directory`](../mcp/wshcm_create_directory.md) · [Все команды](./)

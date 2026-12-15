# btc files list

Посмотреть непосредственное содержимое каталога HCM.

```text
btc files list <url> [опции]
```

## Параметры

| Параметр | Назначение                                    |
| -------- | --------------------------------------------- |
| `--json` | Вывести структурированный результат в stdout. |

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
btc files list x-local://wt/web/ --json
```

Укажите полный URL физического каталога. В обычном выводе имена папок заканчиваются на `/`, ссылки отмечены `@`. В JSON смотрите `entries` и признаки `isDirectory` и `isSymbolicLink`.

Список ограничен 10 000 записями. Для поиска во вложенных каталогах используйте `files search`.

## Связанные страницы

[`btc files search`](./files-search.md) · [`btc files info`](./files-info.md) · [`wshcm_list_directory`](../mcp/wshcm_list_directory.md) · [Все команды](./)

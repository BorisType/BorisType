# btc objects pull

Запустите из корня проекта, в который нужно добавить [декларацию](../../guides/startup-objects.md).

```sh
btc objects pull 7349586349801536169 --json
btc objects apply objects/cost_center/7349586349801536169.xml --dry-run
```

Команда берёт тип из документа HCM и создаёт `objects/<тип>/<десятичный ID>.xml`. При необходимости создаёт каталоги. Существующий файл сохраняется, команда завершается с ошибкой. Для повторного чтения без добавления в проект используйте [objects get](./objects-get.md).

Без `--json` выводится путь. В JSON есть `file.path`, `root`, `id`, `formUrl` и ревизия исходного документа `revision`. Служебный раздел `doc_info` верхнего уровня исключается. Остальные данные, в том числе вложенные ID, текст скриптов и потенциальные секреты, остаются. Проверьте файл перед добавлением в Git.

[objects apply](./objects-apply.md) · [Подключение](./#connection) · [wshcm_pull_object](../mcp/wshcm_pull_object.md)

# btc exec

Выполнить локальный файл BorisScript на сервере HCM.

```text
btc exec <file> [опции]
```

[Параметры подключения и транспорта](./#connection)

## Пример

```sh
printf '%s\n' 'return "ready";' > answer.bs
btc exec answer.bs
```

Передайте путь к локальному файлу UTF-8 до 64 КиБ. Код выполняется с правами подключённой учётной записи. Через Kestrel он попадает в штатный диспетчер WebSoft через JSON RPC. Для диагностики используйте возвращаемое значение.

Приведённый скрипт печатает в stdout один объект JSON.

```json
{ "ok": true, "value": "ready" }
```

Значения HCM типа `integer` CLI выводит десятичными строками. При `return doc;` в `value` попадёт [проекция XML](../ws-client-values.md). Для исходного текста верните `doc.TopElem.GetXml()`. При ошибке скрипта CLI возвращает `ok: false`, `error.phase`, `error.message` и код выхода 1. При потере ответа или ошибке подготовки результата проверьте последствия до повтора.

## Связанные страницы

[`btc xquery`](./xquery.md) · [`btc agents run`](./agents-run.md) · [`wshcm_execute`](../mcp/wshcm_execute.md) · [Все команды](./)

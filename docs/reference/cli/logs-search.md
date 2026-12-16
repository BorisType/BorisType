# btc logs search

Ищет буквальную подстроку с учётом регистра. Подставьте имя из [списка журналов](./logs-list.md) и метку, которую записывает ваш агент.

```sh
btc logs search agent_2026-12-16.log "run=demo-42" --limit 5 --json
btc logs search agent_2026-12-16.log "run=demo-42" --follow
```

По умолчанию поиск охватывает последние 64 КиБ. `--limit` применяется к совпадениям. Для последовательного поиска по всему журналу начните с `--cursor 0` и передавайте `next` до `more: false`, даже если `lines` пуст. Остальные параметры совпадают с [`btc logs tail`](./logs-tail.md).

[Подключение](./#connection) · [MCP](../mcp/wshcm_read_log.md)

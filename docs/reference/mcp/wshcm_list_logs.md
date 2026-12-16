# wshcm_list_logs

Найти имена журналов в `x-local://Logs/` на ответившей ноде HCM.

```json
{ "prefix": "agent_" }
```

Аргумент `prefix` необязателен. Ответ содержит `names` с именами `.log` и `truncated`. При превышении 500 имён уточните префикс. Содержимое файлов не читается.

[Читать журнал](./wshcm_read_log.md) · [`btc logs list`](../cli/logs-list.md) · [Все инструменты](./)

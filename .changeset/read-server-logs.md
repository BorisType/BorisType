---
"@boristype/ws-client": patch
"@boristype/bt-cli": patch
"@boristype/mcp-server": patch
---

Добавлены чтение и поиск по журналам HCM через `api.logs`, `btc logs list|tail|search`, `wshcm_list_logs` и `wshcm_read_log`. CLI поддерживает `--follow`, MCP может продолжить чтение с указанной позиции.

---
"@boristype/ws-client": patch
"@boristype/bt-cli": patch
"@boristype/mcp-server": patch
---

`btc logs tail --follow` следит за сменой файла и даты. Чтение журналов пропускает слишком длинные записи с явным признаком `omitted` и скрывает строки с типичными полями секретов до фильтрации.

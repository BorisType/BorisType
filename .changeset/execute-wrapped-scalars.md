---
"@boristype/ws-client": patch
"@boristype/bt-cli": patch
"@boristype/mcp-server": patch
---

`btc exec` и `wshcm_execute` возвращают строки и даты из `String()` и `Date()`, включая вложенные значения. В Kestrel обновлена общая проекция XQuery в поколении v2 с прежним загрузчиком. Для миграции с компонента без загрузчика сначала установите v1.

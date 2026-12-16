---
"@boristype/ws-client": patch
"@boristype/bt-cli": patch
"@boristype/mcp-server": patch
---

SDK, CLI и MCP выбирают комплект Kestrel по автоматически рассчитанному SHA-256. В статусе `transportId` заменяет `version`, в квитанции установки `installedTransportId` заменяет `installedVersion`. Для перехода с загрузчика ревизии 1 перезапустите ноду после установки. Маршруты v1–v11 сохраняются. Для компонента без загрузчика сначала установите v1.

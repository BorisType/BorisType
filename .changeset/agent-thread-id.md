---
"@boristype/ws-client": patch
"@boristype/bt-cli": patch
"@boristype/mcp-server": patch
---

Если HCM сообщает идентификатор потока, `btc agents run` и `wshcm_run_agent` возвращают `threadId` десятичной строкой. По нему можно найти запись конкретного запуска в журнале агента. Для Kestrel используется поколение v3.

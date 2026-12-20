---
name: boristype-mcp
description: Use for WebSoft HCM operations through BorisType MCP (wshcm_*), including transport diagnostics, readToken conflicts, server queries, files, XML documents, object packages, page trees and agent runs.
---

# BorisType MCP

Проверь `tools/list`, описания и схемы подключённого MCP. Клиент может
добавлять префикс к именам `wshcm_*`. Перечень инструментов доступен даже
при выключенном HCM. Уточни, какая нода отвечает и каким транспортом
пользуется сервер. Скилл сам не устанавливает MCP или компоненты HCM.

- Проверка без установки, Kestrel, установка через SOAP, ошибка после пересоздания HCM —
  [подключение и восстановление](references/connection.md).
- Поиск, сравнение ресурса с диском, накопление диапазонов и правка
  по `readToken` — [файлы](references/files.md).
- XQuery, `sql:`, потери значений и усечение — [запросы](references/queries.md).
- Правка XML, запуск агента и поиск результата по `threadId` —
  [документы и выполнение](references/objects-and-execution.md).
- Перенос объектов и диагностика `InvalidScope` после импорта шаблонов
  настраиваемых полей — [пакеты ZIP](references/object-packages.md).
- Копирование страницы LPE, изменение блоков и сверка кеша WTLP —
  [дерево страницы](references/pages.md).

Передавай ID точными десятичными строками. Проверяй `isError`, полноту
ответа и фактический результат. Токены привязаны к экземпляру MCP и имеют
разные правила для файлов, документов и деревьев. После потери ответа установи
состояние операции на HCM до повтора. Таймаут клиента не прерывает серверный код.

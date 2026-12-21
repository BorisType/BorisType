---
name: websoft-hcm
description: Use to troubleshoot WebSoft HCM platform behavior involving XMD documents, catalogs, XQuery and SQL-to-XML conversion, URL storage and blobs, OpenCodeLib or server agent logs.
---

# Платформа WebSoft HCM

Сначала определи, откуда приложение берёт данные и что именно видит пользователь.

- Поле есть в карточке, но отсутствует в строке каталога, или после сохранения
  исчезли данные — [документ, XMD и каталог](references/documents.md).
- Запрос теряет знак числа, точность ID, `NULL` или пробелы —
  [преобразование SQL в XML](references/sql-to-xml.md).
- Для `x-local`, `x-app`, `file`, ошибок `Url host is not allowed` и настроек
  `.ini` проверь [разрешение пути](references/paths-and-configuration.md).
- Файл на диске отличается от результата `LoadUrlData` —
  [хранилища URL, DB-STORE-HOOK и spxml_blobs](references/url-storage-and-blobs.md).
  При SQL hook даже чтение может импортировать файл в БД. Проверяй результат
  через тот же интерфейс, которым пользуется целевой код.
- Исполняется старая версия библиотеки — [кеш OpenCodeLib](references/code-libraries.md).
- Для отметок завершения агента, `EnableLog`, `LogEvent` и `auth-events`
  используй [журналы](references/agents-and-logs.md).

## Как проверить наблюдение

Уточни версию HCM, ОС, runtime и место выполнения. Отделяй результаты серверного
C-runtime от WebTutorAdmin, JS и локальных тестов. Если среда неизвестна,
укажи границы вывода. В документации Datex встречаются пропуски аргументов.
При наличии доступа сопоставь статью из `wshcm-docs` с
[декларациями](https://github.com/wshcmx/types) на конкретной ревизии,
кодом поставки и наблюдаемым результатом.

Пробы в справочниках рассчитаны на тестовую среду. Учитывай возможную запись
при чтении, ограничивай объём проверки и сверяй очистку. После таймаута
выясни, продолжает ли выполняться предыдущий вызов.

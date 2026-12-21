---
name: websoft-hcm-dotnet
description: Use for WebSoft HCM integrations with .NET, calling managed assemblies from BorisScript, reading or editing XLSX, and diagnosing XHTTP authentication, Kestrel routes and DLL loading.
---

# WebSoft HCM и .NET

Определи версию HCM и .NET, ОС и процесс, в котором возникает проблема.
При работе с кластером сопоставляй запросы и журналы одной ноды.

- Ошибка выбора перегрузки, преобразования аргумента или получения объекта
  из DLL — [вызовы .NET из BorisScript](references/managed-calls.md).
- Импорт теряет строки, нужен отчёт или правка книги с формулами —
  [Excel и Aspose.Cells](references/excel.md).
- HTTP 401 после входа по SOAP, пропал `auth_provider=local`, изменились
  исключения XHTTP или по маршруту отвечает старая DLL —
  [аутентификация и загрузка обработчика](references/kestrel.md).

Сравнивай фактически загруженную сборку с ожидаемой. Для HTTP учитывай путь,
способ входа и пользователя конкретного запроса. Не публикуй значения cookie.

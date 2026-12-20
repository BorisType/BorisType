---
name: websoft-hcm
description: Use when developing or troubleshooting WebSoft HCM and BorisScript integrations involving x-local/x-app/file URLs, filesystem paths, SQL blobs, LoadUrlData, storage hooks, numeric formatting, StrSignedInt, large IDs, XQuery SQL-to-XML conversion, BorisScript string comparison, for-in loops and repeated var declarations, WTLP page and main zone caching, OpenCodeLib caching, server logs and auth-events, .NET calls, XHTTP authentication exclusions, anonymous site modes, Kestrel authentication or stale mapping assemblies, or XLSX import and editing.
---

# WebSoft HCM

Применяй сведения о платформе с учётом версии, ОС и места выполнения.

## Выбор сведений

Для `x-local`, `x-app`, `file`, `UrlToFilePath`, ошибок `Url host is not allowed`
и настроек `.ini` прочитай [пути и конфигурацию](references/paths-and-configuration.md).
Там же доступны ограниченные probes и условия их выполнения.
Для операций с файлами, `LoadUrlData`, `PutUrlData`, `DeleteUrl`, `DB-STORE-HOOK`
и `spxml_blobs` прочитай [URL storage и blobs](references/url-storage-and-blobs.md).

Для отрицательных чисел, `StrInt`/`StrSignedInt`/`StrReal`, точных больших ID
и потерь SQL→XML прочитай [числа и SQL mapping](references/numbers-and-sql.md).
Там различаются формат вывода, арифметика, JSON и значение XML-поля до SOAP;
есть проверенные результаты и самостоятельные ограниченные probes.

- Если `for…in` даёт синтаксическую ошибку или на втором проходе переменная уже объявлена,
  проверь [циклы и повторное var в серверном BorisScript](references/borisscript-loops.md).
- Для префиксов, регистра и неразрывных пробелов прочитай
  [строки BorisScript](references/strings.md).
- Если дочернего OWT нет на странице WTLP или предпросмотр отличается от портала, проверь [дерево блоков и кеш main](references/wtlp-main.md).
- Для JS-библиотек и устаревшего кода по прежнему URL прочитай
  [OpenCodeLib](references/code-libraries.md).
- Для `EnableLog`, `LogEvent`, `FileStream` и `auth-events` прочитай
  [журналы агентов](references/agents-and-logs.md).
- Для загрузки доступной DLL и выбора типов аргументов прочитай
  [вызовы .NET](references/managed-calls.md). Для XLSX прочитай
  [импорт, отчёты и правку книги](references/excel.md).

Если в запросе с cookie нет `auth_provider=local`, сопоставь [исключения XHTTP, правила URL и анонимные режимы сайта](references/kestrel.md).
Там же описаны 401 в Kestrel после SOAP-входа и загрузка старой DLL после обновления.

## Операции с файлами

Перед чтением, поиском или редактированием различай физический файл и логический
ресурс URL. `UrlToFilePath` возвращает путь, но не устанавливает хранилище URL API.
На проверенном Linux C-runtime HCM 2025.2.1333 для `x-local://wt_data/` с SQL hook:

- `LoadUrlData` читал blob, даже когда на диске лежало другое содержимое.
- При отсутствии blob URL-чтение импортировало дисковый файл в БД.
- `DeleteUrl` удалял blob, оставляя файл; последующее чтение снова создавало blob.

Выбирай чтение и запись для нужного хранилища, а результат правки проверяй тем
способом, которым ресурс читает целевой код. Поиск по диску не покрывает SQL blobs.
Совпадение физических путей не обосновывает замену `x-local` на `x-app` или `file`.
Для другой конфигурации эти наблюдения требуют проверки; само наличие `DATA-DB`
не доказывает SQL routing. Источники, конфигурация и пробы — в справочнике выше.

## Проверка применимости

Установи версию HCM, ОС, реализацию runtime и место исполнения: сервер,
WebTutorAdmin, UI, агент или библиотека/eval. Если этих данных нет, обозначь
границы ответа и продолжай доступное исследование.

Различай документацию, TypeScript declarations, код поставки, JS/mock и
наблюдение C-runtime. Пример Windows или результат JS не подтверждает Linux/C.
Проверяй, что сведения относятся к нужной операции: преобразование URL
не доказывает существование ресурса или возможность доступа через обычную ФС.

Datex может пропускать аргументы и ошибаться. Для документации используй
`wshcm-docs`, когда он доступен, либо доступные страницы документации.
Сопоставляй сигнатуры с [wshcmx/types](https://github.com/wshcmx/types), фиксируя
revision и файл. Declarations не доказывают runtime semantics; отсутствие
declaration не доказывает отсутствие API.

## Новые наблюдения

Описывай правило через наблюдаемое поведение, область применимости и источник.
Для пробы сохраняй минимальный исходник, actual/expected, версию/ОС/runtime,
carrier и результат очистки. Статические находки и гипотезы отмечай явно.

Пробы выполняй на доступном тестовом стенде в пределах задачи, с конечными
циклами и проверкой очистки. Timeout клиента не отменяет серверный код;
при timeout сначала выясни, продолжается ли предыдущий вызов.

Публикуемые материалы должны воспроизводить знание без локальных абсолютных
путей к инструментам, учётных данных и полного копирования vendor-кода.

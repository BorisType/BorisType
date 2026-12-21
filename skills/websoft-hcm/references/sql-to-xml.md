# Значения XQuery при переходе из SQL в XML

Пробы с целыми числами выполнены 7–8 ноября 2026 года на Linux x64
HCM 2025.2.1333, C-runtime, PostgreSQL 16, CLR 9.0.11,
managed assembly 2.25.12.4 [202512041524]. Код выполнялся на сервере
во временной библиотеке BorisScript. Отдельное наблюдение для MSSQL
касается пробелов. Для других драйверов и сборок нужна своя проверка.

## Отрицательные SQL integer теряются до SOAP

В `XQuery("sql: ...")` проверены отдельные SQL-проекции:

| SQL значение                                            | XML/BS                                  | JSON `tools.object_to_text` |
| ------------------------------------------------------- | --------------------------------------- | --------------------------- |
| `42`, `0`                                               | integer, `HasValue=true`                | `42`, `0`                   |
| `-7`, `-2147483648`, `-2147483649`, `-9007199254740993` | integer, `HasValue=false`, `Value=null` | `null`                      |
| `9007199254740993`                                      | integer со значением                    | Строка `"9007199254740993"` |
| `CAST(-9007199254740993 AS text)`                       | string со знаком и всеми цифрами        | `"-9007199254740993"`       |
| `NULL` без явного типа, `''`                            | Пустое string-поле                      | `""` для обоих              |

Серверная диагностика сразу после XQuery уже получала
`<neg TYPE="integer"/>` в `GetXml()`, `HasValue=false`, `Value=null`.
Это до JSON encoder и SOAP-ответа. Независимый SELECT непосредственно в
PostgreSQL сохранял `-7` и `-9007199254740993`. Внутренний компонент SQL→XML,
теряющий значение, не установлен; не приписывай эту потерю строковому formatter.
`StrSignedInt` от отсутствующего XML-значения не является исправлением.

Проверенный обход — привести integer к тексту в SQL до XML mapping.
Дополнительно проверен `CAST(-9007199254740993 AS VARCHAR(32))` через серверный
XQuery: JSON сохранил `"-9007199254740993"`. Для другого столбца выбирай
достаточную длину; пример проекции signed 64-bit ID:

```sql
SELECT CAST(id AS VARCHAR(32)) AS id FROM your_table
```

Это пример для адаптации к реальной schema, а не проверенный запрос к таблице.
Если важен NULL, различай его в SQL до конвертации, например отдельным CASE/IS NULL
marker; его конкретный контракт тоже нужно проверить. Равные пустые строки
после mapping не доказывают эквивалентность NULL и `''` в БД.

В JavaScript consumer точные ID передавай как строки или разбирай исходный JSON
lossless parser-ом. Numeric token `9007199254740993` вне safe integer range:
обычный `JSON.parse` в Number может округлить его. Последующий String/BigInt
не восстанавливает цифры. Передача encoder-ом корректного JSON ещё не доказывает
сохранение точности каждым потребителем.

## Значимые пробелы в SQL→XML

В исходной пробе на Linux HCM 2025.2.1333, C-runtime, с MSSQL
`tools.xquery` преобразовал `N' Тест '` в XML-значение `' Тест'`.
Проекция `N'[ Тест ]'` сохранила оба пробела внутри скобок.
В новой проверке на PostgreSQL 16 те же значения через `CAST(... AS varchar)`
дали такое же поведение. Сравнение выполнено по `.Value` до SOAP.
Для повтора на PostgreSQL замени SQL в примере на
`SELECT CAST(' Тест ' AS varchar) AS unwrapped, CAST('[ Тест ]' AS varchar) AS wrapped`.

```js
var row = ArrayOptFirstElem(tools.xquery("sql: SELECT N' Тест ' AS unwrapped, N'[ Тест ]' AS wrapped"));
return { plain: "[" + String(row.unwrapped.Value) + "]", framed: String(row.wrapped.Value) };
```

Для значимых краевых пробелов добавь пару фиксированных ограничителей в SQL
и сними ровно по одному с каждой стороны после чтения `.Value`. Сохраняй
признак `NULL` отдельно, если он нужен. Этот пример проверяет константы и
не устанавливает поведение всех текстовых типов или драйверов.
[Исходная проба MSSQL](https://github.com/BorisType/BorisType/issues/83)

## Пробы и воспроизводимость

В комплект входит исходный код проверки на C-runtime.

| Проба                                                    | Что проверяет                                 | SHA256                                                             |
| -------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------ |
| [sql-number-mapping.bs](../probes/sql-number-mapping.bs) | Constant SELECT, XML/type/HasValue/Value/JSON | `d1d3cdf04c09d4c2e1beb3a6eca08ca1921557c740dbb4e8ed17ae2a35a6a0d8` |

Код выполняется как тело функции с `return EncodeJson(...)` на PostgreSQL.
Запрос выбирает константы, цикл ограничен 20 полями. Проверь очистку
временной библиотеки после запуска, особенно при таймауте клиента.

Статьи WebSoft описывают
[XQuery](https://wshcm-docs.boristype.dev/news/platform/7143925311248265325.html) и
[object_to_text](https://wshcm-docs.boristype.dev/news/platform/7163334555835046783.html). Сигнатуры сверены с
`wshcmx/types` на ревизии `a3b1e43d0b2add53bbc1f2acc2c5128360e8c97b` в файлах
[core/index.d.ts](https://github.com/wshcmx/types/blob/a3b1e43d0b2add53bbc1f2acc2c5128360e8c97b/lib/core/index.d.ts#L2613) и
[tools/index.d.ts](https://github.com/wshcmx/types/blob/a3b1e43d0b2add53bbc1f2acc2c5128360e8c97b/lib/tools/index.d.ts#L5104).
[Отчёт об исследовании](https://github.com/BorisType/BorisType/blob/main/refs/research/mcp/09-xquery-native.md)
содержит дополнительные контрольные запросы и границы проверки.

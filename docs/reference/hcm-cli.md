# Работа со стендом через btc

`btc` берёт адрес, учётную запись и транспорт из `btconfig.properties` текущего проекта. Их можно переопределить флагами команды. Все операции выполняются через Kestrel. SOAP нужен только для установки. В режиме `auto` даже чтение может установить недостающий комплект через административный SOAP. Для проверки без установки используйте `btc transport status`. Справка по каждому действию доступна через `--help`. [Настройки подключения](./btconfig-properties.md)

[Справочник всех команд](./cli/) · [Установка Kestrel](../guides/kestrel.md) · [Инструменты MCP](./mcp/)

## Найти и изменить документ

```sh
btc objects types --kind object --object-type cost_center
btc objects form x-local://wtv/wtv_cost_center.xmd --out cost_center.xmd
printf '%s\n' 'for $c in cost_centers return $c/Fields("id","name")' | btc xquery --max-rows 5 --json
btc objects get "$id" --out original.xml --json
btc objects patch "$id" --from patch.xml --dry-run
btc objects patch "$id" --from patch.xml --if-match "$revision" --json
```

Подставьте десятичный ID из запроса и `revision` из результата `get --json`. Ревизия учитывает XML документа, URL формы и её развёрнутую схему. `patch`, `replace` и `trash` отправляют операцию по ID одним вызовом. Если передать `--if-match`, нода сверит ревизию и при несовпадении вернёт ошибку до изменения документа. На одной web-ноде Kestrel выполняет `objects apply`, `patch`, `replace` и `trash` для одного ID по очереди. Разные ID даже в разных поколениях с загрузчиком v4 могут [обрабатываться параллельно](../guides/kestrel.md#concurrency). При записи через другой процесс или транспорт WebSoft допускает гонку между последней сверкой и сохранением.

| Действие                                   | Результат                                                                                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `objects types`, `objects data-types`      | Страница реестра типов или связей. Используйте `--offset` и `--limit`. Для связей `--object-type` ищет с обеих сторон, `--primary-object-type` и `--secondary-object-type` задают сторону. |
| `objects get <id>`, `objects form <url>`   | XML в stdout. `--out <path>` создаёт новый локальный файл, с `--json` выводятся метаданные. Загрузка установленной XMD может выполнить код формы.                                          |
| `objects copy <id>`                        | Создаёт копию документа на стенде и печатает её десятичный ID. С `--json` возвращает `{"id":"…"}`.                                                                                         |
| `objects patch <id> --from <xml>`          | Применяет переданные поля к существующему документу. `--dry-run` возвращает предварительный результат. Для ввода из stdin используйте `--from -`.                                          |
| `objects create --form <url> --from <xml>` | Создаёт документ с новым ID и возвращает результат повторного чтения.                                                                                                                      |
| `objects replace <id> --from <xml>`        | Заменяет документ целиком. Пропущенные поля могут сброситься.                                                                                                                              |
| `objects trash <id>`                       | Перемещает документ в корзину. `replace` и `trash` также принимают `--if-match`.                                                                                                           |

Для деклараций в проекте `objects apply` определяет тип и фиксированный ID по пути файла и поддерживает создание при отсутствии документа. [Декларации при запуске](../guides/startup-objects.md)

Команда копирования принимает ID исходного документа и проверяет доступ к блоку `admin`, как главное окно Administrator. Например, `copy_id=$(btc objects copy "$id")` сохраняет ID новой записи для следующей команды. Имя и код сохраняются, ссылки указывают на те же объекты. Если форма содержит `is_std`, у копии это поле получает `false`. Каждый успешный вызов создаёт отдельную запись. При потере ответа проверьте результат на стенде перед повтором.

При прямом чтении через Kestrel `objects get` берёт URL формы из документа. Разовый `objects form <url>` читает локальную XMD по URL, включая собственную форму проекта в каталоге, который WebSoft разрешает через `FetchForm` (например, `x-local://custom/`). При перечислении типов сведения о поддержке настраиваемых полей появляются, когда обработчик может прочитать XMD. Если нельзя прочитать форму зарегистрированного каталога, перечисление каталогов завершается ошибкой. Для списка одних документов укажите `--kind object`.

## Копирование типа страницы LPE

```sh
page_id=$(btc page-types copy "$source_id" --code onboarding_v2)
btc page-types copy "$source_id" --code onboarding_en --name "Onboarding" --json
```

Команда создаёт тип страницы `web_mode` со своими элементами `override_web_template` и печатает новый ID. С `--json` результат имеет вид `{"id":"…"}`. Код обязателен. Используйте латинские буквы, цифры, точку, дефис и подчёркивание. Выберите код, свободный и среди типов страниц, и среди элементов шаблонов. При параллельном копировании задавайте разные коды. По умолчанию копия получает имя исходной страницы.

Операция проверяет доступ подключённого сотрудника к исходной странице. Kestrel дополнительно требует полную административную роль для входа в API.

LPE сохраняет иерархию элементов, переносит внутренние ссылки на новые ID и оставляет общие шаблоны доступными по прежним ссылкам. Если запись прервалась, часть элементов уже могла сохраниться. Проверьте страницу и элементы по новому коду перед повтором.

## Запросы, агенты и настраиваемые поля

```sh
btc xquery --file query.xq --max-rows 50 --json
btc agents run "$agent_id" --object-id "$id" --params '{"mode":"check"}' --wait 5000 --json
btc custom-fields list request --limit 20
btc custom-fields get request_type --template-id "$request_type_id" --json
btc custom-fields pull subdivision
btc custom-fields apply custom-fields/subdivision/common.xml --dry-run
btc custom-fields patch request_type --template-id "$request_type_id" --ops - --dry-run < operations.json
```

- `xquery` принимает файл или stdin, включая запросы с префиксом `sql:`. В JSON есть `rows`, `returnedRows` и признак усечения. Integer выводятся точными десятичными строками. Лимит строк ограничивает ответ, стоимость самого запроса определяет стенд.
- `agents run` запускает существующего серверного агента. Обычный ответ — `accepted`. С `--wait <мс>` возможны `ended` или `wait_timeout`. Таймаут оставляет поток работать. Статус описывает поток, бизнес-результат проверяется отдельно. Для нескольких объектов есть `--object-ids <id...>`.
- `custom-fields list` перечисляет шаблоны выбранного типа. `get` возвращает общую схему или схему записи, указанной через `--template-id`. Для [деклараций проекта](../guides/custom-fields-xml.md) используйте `pull` и `apply`. Команда `patch` принимает JSON-массив операций и сверяет ревизию. Для проверки ранее прочитанной схемы укажите `--if-match <revision>`. Значения полей документа меняются через `objects patch`. [Операции над полями и страницами](./mcp/wshcm_patch_custom_field_definitions.md)

## Пакеты объектов

```sh
btc packages export --ids ids.txt --out transfer.zip
btc packages import transfer.zip --json
btc packages status "$operation_id" --json
```

Файл ID содержит один десятичный ID на строку или JSON-массив строк. Для stdin используйте `--ids -`. Можно экспортировать сохранённую схему через `--schema <id>` или включить определения полей выбранных типов через `--custom-templates <type...>`. Путь ZIP разрешается по правилам SDK с корнем текущего проекта. Для вывода требуется новое имя.

Команда загружает исходный ZIP и вызывает штатный импорт WebSoft. Посмотреть состав и конфликты до импорта можно отдельной командой `btc packages inspect transfer.zip --limit 20`. По умолчанию импортируются все объекты. Выборку ограничивают `--ids` и `--package-ids`. Для состава с удалениями, ролями, файлами, списками или шаблонами есть отдельные флаги. Перед отправкой импорта CLI печатает UUID в stderr, его можно задать через `--operation-id`. Если ответ потерян, проверьте `packages status` под той же учётной записью на том же стенде до повторной попытки. [Состав](./cli/packages-inspect.md), [параметры импорта](./cli/packages-import.md) и [квитанции](./cli/packages-status.md)

## Ресурсы и кеш ноды

[`btc resources inspect`](./cli/resources-inspect.md), [`btc cache page`](./cli/cache-page.md)
и [`btc cache document`](./cli/cache-document.md) требуют Kestrel.
Если в проекте задан `transport=soap`, передайте `--transport kestrel` нужной команде.
Сначала проверьте поле `node` без `--evict` или `--refresh`. Изменение кеша на одной ноде
может оставить старую копию на другой.

## Файлы

`btc files`, `btc upload` и `btc download` используют файловый маршрут Kestrel. Для проверки без установки используйте `btc transport status --json`.

```sh
btc files read x-local://data_local/example.txt --start-line 1 --end-line 20
btc files write x-local://data_local/example.txt --from example.txt
btc files edit x-local://data_local/example.txt --edits '[{"oldText":"before","newText":"after"}]' --dry-run
btc files edit x-local://data_local/example.txt --edits - < edits.json
btc files search x-local://data_local/ --glob '*.txt' --query after --json
```

`list`, `info`, `mkdir`, `move` и `delete` принимают пути позиционными аргументами. `write` создаёт файл. Для замены добавьте `--overwrite`. `edit` и `write --overwrite` применяются за один файловый вызов. Чтобы изменить только ранее прочитанную версию, передайте `--if-match <sha256>` из `files read --json`. При несовпадении хеша сервер отклонит изменение. Для бинарных файлов и каталогов используйте `upload` и `download`. На Unix переименуйте файлы и каталоги, содержащие буквальный `\` в передаваемом имени. Загрузка отклоняет такие имена при подготовке списка файлов.

## Маршруты Kestrel

[Установка и диагностика Kestrel](../guides/kestrel.md) описывает первый запуск, обновление загрузчика и совместную работу клиентов. В каждом прямом маршруте `transportId` выбирает весь комплект инструментов SDK. В кластере используйте одну ноду для всех запросов сессии.

Компонент проверяет Basic-аутентификацию, флаг АРМ и роль `admin` на каждом запросе. `btc exec diagnostic.bs` читает локальный файл и передаёт код в `POST execute`. Обработчик связывает запрос с учётной записью автора. Команда пишет в stdout JSON вида `{ok:true,value}` или `{ok:false,error:{phase,message}}`. При ошибке код выхода равен 1. Если скрипт возвращает XML-документ, `value` содержит поля его корневого элемента. Для XML-текста верните `doc.TopElem.GetXml()`. При потере ответа проверьте результат на стенде перед повтором.

| Команды                                                    | Метод и путь от `/api/boristype/builds/<transportId>/` | Что делает обработчик                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `transport status`                                         | `GET status`                                           | Возвращает `transportId`, идентификатор сборки `buildId` и [состояние загрузчика](../guides/kestrel.md#status).                            |
| `transport diagnostics`, `transport generations`           | `GET diagnostics`                                      | Показывает состояние процесса и поколений без установки                                                                                    |
| `transport disable`, `transport enable`, `transport prune` | `POST generations`                                     | Проверяет либо меняет один комплект под блокировкой установщика                                                                            |
| `exec`, инициализация при `push` и `dev`                   | `POST execute`                                         | Выполняет переданный код в контексте администратора.                                                                                       |
| `system info`                                              | `GET system/info`                                      | Читает системный отчёт.                                                                                                                    |
| `files`, `upload`, `download`                              | `POST files`                                           | Обслуживает файлы и передачу данных по частям в каталоге установки HCM.                                                                    |
| `resources inspect`                                        | `POST resources/inspect`                               | Сравнивает байты из `LoadUrlData` и файл на диске. Чтение может заполнить SQL-хранилище.                                                   |
| `cache page`, `cache document`                             | `POST cache`                                           | Сверяет кеш с хранилищем и по явному запросу обновляет одну отличающуюся копию на выбранной ноде.                                          |
| `objects types/data-types/form/get`                        | `POST objects/read`                                    | Читает документ, локальную форму или страницу реестра.                                                                                     |
| `objects create/copy/patch/replace/trash`                  | `POST objects/mutate`                                  | Принимает выбранное действие, ID или форму и XML для записи. Сервер сверяет переданную ревизию. При сохранении WebSoft проставляет автора. |
| `page-types copy`                                          | `POST objects/mutate`                                  | Вызывает копирование LPE с новым кодом страницы.                                                                                           |
| `xquery`                                                   | `POST xquery`                                          | Вызывает XQuery с текстом запроса и лимитом строк.                                                                                         |
| `agents run`                                               | `POST agents/run`                                      | Принимает ID существующего серверного агента, контекст объектов и объявленные параметры. Для запуска нужна standalone-нода.                |
| `custom-fields list/get/pull/apply/patch`                  | `POST custom-fields`                                   | Открывает штатный реестр, при записи сверяет ревизию и проверяет сохранённую версию в БД и кеше ноды.                                      |
| `packages export/inspect/import/status`                    | `POST packages`                                        | Обслуживает состав, передачу чанков, импорт и квитанции под текущей учётной записью. Штатный обработчик пакетов формирует отчёты WebSoft.  |
| `objects apply`                                            | `POST objects/apply`                                   | Принимает локальный XML для проверки и записи.                                                                                             |

Для `objects create` передайте URL доступной локальной формы документа. Для `patch`, `replace` и `trash` нода берёт форму из документа по ID. При полной замене исходный `doc_info` можно передать или опустить. WebSoft сохраняет автора создания и проставляет текущего редактора.

Команда `btc xquery --file report.xq` передаёт исходный текст в WebSoft. Синтаксис определяют XQuery платформы и СУБД для запросов с префиксом `sql:`. Например, на PostgreSQL можно передать `sql:SELECT code, COUNT(*) AS n FROM dbo.server_agents GROUP BY code`. Обработчик ограничивает число строк и размер ответа. В `--json` поля `returnedRows`, `truncated` и `limitReason` показывают, сколько строк вернулось и сработал ли лимит.

В `custom-fields patch` значения `catalogFilter`, `validationCondition` и `defaultValueFormula` передаются в JSON операции `upsertField`. WebSoft интерпретирует их при использовании поля.

Kestrel передаёт WebSoft исходный ZIP после проверки контрольной суммы. Для имён файлов внутри архива используйте ASCII или UTF-8 с флагом UTF-8 в ZIP. На Linux HCM 2025.2 штатная распаковка может прочитать имя в CP437 иначе, чем оно записано в `desc.xml`.

Новые команды принимают `--json`. В stdout поступает результат, диагностика идёт в stderr. При ошибке проверяйте код выхода и, для записей, состояние операции в диагностике. Потеря соединения сама по себе не подтверждает отмену.

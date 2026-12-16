# @boristype/bt-cli

## 0.2.0-alpha.0

### Minor Changes

- e953d2b: SDK, CLI и MCP по умолчанию используют Kestrel. Требуются HCM с .NET 9 и полный администратор. Даже чтение может установить недостающий комплект через SOAP. Для общей ноды заранее задайте `transport.install=manual` в CLI, `WSHCM_TRANSPORT_INSTALL=manual` в MCP или `transportInstall: "manual"` в SDK. При переходе с загрузчика ревизии 1 нужен один перезапуск. Для прежнего режима явно задайте `--transport soap` или `transport: "soap"`. Автоматического перехода на SOAP при ошибке нет.

### Patch Changes

- 6f540f0: Если HCM сообщает идентификатор потока, `btc agents run` и `wshcm_run_agent` возвращают `threadId` десятичной строкой. По нему можно найти запись конкретного запуска в журнале агента.
- b4c0596: `btc cache page` и `wshcm_page_cache` сравнивают кеш main с сохранённой сборкой и позволяют убрать одну отличающуюся копию на ноде. `btc cache document` и `wshcm_document_cache` сверяют и по запросу обновляют кеш одного документа.
- 0bab49e: `btc exec` и `wshcm_execute` возвращают строки и даты из `String()` и `Date()`, включая вложенные значения. В Kestrel обновлена общая проекция XQuery.
- 19add2c: Клиенты Kestrel разных поколений могут одновременно работать на одной ноде. Установка новой версии сохраняет активные передачи файлов. На поддерживаемых сборках Linux HCM компонент доступен до первого перезапуска. Добавлены `btc transport status`, `btc transport install` и ручной режим `transport.install=manual`.
- adc10f5: SDK, CLI и MCP выбирают комплект Kestrel по автоматически рассчитанному SHA-256. В статусе `transportId` заменяет `version`, в квитанции установки `installedTransportId` заменяет `installedVersion`. Для перехода с загрузчика ревизии 1 перезапустите ноду после установки. Маршруты v1–v11 сохраняются. Для компонента без загрузчика сначала установите v1.
- 69d3d3b: `btc logs tail --follow` следит за сменой файла и даты. Чтение журналов пропускает слишком длинные записи с явным признаком `omitted` и скрывает строки с типичными полями секретов до фильтрации.
- cf19696: `btc resources inspect` и `wshcm_inspect_resource` сравнивают байты по URL HCM и на диске. Содержимое возвращается по запросу. Провайдер может заполнить SQL при чтении.
- 8712e9f: Сравнение полного документа по полям с локальным XML или второй нодой в `btc objects diff` и `wshcm_diff_object`. Ключи повторяемых групп и порядок учитываются отдельно.
- f348159: `btc objects references` и `btc objects usages` показывают поля XMD со ссылками на документы. В MCP доступны `wshcm_get_object_references` и `wshcm_get_object_usages`.
- 9eb6dbc: Изменение блоков WTLP с проверкой результата доступно через `btc page-types edit` и `wshcm_edit_page_tree`. Для MCP нужен свежий токен чтения дерева, для CLI доступна проверка ревизии.
- 486d75c: Добавлены `btc page-types tree` и `wshcm_get_page_tree` с порядком элементов, настройками шаблонов и диагностикой потерянных блоков.
- 8ac20cd: Добавлены `btc packages check` и `wshcm_check_package_dependencies` для проверки прямых зависимостей перед экспортом. Правила штатного включения связанных объектов сохранены.
- b9d4941: `btc objects pull` и `wshcm_pull_object` создают декларацию проекта по ID существующего документа, сохраняя локальные правки.
- 21dda41: Добавлены чтение и поиск по журналам HCM через `api.logs`, `btc logs list|tail|search`, `wshcm_list_logs` и `wshcm_read_log`. CLI поддерживает `--follow`, MCP может продолжить чтение с указанной позиции.
- c5fdd2b: Обход ссылок учитывает коды страниц и известные настройки шаблонов. CLI и MCP показывают циклы и отдельно выводят текстовые совпадения при поиске мест использования.
- 8937572: `btc packages inspect --compare` и `wshcm_inspect_package` с `compare: true` показывают отличия от документов целевого стенда и недостающие прямые зависимости.
- Updated dependencies [6f540f0]
- Updated dependencies [b4c0596]
- Updated dependencies [e953d2b]
- Updated dependencies [0bab49e]
- Updated dependencies [19add2c]
- Updated dependencies [adc10f5]
- Updated dependencies [69d3d3b]
- Updated dependencies [cf19696]
- Updated dependencies [8712e9f]
- Updated dependencies [f348159]
- Updated dependencies [9eb6dbc]
- Updated dependencies [486d75c]
- Updated dependencies [8ac20cd]
- Updated dependencies [b9d4941]
- Updated dependencies [21dda41]
- Updated dependencies [c5fdd2b]
- Updated dependencies [8937572]
  - @boristype/ws-client@0.2.0-alpha.0

## 0.1.0-alpha.17

### Minor Changes

- 48a2362: Добавлено копирование типа страницы вместе с элементами шаблонов по правилам редактора `/lpe`. Команда `btc page-types copy <id> --code <код>`, инструмент `wshcm_copy_page_type` и метод SDK `pageTypes.copy` возвращают ID новой страницы.
- 7b32c42: Добавлено копирование документов по ID с семантикой вставки из главного окна WebSoft HCM Administrator. `btc objects copy <id>`, `wshcm_copy_object` и `api.objects.copy({id})` возвращают точный ID сохранённой копии.

### Patch Changes

- Updated dependencies [48a2362]
- Updated dependencies [7b32c42]
  - @boristype/ws-client@0.1.0-alpha.13

## 0.1.0-alpha.16

### Minor Changes

- eb9adaf: Добавлен экспериментальный транспорт Kestrel для SDK и CLI. Первая команда устанавливает компонент через административный SOAP и сообщает о необходимом перезапуске ноды. CLI группирует небольшие файлы в один чанк, применяет локальные XML и запускает локальные скрипты через штатный RPC WebSoft. `push` и `dev` публикуют всё дерево проекта с инициализацией. По умолчанию используется SOAP.

  Команда `btc system info` выводит сводку стенда, `--report` — штатный подробный отчёт, `--json` — результат SDK для скриптов. В режиме Kestrel сведения приходят напрямую из .NET одним GET-запросом.

  Добавлены команды CLI для XQuery, запуска агентов, работы с XML-документами, настраиваемыми полями, ZIP-пакетами и отдельными файловыми операциями. Чтение форм, документов, реестра типов и типов данных объектов в Kestrel выполняет прямой обработчик .NET. Для shell доступны `--json`, XML-файлы и проверка ревизии через `--if-match`.

  Файловые подкоманды `btc files` поддерживают `--json`. Текстовая правка и перезапись отправляют один файловый запрос. Команды `btc objects patch`, `replace` и `trash` также отправляют операцию одним вызовом по ID. Для защиты от изменения после чтения передайте `--if-match` с хешем файла или ревизией документа.

  Изменение документов, запросы, запуск агентов, управление настраиваемыми полями и перенос ZIP выполняются через прямой HTTP API ноды при выборе Kestrel. Команды принимают локальные формы документов, исходный текст запроса, формулы настраиваемых полей и локальные ZIP-пакеты.

  `btc packages import <zip>` и метод SDK `importPackageFile({inputPath})` загружают исходный ZIP и вызывают штатный импорт WebSoft. Команда `packages inspect` отдельно показывает состав и конфликты.

  Все операции SDK с именованными схемами пакетов используют маршрут `packages` в режиме Kestrel. Оба транспорта одинаково отбирают строки XQuery до упаковки чисел в ответ. Для `callMethod` SDK проверяет допустимость текста до обращения к ноде и сохраняет префиксы XML-полей и диагностику штатных ошибок HCM.

- 8d5d7fa: Для `ws:package: component` команда `btc link` помещает XML-объекты и загрузчик в каталог компонента. Холодный старт и `btc push` применяют его собственные объекты перед пользовательской инициализацией. Для обновления старой установки перенесите XML из общего startup и перезапустите ноду.
- eb9adaf: `api.execute`, `btc exec` и `wshcm_execute` теперь проецируют целый XML-документ так же, как его `TopElem`, включая документы внутри массивов и объектов. Чтобы получить XML-текст, верните `doc.TopElem.GetXml()`.

  Удалены экспериментальная функция `print(value)` и поля ответа `output` и `outputTruncated`. Перенесите нужные вызывающей стороне значения в `return`. Скрипт возвращает `{ok:true,value}` при успехе и `{ok:false,error:{phase,message}}` при ошибке выполнения или проекции результата.

- 3f24fe6: `WshcmDownloader` и `btc download <source> <destination>` скачивают физические файлы и каталоги HCM в новый локальный путь. Бинарные данные передаются по чанкам, вложенные каталоги и пустые файлы сохраняются.

### Patch Changes

- b5465fe: Исправлено создание объектов по свободному ID в WebSoft HCM с MSSQL при выполнении `btc objects apply` и загрузке XML из проекта при старте. Исправление включено в адаптер Kestrel 2.0.8.
- Updated dependencies [eb9adaf]
- Updated dependencies [eb9adaf]
- Updated dependencies [3f24fe6]
- Updated dependencies [b5465fe]
  - @boristype/ws-client@0.1.0-alpha.12

## 0.1.0-alpha.15

### Minor Changes

- d1790e7: `btc link` включает определения из `objects/<тип>/<ID>.xml` в поставку HCM. При запуске сервер перечисляет файлы, создаёт отсутствующие документы с заданными ID и применяет частичные изменения к существующим. `btc objects apply <файл> --dry-run` проверяет одно определение на работающем стенде.

  Для скаляров в поставке атрибут `default="true"` задаёт начальное значение при создании документа или строки с первичным ключом. Повторные применения сохраняют значение стенда.

### Patch Changes

- Updated dependencies [c4f2df9]
- Updated dependencies [d1790e7]
  - @boristype/ws-client@0.1.0-alpha.11

## 0.1.0-alpha.14

### Minor Changes

- 56b2d84: Use `bare` as the only supported compile mode in this alpha series. Configurations that select `script` or `module` must be updated before they can use this release. The previous implementations and regression suites are preserved in the `archive/compiler-modes` branch.

### Patch Changes

- Updated dependencies [56b2d84]
- Updated dependencies [56b2d84]
- Updated dependencies [56b2d84]
- Updated dependencies [56b2d84]
- Updated dependencies [56b2d84]
  - @boristype/ws-client@0.1.0-alpha.10
  - @boristype/bt-ir@0.1.0-alpha.8

## 0.1.0-alpha.13

### Patch Changes

- Updated dependencies [84e6b68]
- Updated dependencies [78ed795]
  - @boristype/ws-client@0.1.0-alpha.9

## 0.1.0-alpha.12

### Patch Changes

- Updated dependencies [fa02203]
- Updated dependencies [739b700]
  - @boristype/ws-client@0.1.0-alpha.8

## 0.1.0-alpha.11

### Patch Changes

- Updated dependencies [191595c]
- Updated dependencies [191595c]
- Updated dependencies [191595c]
  - @boristype/ws-client@0.1.0-alpha.7

## 0.1.0-alpha.10

### Patch Changes

- Updated dependencies [0264f3a]
  - @boristype/ws-client@0.1.0-alpha.6

## 0.1.0-alpha.9

### Patch Changes

- Updated dependencies [1580cd3]
  - @boristype/ws-client@0.1.0-alpha.5

## 0.1.0-alpha.8

### Patch Changes

- Publish the coordinated alpha package set through per-package GitHub Actions
  trusted publishers, retaining independent versions and the existing CLI/runtime/
  ESLint fixed group. Include the accumulated compiler, CLI and transport changes
  prepared in the preceding release checkpoint. Exclude compiled ESLint tests from
  the npm archive and include the runtime README with its deployment and memory
  limitations. Runtime behavior is unchanged by this release preparation.
- Updated dependencies
  - @boristype/bt-ir@0.1.0-alpha.7
  - @boristype/ws-client@0.1.0-alpha.4
  - @boristype/ws-version@0.1.0-alpha.3

## 0.1.0-alpha.7

### Patch Changes

- d18b33e: Update the MCP SDK client/server to 2.4.0, Chokidar to 6.0.0 and Chalk to
  6.0.1. Retain TypeScript 6 Compiler API compatibility. Verify CLI file watching
  against real filesystem events and check watcher shutdown on Linux and Windows.
- fd1d248: Add nine physical filesystem tools over stdio and authenticated HCM SOAP:
  read, write, edit, list, search, delete, create-directory, move and get-info.
  All require the separately installed BorisType.FileSystem **0.1.0-alpha.4 / API 2**;
  the npm package does not include the DLL. SQL-backed URL resources are outside
  this physical filesystem contract.

  This changes the prototype API: read always returns JSON with original-byte
  SHA256, BOM, UTF-16 range coordinates and a per-server readToken. Edit requires
  coverage of each replacement; overwrite requires full coverage. Write defaults
  to create-only. Text IO uses strict UTF-8 and a 1 MiB limit; search reports its
  budgets and incomplete coverage. Move never overwrites or falls back to copy/delete.

  Use stable MCP SDK v2 split packages and Zod 4 schemas. Package the two active BS
  bridges, remove unimplemented tools and stale build output, and clean up the
  temporary evaluator on stdio EOF and signals. Add protocol, real-filesystem,
  tarball and opt-in native HCM tests; the DLL ZIP has a verified file manifest.

  Preserve SOAP string whitespace, CR/LF and numeric-looking text while retaining
  explicit VALUE-TYPE conversion. Update fast-xml-parser to ^5.11.2 in ws-client
  and bt-cli, and align development types with @types/node ^24.19.2.

- Updated dependencies
- Updated dependencies [fd1d248]
- Updated dependencies [07b6cc2]
- Updated dependencies [3c71b9c]
- Updated dependencies [6d35685]
  - @boristype/ws-client@0.1.0-alpha.3
  - @boristype/bt-ir@0.1.0-alpha.6

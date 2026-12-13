# @boristype/bt-cli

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

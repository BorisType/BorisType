# Выполнение серверного BorisScript

Контракт: [SDK](../../packages/ws-client/README.md#выполнение-borisscript),
[MCP](../../packages/mcp-server/README.md#выполнение-серверного-borisscript).
`WshcmApi.execute({code})` и `Evaluator.eval` используют [прямой маршрут Kestrel](transport-and-lifecycle.md). За представление результата в MCP отвечает `wshcm_execute`. На 2026-12-20 сценарии `test/e2e/execute.mjs` и `test/e2e/values.mjs` прошли на Linux C-runtime 2025.2.1333. Подтверждены границы signed int64, сохранение CR/LF, различие `undefined` и `null` в SDK и завершение кода после таймаута клиента.

## Значения String и Date на Linux HCM 2025.2.1333

На C-runtime с SDK из `5de0fc25` оба примера из #106 и #107 завершались
с `phase: "result"`. Проба `var x = String(42); return [DataType(x), ObjectType(x), EncodeJson(x)];`
дала `["object","BmObject","\"42\""]`. Для `Date("05.12.2026 12:00:00")`
в третьем поле была JSON-строка с датой `2026-12-05T12:00:00+00:00`.
Метод `valueOf()` у этих объектов здесь недоступен.

[DataType](https://wshcm-docs.boristype.dev/datex/common/7172076235998782781.html),
[ObjectType](https://wshcm-docs.boristype.dev/datex/common/7172076235998782782.html),
[EncodeJson](https://wshcm-docs.boristype.dev/datex/common/7172076235998782728.html)
и [wshcmx/types, lib/core/index.d.ts](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts)
описывают функции. Конкретная пара типов и формат даты установлены пробой.
Для `BmObject` принимаем только строковый результат JSON. Остальные объекты
по-прежнему проходят обычные ограничения глубины и числа значений либо
отклоняются на этапе проекции.

После исправления `btc exec` и `wshcm_execute` на SOAP и Kestrel проверены
на отдельных значениях и в группах, включая ID `1105387902724063494`,
дату без времени и дату со смещением. `throw` сохранил фазу `execution`,
циклический результат — `result`. См. [нативный тест](../../packages/mcp-server/test/e2e/execute.mjs).
Общая проекция входит в установленный `xquery.bs`, поэтому комплект
Kestrel получил номер 2. Проверка из #123 с v1 и новой v2 прошла до
и после рестарта, загрузчик остался тем же.

## Решение и границы

Запрос нужен для библиотечных вызовов и небольших диагностических скриптов.
Код приходит аргументом `BtExecuteJson` и передаётся в native `eval`. Значение из `return`
попадает в ответ. Внешний try/catch получает исключения из пользовательского кода.
Исполнение и последующая проекция значения имеют разные фазы ошибок.
Штатные `alert` и журналы библиотек читаются отдельно на соответствующей ноде.

Shared value projector/decoder вынесены из XQuery в
[value-projection.bs](../../packages/ws-client/resources/value-projection.bs) и
[value-projection.ts](../../packages/ws-client/src/value-projection.ts).
Семантика XML/date/ordinary values сохраняется; XQuery оставляет свои envelope,
whole-row truncation и presentation policy. Это внутренняя проекция, не новый
публичный DSL значений или полный XML API. SDK сохраняет bigint и undefined,
MCP выдаёт safe integer number/large decimal string и undefined → null.
Nonfinite real в MCP даёт ошибку представления.

При исключении SDK возвращает `{ok:false,error:{phase,message}}`, а MCP также
выставляет `isError: true`. Фаза `result` означает, что код уже завершился
и ошибка возникла при проекции значения. Сообщение платформы ограничено
2000 символами. Для сбоя транспорта или недостоверного ответа SDK выбрасывает
`WshcmExecutionError` с фазой и статусом исполнения. Потеря ответа оставляет
исход неизвестным.

Код ограничен 64 KiB UTF-8, проекция — 32 уровнями, 10 000 значениями
и 48 000 символами внутреннего представления. Предел итогового ответа —
256 KiB UTF-8. Платформа проверяет объём после вычисления значения.

Как и у [system info](system-info.md#carrier-и-границы), произвольные управляющие символы требуют отдельной проверки. Для `Real('1.2345678901234567')` на Linux C-runtime результат совпал с `EncodeJson` внутри HCM и составил `1.2345678901`. [Источники и ограничения](../../docs/reference/ws-client-values.md).

Выполнение имеет права аккаунта и доступ к серверным API, не изолирует код
и не наследует readToken ограничения файлового API. Это намеренно произвольное
выполнение, с readOnly=false/destructive=true/idempotent=false hints.
Не добавлены retry, rollback, jobs/cancellation или timeout как server kill.
Обычный transport timeout остаётся настройкой клиента, без нового input флага.
Приёмочный сценарий дожидается завершения ограниченного скрипта после таймаута до удаления тестовых файлов.

## Журналы сервера и балансировка

Для планируемого `wshcm_get_server_logs` согласовано ограничение охвата.
Текст для описания инструмента:

> Each call lists, tails, or searches logs on the HCM node serving its SOAP request.
> When using a load balancer, consecutive calls can reach different nodes, including
> a list request followed by a tail request for the same filename. Treat every
> response as local to the serving node. A missing match is inconclusive for the
> cluster. Connect directly to the relevant worker node for agent execution logs
> or to the relevant web node for web request logs.

Первая версия рассчитана на диагностику одной ноды. Все фрагменты одного поиска
должны читаться на той же ноде. Кластерное ограничение действует для всех режимов,
даже если поиск по выбранной ноде завершился без усечения.
[Документация HCM о журналах нод](https://wshcm-docs.boristype.dev/news/monolith/7234153256332551015.html)

Варианты для дальнейшей работы:

- **Прямое подключение.** Сейчас адрес нужной ноды можно задать через
  `WSHCM_HOST`. При нескольких доступных адресах можно добавить именованные
  источники в конфигурацию MCP и выбирать ноду параметром вызова.
  [Конфигурация MCP](../../packages/mcp-server/README.md#конфигурация)
- **Закрепление сессии.** Если балансировщик поддерживает affinity для SOAP,
  проверить маршрутизацию последовательных вызовов и возвращать проверенный
  идентификатор обслужившей ноды. При переключении backend начатый просмотр
  нужно считать прерванным. Охват такого просмотра составляет одну ноду.
- **Поиск по кластеру.** Для настроенного списка нод можно выполнять поиск на
  каждой и возвращать статус опроса и источник каждого совпадения. При наличии
  централизованного сборщика можно использовать его как источник поиска с
  метками ноды и роли. Полноту ответа определяют доступность источников и
  задержка доставки записей.

## Источники

- [eval()](https://wshcm-docs.boristype.dev/datex/common/5620250451197911778.html#eval):
  выполнение в текущем окружении с отдельным уровнем переменных.
- [alert()](https://wshcm-docs.boristype.dev/datex/common/5620250451197911685.html#alert):
  сервер пишет в xhttp, возвращает аргумент; это не sink HTTP ответа.
- [wshcmx/types, revision 1d76d40](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts):
  eval:3458, alert:3774, EncodeJson:3896, Sleep:4286 (миллисекунды).
  Сигнатуры/описания не заменяют native semantics; проверка ниже относится к
  конкретной C-сборке. Статья `EvalCode()` в поиске описывает Thread.EvalCode,
  поэтому для этой реализации не использована как reference глобального eval.

## Native проверка 2026-11-17

Linux C `websoft/hcm:2025.2.1333`, image
`sha256:0edeac24afc2a5371ea8431c59b1c17ca2b1a9e5a3768275cfdb5023609e34ab`,
тот же запущенный PostgreSQL-backed stand, что в system-info acceptance.
Зафиксированный ниже прогон относится к прежнему контракту с экспериментальным выводом. [Тест на проверенной ревизии](https://github.com/BorisType/BorisType/blob/191595c4e3daba79ec96365bd25055911c311f71/packages/mcp-server/test/e2e/execute.mjs).
Пройдено **10/10 Node tests** (9 сценариев + parent), без skips:

- library call с независимым SOAP version oracle;
- signed/large integer, real, CRLF/CR/tab/Unicode, placeholder-like text;
- print(-7) с правильным знаком, возврат аргумента и undefined;
- syntax/runtime error с ранее собранным выводом и native context;
- message/character truncation с продолжением кода;
- oversized/cyclic result как result error после выполнения;
- XML repeated fields/date projection;
- nonfinite MCP presentation error с выводом;
- реальное продолжение кода после client timeout.

Timeout-проба: requestTimeout 150 ms; native код пишет started-маркер,
делает Sleep(1200) и пишет finished-маркер. SDK получил transport error с
`executionStatus:unknown`; независимое Docker чтение затем подтвердило completed.
Не было execution retry. Собственный каталог с обоими маркерами и evaluator
удалены, отсутствие подтверждено. Бизнес-записи, настройки, CLR/DLL и контейнеры
не менялись; сервер не перезапускался.

Oracle вызывает `tools.get_version("wtv", false)` с обоими явными аргументами:
на этом стенде default bDateFlag при прямом BS вызове и при SOAP с одним аргументом
дал разные результаты (с датой и без). Это не исправлено в платформе и не скрыто
новым инструментом. Native eval с `return` проверен; JS IIFE wrapper на C не
поддержался и в продукт не включён.

После extraction общий XQuery native runner прошёл **12/12**, без skips,
включая large Unicode/output boundaries. Unit SDK tests используют явные
synthetic carriers для validation/decoding; они не выдают JS eval за C-runtime.
Старые VM XQuery tests продолжают выполнять реальный shared projector с doubles.
Полные Node suites: SDK **235/235**, MCP **183/183**; сборки обоих пакетов,
MCP tarball smoke, targeted ESLint, Prettier, syncpack и docs checker прошли.
Transport error messages дополнительно ограничены 2000 UTF-16 units с коррекцией
оборванного surrogate, чтобы и ветка ошибки укладывалась в response budget;
регрессия с 300000-символьным сообщением сначала воспроизвела переполнение,
затем прошла после исправления. Независимое ревью не оставило блокирующих findings.
Windows HCM, другие версии/локализации, arbitrary long-running code и полное
перехватывание штатных журналов этой проверкой не аттестованы.

## Запуск существующего серверного агента

`wshcm_run_agent` использует метод формы `TopElem.run_agent` и проверяет
`TopElem.obj.Object.IsRunning` у потока этого вызова для синхронного ожидания.
Метод в поставляемом `wtv_server_agent.xmd` переносит `wvars` в параметры
потока. Для конкретного запуска SDK обновляет объявленные значения в открытом
документе без Save. В `wtv_server_agent.xms` встречаются прямой вызов метода
формы и `tools.start_agent`. Второй маршрут может ставить запуск в очередь
на web-role. Текущий инструмент поддерживает standalone HCM.
[Datex start_agent](https://wshcm-docs.boristype.dev/news/monolith/6680802585513428903.html#start-agent)
[wshcmx/types, серверный агент](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/xml/server_agent/index.d.ts#L25)

Native проверка 2026-11-19 на Linux C-runtime 2025.2.1333 через SDK и
MCP stdio: sync вернул `ended`, асинхронный вызов вернул `accepted`.
При ожидании 100 мс MCP вернул `wait_timeout` через 106 мс, затем агент
записал маркер окончания. Маркеры подтвердили точные ID больше `2^53`,
Unicode, CRLF и апостроф в параметре. Необъявленный параметр отклонён до
запуска. XML агента совпал до и после вызовов. Тестовый агент, маркеры и
временные evaluator удалены.

## Чтение журналов

`api.logs` использует диапазоны того же физического источника, что и
`btc download`. На Linux HCM 2025.2.1333
[UrlToFilePath](https://wshcm-docs.boristype.dev/datex/common/5620276892448878846.html)
для `x-local://Logs/` дал `/WebsoftServer/Logs/`. Для SOAP
[LoadFileDataRange](https://wshcm-docs.boristype.dev/datex/common/7172076235998782836.html)
получает физический путь и позиции в байтах. См. также
[wshcmx/types, lib/core/index.d.ts](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts#L2029).
Kestrel использует `DownloadInfo` и `DownloadChunk`. Ветка с чтением
не выдаёт токен для записи и не загружает целый большой файл.

На одноразовой ноде вызовы `EnableLog` и `LogEvent` с отдельной категорией
создали файл с датой. CLI на обоих транспортах прочитал UTF-8 с кириллицей.
`--follow` показал каждую добавленную метку один раз. Повторное чтение
через MCP с предыдущей позиции вернуло ту же строку. После SIGINT временных
модулей не осталось.

На той же Linux-ноде одна из меток `LogEvent` отсутствовала через 13 мс
и была прочитана через 327 мс от начала вызова. Это наблюдение отдельного
запуска, а не гарантированная задержка. Для длительного наблюдения
`api.logs.follow(input, signal)` хранит в памяти до 32 байт перед позицией.
Проверка попадает в тот же диапазон 64 КиБ. Совпадающий фрагмент не
доказывает тождество файлов. У обычного `read` такой истории нет.

[Нативная проверка](../../packages/mcp-server/test/e2e/logs.mjs) запускается
через `node --test packages/mcp-server/test/e2e/logs.mjs` с переменными
`WSHCM_E2E_CONTAINER`, `WSHCM_E2E_USERNAME`, `WSHCM_E2E_PASSWORD` на отдельном
Linux-стенде с уже установленным Kestrel. На SOAP и Kestrel проверены
символическая ссылка, длинная строка UTF-8, скрытие синтетического заголовка,
уменьшение и замена файла прежнего размера. Переход даты воспроизведён
созданием следующего файла вручную. Системное время не менялось.

## Связь с отдельным запуском агента

В `wtv/wtv_server_agent.xmd` на standalone Linux HCM 2025.2.1333
`run_agent` создаёт `Thread`. После запуска SDK считывает
`agent.obj.Object.UniqueThreadId`. При отсутствии свойства квитанция сохраняется
без поля `threadId`. Поколение Kestrel v3 поставляет тот же скрипт, что и
SDK для SOAP. Загрузчик прежний.

[Thread](https://wshcm-docs.boristype.dev/datex/common/5620203358492510992.html#thread)
и [Thread.IsRunning](https://wshcm-docs.boristype.dev/datex/common/5620276892448878651.html#thread-isrunning)
описывают состояние потока. В проверенном [lib/core/index.d.ts](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts)
нет описания `UniqueThreadId`. Его связь с запуском подтверждена по поставляемой форме и в C-runtime.

[Приёмка MCP](../../packages/mcp-server/test/e2e/agent-logs.mjs) использует те же
условия и переменные окружения, что и проверка журналов. Запускать отдельно
на одноразовом стенде. Тест создаёт агента с ручным запуском и уникальным кодом,
передаёт новый `runId` в объявленном параметре, читает метку из отдельной
категории и удаляет тестовые документы и журналы. Стандартные журналы HCM
сохраняют сведения о пробах.

- При обычном выполнении и при `throw` получен `ended`. Метки с `ActiveThread.UniqueThreadId` подтвердили разные исходы.
- Во время `wait_timeout` наблюдались `status=1` и точный `UniqueId` в `ag_info_<agentId>`. Агент дописал метку после возврата. В отдельной пробе запись исчезла после завершения потока. Данные привязаны к ID агента и не служат историей отдельных запусков.
- В режиме `async` получен `accepted`. Во всех четырёх случаях на обоих транспортах идентификаторы в квитанциях и метках совпали. Уникальность между нодами и перезапусками не проверялась.

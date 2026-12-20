# Область действия кешей HCM

Проверено на двух Linux HCM 2025.2.1333 (.NET 9, BorisScript C-runtime) с общей PostgreSQL и независимыми файлами. Это два отдельных процесса без балансировщика. Наличие серверного метода или отсутствие исключения не подтверждает сброс. Для `WshcmApi.cache` проверяем состояние после действия. В текущем SDK операции кеша доступны только по маршруту `cache` в Kestrel. [CacheEndpoint](../../packages/dotnet/probes/HttpMapping/Cli/CacheEndpoint.cs) вызывает `BtCache` из серверного `objects.bs`. [Исходник](../../packages/ws-client/resources/cache.bs) участвует в сборке этой библиотеки. В npm он отдельно не поставляется.

## WTLP и main

[Сценарий #101](../../skills/websoft-hcm-lpe/references/wtlp-main.md) отделяет принадлежность ребёнка стеку, сохранённую сборку и кеш провайдера. `wtv/wtv_tools_lp.xml`, строки 1600–1635, хранит HTML в `object_data` по `object_id`, `sec_object_id`, `data_str`. Ключ `tcache` строится штатной функцией по ID режима, сайту и локали. `wtv/wtv_tools_web.xml`, строки 1205–1266, применяет эту ветку только при `main`, `use_lpapi()` и `use_fcache`. `view_doc_page.html` использует контекст запроса для `fcache=1`. SDK возвращает относительный путь для простых кодов. Автоматический переход мог бы сохранить страницу с другим сайтом или языком.

`tools_lp.clear_template_cache` (3298) удаляет документы целого дизайна или все записи fcache при отсутствии ID. `refresh_web_template_cache` (1302) меняет флаги OWT дизайна. `tools_web.drop_active_web_templates` (4427) затрагивает общий набор активных шаблонов. Ни один из этих методов не вызывается. Сверяем только записи `fcache` заданного режима и действуем на один отличающийся ключ. При провайдере без `UNI_CAP_USER_CACHE` отказываем до вызова `remove_user_data` из-за возможного удаления документа. Область провайдера в других конфигурациях требует отдельной проверки.

Запуск `packages/ws-client/test/e2e/page-tree.mjs` с `WSHCM_PEER` подтвердил пропуск вставленного ребёнка на B после `fcache=1` на A. Сайт, язык и ID сохранённой записи совпали. После удаления ключа на B обычный URL с отложенным POST показал ребёнка. Результат воспроизведён в обратную сторону при удалении блока. В исходной проверке были охвачены Kestrel и SOAP, отказ с чужим ID, повтор без изменений и неизменность кеша A. Сигнатуры сверены с [tools_lp](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/tools_lp/index.d.ts#L25) и [tools_web](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/tools_web/index.d.ts#L1428).

## Документ и каталог

[FetchDoc](https://wshcm-docs.boristype.dev/datex/common/5620250451197911789.html#fetchdoc) заполняет кеш, [GetOptCachedDoc](https://wshcm-docs.boristype.dev/datex/common/7172076235998782862.html#%D1%81%D0%B8%D0%BD%D1%82%D0%B0%D0%BA%D1%81%D0%B8%D1%81) проверяет присутствие. У [ReplaceCachedDoc](https://wshcm-docs.boristype.dev/datex/common/7172076235998782863.html#replacecacheddoc) в [lib/core/index.d.ts](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts#L2744) пропущены аргументы. Два аргумента подтверждены `wtv/wtv_tools.xml` (19071–19087) и вызовом на стенде. Замена затрагивает кеш по URL из ID, не удерживаемые ранее ссылки. Проверяются ID, форма, тип, [IsChanged](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/xmldocument/index.d.ts#L46) и повторное чтение. Нет атомарной защиты от конкурентного изменения после проверки.

`packages/ws-client/test/e2e/document-cache.mjs` загрузил свежий `cost_center` через FetchDoc на обеих нодах. После Save `OpenDoc` и каталог уже содержали новое имя, обе кешированные копии оставались старыми. [DropXQueryCache](https://wshcm-docs.boristype.dev/datex/common/5620276905286592604.html#dropxquerycache) с URL документа ничего в этом наблюдении не изменил. Документация называет функцию экспериментальной, [декларация](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts#L4514) допускает URL. Устаревший каталог не воспроизведён. Действие для каталога не публикуем. Обновление кеша документа подтвердилось отдельно на каждой ноде. `SetChanged(true)` заблокировал замену до сброса тестового флага.

## Повторная проверка после отключения SOAP для кеша

2026-12-20 на двух отдельных Linux HCM 2025.2.1333 с C-runtime и общей PostgreSQL 16
установили через CLI один комплект Kestrel с регистрацией `hot`
(`transportId` `d291255cf0c385097e9223b904e8adbfe9f8d5d383894c00ada173769fba5d4d`).
После сборки SDK запустили через Node.js с `WSHCM_HOST`, `WSHCM_PEER` и учётными
данными стенда два сценария в режиме `transportInstall: "manual"`.

- [page-tree.mjs](../../packages/ws-client/test/e2e/page-tree.mjs) подтвердил, что после
  вставки и удаления блока достаточно удалить один отличающийся ключ на B.
  Обычный URL показал ожидаемый результат, состояние кеша на A сохранилось.
- [document-cache.mjs](../../packages/ws-client/test/e2e/document-cache.mjs) подтвердил
  отказ при несохранённых изменениях и обновление документа по одной ноде.
  После обновления на A копия на B оставалась старой до отдельного вызова.

При сверке обоих кешей без изменения ответы CLI и MCP по stdio совпали.
Временный стенд и его тома удалены. Windows и работу через балансировщик не проверяли.

## Формы и библиотеки

На уникальных URL в `wt` загрузили свою форму XMD с полем `first` через `FetchForm` и JS с функцией, возвращающей 1, через [OpenCodeLib](https://wshcm-docs.boristype.dev/datex/common/5620276905286592593.html). Заменили содержимое файлом с полем `second` и функцией, возвращающей 2. Чтение байтов видело новую JS, повторные вызовы до и после `DropFormsCache` с маской уникального имени давали `first` и 1. Временные файлы удалены. `wtv/wtv_tools.xml` (24466–24505) использует ту же операцию для библиотек JS. Старая [справка API](https://wshcm-docs.boristype.dev/datex/common/5620276905286592630.html#dropformscache) и [декларация](https://github.com/wshcmx/types/blob/1d76d40c87ad6a9c249bd16f1bfea035dd815940/lib/core/index.d.ts#L2569) не учитывают [отключение с 2025.2.1265](https://wshcm-docs.boristype.dev/news/monolith/7208306543165306269.html). Подтверждённого точечного сброса XMD и JS здесь нет. Результат не распространяется на сборки .NET и прочие типы модулей.

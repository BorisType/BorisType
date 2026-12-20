# C# библиотеки и граница WebSoft HCM

Установка — [пользовательский гайд](../../docs/guides/dotnet.md), команды и
workspace layout — [package README](../../packages/dotnet/README.md).
Здесь находятся текущие основания решений; датированные results не становятся
acceptance новой ревизии после переноса Markdown.

- [Workspace/metadata/packaging](workspace.md): независимые проекты и версии,
  SDK, target framework, CLR ноды и проверка комплекта в CI.
- [Путь файлового запроса](bridge.md): Kestrel, resolver, Datex callback crash
  с неизвестной причиной, зависимости и пределы hot loading.
- [Bounded search](search.md): glob/UTF-8/limits/partial coverage, порядок subset,
  cooperative deadline и альтернатива grep/BS traversal.
- [Files/read grants](files-and-read-grants.md): BOM/bytes/UTF-16 ranges,
  explicit acknowledgement chain, consume/invalidate, rename и внешняя CAS гонка.
- [Platform paths/storage](../platform/paths-and-storage.md): почему physical
  System.IO и logical URL/blob не равнозначны.
- [Датированные исследования и native results](../research/dotnet/README.md).
- [Websoft.Code и варианты OmniCode](../research/ws-client-runtime/websoft-code.md):
  поставляемый backend редактора/консоли, его side effects и отличие от provisioning.

В поставке исходники `BorisType.FileSystem` компилируются в сборку транспорта.
Отдельный проект остаётся для тестов и разработки. [Установщик Kestrel](managed-runtime.md)
описывает доставку и проверку поколения. Ранние результаты с отдельной DLL
относятся к исторической реализации через SOAP.

Managed tests проверяют actual temporary files, pack tests — сборку установщика,
Windows/Ubuntu CI — эти managed проверки. Windows **HCM** этим не аттестован.
Native evidence относится к Linux HCM 2025.2.1333/CLR 9.0.11; probes требуют
отдельного установленного runtime и не запускаются автоматически. Команды
ручного smoke и известный crash — в [probes README](../../packages/dotnet/probes/README.md).

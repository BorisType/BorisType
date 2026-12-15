---
layout: home

hero:
  name: BorisType
  text: Инструменты для WebSoft HCM
  tagline: MCP, CLI, библиотеки .NET, agent skills и компилятор из TypeScript в BorisScript
  actions:
    - theme: brand
      text: Подключить MCP
      link: /guides/mcp-server
    - theme: alt
      text: Установить skills
      link: /guides/agent-skills
    - theme: alt
      text: О проекте
      link: /guides/what-is-boristype

features:
  - title: MCP для работы с платформой
    details: Поиск и правка объектов, настройка полей, перенос ZIP между стендами, работа с файлами, запросы и запуск серверного кода.
    link: /reference/mcp/
    linkText: Все инструменты MCP
  - title: Команды btc
    details: Сборка и публикация проекта, работа с документами, файлами и пакетами HCM из терминала и скриптов.
    link: /reference/cli/
    linkText: Справочник CLI
  - title: Транспорт Kestrel
    details: Установка на ноде HCM, работа нескольких версий SDK и диагностика загрузчика.
    link: /guides/kestrel
    linkText: Подключить Kestrel
  - title: .NET библиотеки
    details: BorisType.FileSystem для физических файлов. Общий SDK автоматически доставляет DLL для девяти файловых инструментов MCP.
    link: /guides/dotnet
    linkText: Установка и совместимость
  - title: Agent skills
    details: Независимо устанавливаемые инструкции по WebSoft HCM, работе с MCP и веб-администратором.
    link: /guides/agent-skills
    linkText: Выбрать skill
  - title: Компилятор TypeScript → BorisScript
    details: Компилирует подмножество TypeScript в BorisScript. По умолчанию используется bare.
    link: /guides/getting-started
    linkText: Начать работу с компилятором
---

MCP, серверные команды CLI, DLL и skills можно использовать независимо от компилятора.
Файловые инструменты работают с физическими файлами. Для ресурсов в SQL-хранилище
содержимое по тому же URL может отличаться. См. [границы файловых операций](./guides/mcp-server#фаиловые-операции-и-ограничения).

Для компиляции используется `bare`. Перед использованием прочитайте [режимы](./reference/compile-modes)
и [ограничения](./reference/borisscript-constraints).

Разработка инструментов, причины решений и результаты исследований собраны во
[внутренней базе](https://github.com/BorisType/BorisType/blob/main/refs/README.md).

<style>
:root {
  --vp-home-hero-name-color: transparent;
  --vp-home-hero-name-background: -webkit-linear-gradient(120deg, #9169F5 30%, #B49BFA);
}

.dark {
  --vp-home-hero-name-background: -webkit-linear-gradient(120deg, #A582FA 30%, #9169F5);
}
</style>

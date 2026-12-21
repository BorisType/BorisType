---
name: boristype-cli
description: Use when working in a BorisType application project with the btc CLI to build TypeScript in bare mode, link packages, deploy to WebSoft HCM or operate on a stand from the shell.
---

# BorisType CLI

Проверь версию локального `@boristype/bt-cli`, команды проекта в `package.json`
и `btc <команда> --help`. В примерах `btc` — бинарник из зависимостей проекта.
Используй менеджер пакетов проекта, например `pnpm exec btc` или `npx btc`
при установленном CLI.

- Настройка проекта, `bare`, диагностика сборки, линковка и ZIP —
  [путь от исходника до поставки](references/build.md).
- Подключение, Kestrel, установка через SOAP, отправка на стенд, копирование страницы
  и проверка результата — [команды для HCM](references/stand.md).

Для локального наблюдения за изменениями используй `btc dev --no-push`.
Обычный `btc dev` уже при старте может опубликовать проект на HCM.
Сборка и линковка выполняются локально. Перед отправкой проверь целевой
сервер и состав всего `dist/`.

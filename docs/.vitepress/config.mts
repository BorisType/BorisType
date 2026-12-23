import { defineConfig } from "vitepress";

export default defineConfig({
  title: "BorisType",
  description: "Инструменты MCP, команды CLI, транспорт Kestrel, библиотеки .NET, skills и компилятор для WebSoft HCM",

  lang: "ru-RU",

  head: [["link", { rel: "icon", type: "image/svg+xml", href: "/logo.svg" }]],

  // Для GitHub Pages: /<repo-name>/
  // Поменять если деплоим на кастомный домен
  base: "/BorisType/",

  cleanUrls: true,
  lastUpdated: true,

  themeConfig: {
    logo: "/logo.svg",

    nav: [
      { text: "О проекте", link: "/guides/what-is-boristype" },
      {
        text: "MCP",
        items: [
          { text: "Подключение", link: "/guides/mcp-server" },
          { text: "Все инструменты", link: "/reference/mcp/" },
        ],
      },
      {
        text: "CLI",
        items: [
          { text: "Все команды btc", link: "/reference/cli/" },
          { text: "Работа со стендом", link: "/reference/hcm-cli" },
          { text: "XML объектов", link: "/guides/startup-objects" },
          { text: "Настраиваемые поля в XML", link: "/guides/custom-fields-xml" },
          { text: "Транспорт Kestrel", link: "/guides/kestrel" },
        ],
      },
      { text: ".NET", link: "/guides/dotnet" },
      { text: "Skills", link: "/guides/agent-skills" },
      { text: "Компилятор", link: "/guides/getting-started" },
      {
        text: "Разработчикам",
        link: "https://github.com/BorisType/BorisType/blob/main/refs/README.md",
      },
    ],

    sidebar: [
      {
        text: "Работа с WebSoft HCM",
        items: [
          { text: "Что такое BorisType?", link: "/guides/what-is-boristype" },
          { text: "Подключить MCP", link: "/guides/mcp-server" },
          { text: "Транспорт Kestrel", link: "/guides/kestrel" },
          { text: "Обновить BorisType на стенде", link: "/guides/upgrading" },
          { text: "BorisScript и XQuery в SDK", link: "/reference/ws-client-values" },
          { text: ".NET на сервере HCM", link: "/guides/dotnet" },
          { text: "Установить agent skills", link: "/guides/agent-skills" },
        ],
      },
      {
        text: "Инструменты MCP",
        items: [
          { text: "Все инструменты", link: "/reference/mcp/" },
          {
            text: "Стенд, запросы и выполнение кода",
            link: "/reference/mcp-execution",
            collapsed: true,
            items: [
              { text: "get_system_info", link: "/reference/mcp/wshcm_get_system_info" },
              { text: "runtime_status", link: "/reference/mcp/wshcm_runtime_status" },
              { text: "runtime_diagnostics", link: "/reference/mcp/wshcm_runtime_diagnostics" },
              { text: "xquery", link: "/reference/mcp/wshcm_xquery" },
              { text: "execute", link: "/reference/mcp/wshcm_execute" },
              { text: "run_agent", link: "/reference/mcp/wshcm_run_agent" },
              { text: "list_logs", link: "/reference/mcp/wshcm_list_logs" },
              { text: "read_log", link: "/reference/mcp/wshcm_read_log" },
              { text: "inspect_resource", link: "/reference/mcp/wshcm_inspect_resource" },
              { text: "page_cache", link: "/reference/mcp/wshcm_page_cache" },
              { text: "document_cache", link: "/reference/mcp/wshcm_document_cache" },
            ],
          },
          {
            text: "Каталоги, формы и документы",
            link: "/reference/mcp-objects",
            collapsed: true,
            items: [
              { text: "list_object_types", link: "/reference/mcp/wshcm_list_object_types" },
              { text: "list_object_data_types", link: "/reference/mcp/wshcm_list_object_data_types" },
              { text: "get_form", link: "/reference/mcp/wshcm_get_form" },
              { text: "get_object", link: "/reference/mcp/wshcm_get_object" },
              { text: "pull_object", link: "/reference/mcp/wshcm_pull_object" },
              { text: "diff_object", link: "/reference/mcp/wshcm_diff_object" },
              { text: "get_object_references", link: "/reference/mcp/wshcm_get_object_references" },
              { text: "get_object_usages", link: "/reference/mcp/wshcm_get_object_usages" },
              { text: "patch_object", link: "/reference/mcp/wshcm_patch_object" },
              { text: "copy_object", link: "/reference/mcp/wshcm_copy_object" },
              { text: "copy_page_type", link: "/reference/mcp/wshcm_copy_page_type" },
              { text: "get_page_tree", link: "/reference/mcp/wshcm_get_page_tree" },
              { text: "edit_page_tree", link: "/reference/mcp/wshcm_edit_page_tree" },
              { text: "save_object", link: "/reference/mcp/wshcm_save_object" },
              { text: "delete_object", link: "/reference/mcp/wshcm_delete_object" },
            ],
          },
          {
            text: "Настраиваемые поля и страницы",
            link: "/reference/mcp-custom-fields",
            collapsed: true,
            items: [
              { text: "get_custom_field_definitions", link: "/reference/mcp/wshcm_get_custom_field_definitions" },
              { text: "pull_custom_field_definitions", link: "/reference/mcp/wshcm_pull_custom_field_definitions" },
              { text: "patch_custom_field_definitions", link: "/reference/mcp/wshcm_patch_custom_field_definitions" },
            ],
          },
          {
            text: "Файлы и каталоги HCM",
            link: "/reference/mcp-files",
            collapsed: true,
            items: [
              { text: "list_directory", link: "/reference/mcp/wshcm_list_directory" },
              { text: "search_files", link: "/reference/mcp/wshcm_search_files" },
              { text: "get_file_info", link: "/reference/mcp/wshcm_get_file_info" },
              { text: "read_file", link: "/reference/mcp/wshcm_read_file" },
              { text: "edit_file", link: "/reference/mcp/wshcm_edit_file" },
              { text: "write_file", link: "/reference/mcp/wshcm_write_file" },
              { text: "create_directory", link: "/reference/mcp/wshcm_create_directory" },
              { text: "move_file", link: "/reference/mcp/wshcm_move_file" },
              { text: "delete_file", link: "/reference/mcp/wshcm_delete_file" },
            ],
          },
          {
            text: "Пакеты объектов и ZIP",
            link: "/reference/mcp-packages",
            collapsed: true,
            items: [
              { text: "list_package_schemas", link: "/reference/mcp/wshcm_list_package_schemas" },
              { text: "get_package_schema", link: "/reference/mcp/wshcm_get_package_schema" },
              { text: "save_package_schema", link: "/reference/mcp/wshcm_save_package_schema" },
              { text: "add_package_objects", link: "/reference/mcp/wshcm_add_package_objects" },
              { text: "remove_package_objects", link: "/reference/mcp/wshcm_remove_package_objects" },
              { text: "delete_package_schema", link: "/reference/mcp/wshcm_delete_package_schema" },
              { text: "export_package", link: "/reference/mcp/wshcm_export_package" },
              { text: "check_package_dependencies", link: "/reference/mcp/wshcm_check_package_dependencies" },
              { text: "inspect_package", link: "/reference/mcp/wshcm_inspect_package" },
              { text: "import_package", link: "/reference/mcp/wshcm_import_package" },
              { text: "get_package_operation", link: "/reference/mcp/wshcm_get_package_operation" },
            ],
          },
        ],
      },
      {
        text: "Команды CLI",
        items: [
          { text: "Все команды btc", link: "/reference/cli/" },
          { text: "Настройки подключения", link: "/reference/btconfig-properties" },
          { text: "Работа со стендом", link: "/reference/hcm-cli" },
          {
            text: "Стенд и транспорт",
            collapsed: true,
            items: [
              { text: "system info", link: "/reference/cli/system-info" },
              { text: "transport status", link: "/reference/cli/transport-status" },
              { text: "transport install", link: "/reference/cli/transport-install" },
              { text: "transport diagnostics", link: "/reference/cli/transport-diagnostics" },
              { text: "transport generations", link: "/reference/cli/transport-generations" },
              { text: "transport disable", link: "/reference/cli/transport-disable" },
              { text: "transport enable", link: "/reference/cli/transport-enable" },
              { text: "transport prune", link: "/reference/cli/transport-prune" },
            ],
          },
          {
            text: "Запросы и выполнение кода",
            collapsed: true,
            items: [
              { text: "xquery", link: "/reference/cli/xquery" },
              { text: "exec", link: "/reference/cli/exec" },
              { text: "agents run", link: "/reference/cli/agents-run" },
              { text: "logs list", link: "/reference/cli/logs-list" },
              { text: "logs tail", link: "/reference/cli/logs-tail" },
              { text: "logs search", link: "/reference/cli/logs-search" },
              { text: "resources inspect", link: "/reference/cli/resources-inspect" },
              { text: "cache page", link: "/reference/cli/cache-page" },
              { text: "cache document", link: "/reference/cli/cache-document" },
            ],
          },
          {
            text: "Документы и типы страниц",
            collapsed: true,
            items: [
              { text: "objects types", link: "/reference/cli/objects-types" },
              { text: "objects data-types", link: "/reference/cli/objects-data-types" },
              { text: "objects form", link: "/reference/cli/objects-form" },
              { text: "objects get", link: "/reference/cli/objects-get" },
              { text: "objects pull", link: "/reference/cli/objects-pull" },
              { text: "objects diff", link: "/reference/cli/objects-diff" },
              { text: "objects references", link: "/reference/cli/objects-references" },
              { text: "objects usages", link: "/reference/cli/objects-usages" },
              { text: "objects patch", link: "/reference/cli/objects-patch" },
              { text: "objects create", link: "/reference/cli/objects-create" },
              { text: "objects replace", link: "/reference/cli/objects-replace" },
              { text: "objects apply", link: "/reference/cli/objects-apply" },
              { text: "objects copy", link: "/reference/cli/objects-copy" },
              { text: "objects trash", link: "/reference/cli/objects-trash" },
              { text: "page-types copy", link: "/reference/cli/page-types-copy" },
              { text: "page-types tree", link: "/reference/cli/page-types-tree" },
              { text: "page-types edit", link: "/reference/cli/page-types-edit" },
            ],
          },
          {
            text: "Поля и страницы",
            collapsed: true,
            items: [
              { text: "custom-fields list", link: "/reference/cli/custom-fields-list" },
              { text: "custom-fields get", link: "/reference/cli/custom-fields-get" },
              { text: "custom-fields pull", link: "/reference/cli/custom-fields-pull" },
              { text: "custom-fields apply", link: "/reference/cli/custom-fields-apply" },
              { text: "custom-fields patch", link: "/reference/cli/custom-fields-patch" },
            ],
          },
          {
            text: "Файлы на сервере",
            collapsed: true,
            items: [
              { text: "files list", link: "/reference/cli/files-list" },
              { text: "files search", link: "/reference/cli/files-search" },
              { text: "files info", link: "/reference/cli/files-info" },
              { text: "files read", link: "/reference/cli/files-read" },
              { text: "files edit", link: "/reference/cli/files-edit" },
              { text: "files write", link: "/reference/cli/files-write" },
              { text: "files mkdir", link: "/reference/cli/files-mkdir" },
              { text: "files move", link: "/reference/cli/files-move" },
              { text: "files delete", link: "/reference/cli/files-delete" },
              { text: "upload", link: "/reference/cli/upload" },
              { text: "download", link: "/reference/cli/download" },
            ],
          },
          {
            text: "Перенос пакетов",
            collapsed: true,
            items: [
              { text: "packages export", link: "/reference/cli/packages-export" },
              { text: "packages check", link: "/reference/cli/packages-check" },
              { text: "packages inspect", link: "/reference/cli/packages-inspect" },
              { text: "packages import", link: "/reference/cli/packages-import" },
              { text: "packages status", link: "/reference/cli/packages-status" },
            ],
          },
          {
            text: "Проект и поставка кода",
            collapsed: true,
            items: [
              { text: "init", link: "/reference/cli/init" },
              { text: "build", link: "/reference/cli/build" },
              { text: "link", link: "/reference/cli/link" },
              { text: "artifact", link: "/reference/cli/artifact" },
              { text: "dev", link: "/reference/cli/dev" },
              { text: "push", link: "/reference/cli/push" },
            ],
          },
        ],
      },
      {
        text: "Компиляция и поставка кода",
        items: [
          { text: "Начало работы", link: "/guides/getting-started" },
          { text: "Режимы и статус поддержки", link: "/reference/compile-modes" },
          { text: "Ограничения BorisType и JS/C runtime", link: "/reference/borisscript-constraints" },
          { text: "Линковка", link: "/guides/linking" },
          { text: "Dev Mode", link: "/guides/dev-mode" },
          { text: "Push & Deploy", link: "/guides/push-deploy" },
          { text: "Служебные объекты при запуске", link: "/guides/startup-objects" },
          { text: "Настраиваемые поля в XML", link: "/guides/custom-fields-xml" },
          { text: "Тестирование", link: "/guides/testing" },
        ],
      },
      {
        text: "Справочник компилятора",
        items: [
          { text: "btconfig.json", link: "/reference/btconfig" },
          { text: "Типы пакетов", link: "/reference/package-types" },
          { text: "Команда artifact", link: "/reference/artifact-command" },
        ],
      },
    ],

    socialLinks: [{ icon: "github", link: "https://github.com/BorisType/BorisType" }],

    search: {
      provider: "local",
    },

    editLink: {
      pattern: "https://github.com/BorisType/BorisType/edit/main/docs/:path",
      text: "Редактировать на GitHub",
    },

    lastUpdated: {
      text: "Обновлено",
    },

    outline: {
      label: "На этой странице",
    },

    docFooter: {
      prev: "Предыдущая",
      next: "Следующая",
    },

    darkModeSwitchLabel: "Тема",
    sidebarMenuLabel: "Меню",
    returnToTopLabel: "Наверх",

    // BorisType theme colors
    // "#9169F5" #A582FA #B49BFA #232332
  },
});

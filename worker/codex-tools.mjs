// Демо: Сопоставляет видимые в Terminal Hub файловые инструменты с действиями локального MCP.
const pathArg = {
  type: "string",
  minLength: 1,
  maxLength: 240,
  description: "Относительный путь в Documents/Terminal Hub Workspace выбранного ноутбука.",
};
export const codexTools = {
  codex_list_files: {
    tool: "list_files",
    description: "Содержимое рабочей папки Codex.",
    props: { path: pathArg },
    required: [],
    readOnly: true,
  },
  codex_file_info: {
    tool: "file_info",
    description: "Метаданные файла или каталога.",
    props: { path: pathArg },
    readOnly: true,
  },
  codex_search_files: {
    tool: "search_files",
    description: "Поиск Codex по имени файла.",
    props: { query: { type: "string", minLength: 1, maxLength: 128 } },
    readOnly: true,
  },
  codex_read_file: {
    tool: "read_file",
    description: "Прочитать UTF-8 файл до 64 КиБ.",
    props: { path: pathArg },
    readOnly: true,
  },
  codex_view_image: {
    tool: "view_image",
    description: "Просмотреть PNG или JPEG до 750 КиБ.",
    props: { path: pathArg },
    readOnly: true,
  },
  codex_create_directory: {
    tool: "create_directory",
    description: "Создать подкаталог рабочей папки.",
    props: { path: pathArg },
  },
  codex_write_file: {
    tool: "write_file",
    description: "Записать текст UTF-8 в файл рабочей папки.",
    props: { path: pathArg, content: { type: "string", maxLength: 1800 } },
  },
  codex_apply_patch: {
    tool: "apply_patch",
    description: "Применить патч Codex к одному файлу (Add File или Update File).",
    props: { patch: { type: "string", minLength: 1, maxLength: 1800 } },
  },
};

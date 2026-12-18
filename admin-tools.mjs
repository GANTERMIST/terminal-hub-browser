// Демо: Описывает административные инструменты Windows: их названия, назначение и параметры. Само исполнение находится в agent/admin.mjs.
// Shared contract for the Worker and the Windows MCP server.
export const CHUNK_BYTES = 256 * 1024;
export const BASE64_LIMIT = 4 * Math.ceil(CHUNK_BYTES / 3);
export const FILE_LIMIT = 512 * 1024 * 1024;
export const REQUEST_LIMIT = BASE64_LIMIT + 4096;
export const DEFAULT_TIMEOUT = 15_000;
export const MAX_TIMEOUT = 600_000;
export const ADMIN_PROTOCOL = 1;

// Демо: На вход получает «maxLength», «pattern». Ответ передаётся туда, откуда вызвали функцию.
const string = (maxLength, pattern) => ({ type: "string", minLength: 1, maxLength, ...(pattern && { pattern }) });
// Демо: На вход получает «minimum», «maximum». Ответ передаётся туда, откуда вызвали функцию.
const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const path = string(2048);
const id = string(36, "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$");
const offset = integer(0, FILE_LIMIT);
const hash = string(64, "^[a-f0-9]{64}$");

export const adminTools = {
  powershell_run: {
    description: "Выполнить скрипт Windows PowerShell с подтверждением на ноутбуке. Для длительных запусков используйте job_submit и job_status.",
    properties: { script: string(4000), cwd: path, timeout_ms: integer(100, MAX_TIMEOUT) },
    required: ["script"],
  },
  process_start: {
    description: "Запустить EXE по абсолютному пути с подтверждением на ноутбуке. Возвращает PID и process_id для остановки.",
    properties: { executable: path, arguments: { type: "array", minItems: 0, maxItems: 24, items: { ...string(512), minLength: 0 } }, cwd: path },
    required: ["executable"],
  },
  process_stop: {
    description: "Остановить процесс, запущенный через process_start в текущем сеансе агента. Требует подтверждения на ноутбуке.",
    properties: { process_id: id }, required: ["process_id"],
  },
  start_process: {
    description: "Открыть интерактивную сессию PowerShell, CMD, Python, Node.js или WSL. Каждый запуск отдельно проходит местное подтверждение.",
    properties: { shell: { type: "string", enum: ["powershell", "cmd", "python", "node", "wsl"] }, cwd: path },
    required: ["shell"],
  },
  read_process_output: {
    description: "Читать вывод интерактивной сессии с позиции offset. Вывод ограничен буфером и может сообщить, если старые данные уже вытеснены.",
    properties: { session_id: id, offset: integer(0, Number.MAX_SAFE_INTEGER), wait_ms: integer(0, 25000) },
    required: ["session_id", "offset"], readOnly: true,
  },
  interact_with_process: {
    description: "Передать текст работающей интерактивной сессии. Каждый ввод отдельно проходит местное подтверждение.",
    properties: { session_id: id, input: string(4096) },
    required: ["session_id", "input"],
  },
  list_sessions: {
    description: "Показать открытые и завершённые интерактивные сессии агента.",
    properties: {}, required: [], readOnly: true,
  },
  terminate_process: {
    description: "Остановить процесс интерактивной сессии. Требует отдельного местного подтверждения.",
    properties: { session_id: id }, required: ["session_id"],
  },
  directory_list: {
    description: "Показать содержимое каталога по абсолютному пути Windows с подтверждением на ноутбуке.",
    properties: { path, offset: integer(0, 1_000_000), limit: integer(1, 250) },
    required: ["path"], readOnly: true,
  },
  file_open: {
    description: "Открыть двоичную передачу по абсолютному пути с подтверждением на ноутбуке. Для write обязательны size и sha256. Запись создаёт новый файл.",
    properties: { path, mode: { ...string(5), enum: ["read", "write"] }, size: offset, sha256: hash, transfer_id: id },
    required: ["path", "mode"],
  },
  file_read_chunk: {
    description: "Прочитать блок открытого файла, начиная с байтового offset. Возвращает base64, следующий offset и признак конца файла.",
    properties: { transfer_id: id, offset, length: integer(1, CHUNK_BYTES) },
    required: ["transfer_id", "offset"], readOnly: true,
  },
  file_write_chunk: {
    description: "Добавить блок base64 в открытый файл. Передайте полученный next_offset в следующий вызов. Повтор последнего такого же блока безопасен.",
    properties: { transfer_id: id, offset, data_base64: string(BASE64_LIMIT, "^[A-Za-z0-9+/=]+$") },
    required: ["transfer_id", "offset", "data_base64"],
  },
  file_commit: {
    description: "Проверить размер и SHA-256 и опубликовать записанный файл. Существующий файл не заменяется.",
    properties: { transfer_id: id }, required: ["transfer_id"],
  },
  file_close: {
    description: "Закрыть чтение или отменить незавершённую запись.",
    properties: { transfer_id: id }, required: ["transfer_id"],
  },
};

// Демо: На вход получает «schema», «value», «field». Для работы обращается к «Number.isInteger», «invalid», «test».
export function validateValue(schema, value, field) {
  // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Error».
  const invalid = () => { throw Error("Invalid " + field); };
  switch (schema.type) {
    case "integer":
      if (!Number.isInteger(value) || value < schema.minimum || value > schema.maximum) invalid();
      break;
    case "string":
      if (typeof value !== "string" || value.length < (schema.minLength ?? 0)
        || value.length > (schema.maxLength ?? 100)
        || (schema.enum && !schema.enum.includes(value))
        || (schema.pattern && !(new RegExp(schema.pattern)).test(value))) invalid();
      break;
    case "array":
      if (!Array.isArray(value) || value.length < schema.minItems || value.length > schema.maxItems) invalid();
      for (const entry of value) validateValue(schema.items, entry, field);
      break;
    case "object":
      if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
      break;
    default:
      invalid();
  }
}


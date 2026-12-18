// Демо: Общие служебные функции агента, в том числе упаковка локального текста в формат ответа MCP.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const childVariables =
  /^(path|systemroot|windir|temp|tmp|userprofile|localappdata|appdata|programfiles|username|systemdrive|homedrive|homepath|home)$/i;

// Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «Object.fromEntries», «Object.entries». Ответ передаётся туда, откуда вызвали функцию.
export function restrictedEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => childVariables.test(name)));
}

// Демо: Упаковывает обычный текст в стандартный ответ инструмента MCP.
export function textResult(text) {
  return { content: [{ type: "text", text }] };
}

// Демо: На вход получает «value». Для работы обращается к «digest», «update», «createHash». Ответ передаётся туда, откуда вызвали функцию.
export function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

// Демо: На вход получает «path», «expected». Для работы обращается к «digest», «readFile», «Error».
export async function verifyHash(path, expected) {
  if (digest(await readFile(path)) !== expected) {
    throw new Error("Local consent component changed; action blocked.");
  }
}

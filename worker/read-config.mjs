// Демо: Вспомогательное чтение конфигурации для окружения Worker.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Демо: Читает конфигурацию с комментариями, не трогая текст внутри кавычек.
export function parseConfig(text) {
    // Keep quoted strings intact when stripping JSONC comments and trailing commas.
    const stringOrComment=/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;
    const clean=text.replace(stringOrComment,m=>m[0]==='"'?m:" ");
    return JSON.parse(clean.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g,m=>m===","?"":m));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = parseConfig(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, ""));
  console.log(JSON.stringify({ account_id: config.account_id, kv_namespaces: config.kv_namespaces }));
}

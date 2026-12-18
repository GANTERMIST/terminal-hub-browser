// Демо: MCP — правила разговора между чатом и сервером инструментов.
// Демо: Через этот файл клиент узнаёт, какие инструменты есть, и говорит, какой из них вызвать.
import { json } from "./http.mjs";
import { execute, toolError } from "./commands.mjs";
import { visible } from "../policy.mjs";
import { tools } from "./tool-catalog.mjs";
import { REQUEST_LIMIT } from "../admin-tools.mjs";
import project from "../agent/project.json" with { type: "json" };

export const mcpHandler = {
  // Демо: OAuth-провайдер уже проверил токен доступа и передал контекст этого запроса.
  async fetch(req, env, ctx) {
    if (ctx.props?.userId !== "owner") return json({ error: "forbidden" }, 403);
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (Number(req.headers.get("content-length") ?? 0) > REQUEST_LIMIT)
      return json({ error: "too large" }, 413);
    let body;
    try {
      const t = await req.text();
      if (t.length > REQUEST_LIMIT) return json({ error: "too large" }, 413);
      body = JSON.parse(t);
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    if (!body || Array.isArray(body) || body.jsonrpc !== "2.0")
      return json(
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } },
        400,
      );
    const id = body.id;
    if (id === undefined) return new Response(null, { status: 202 });
    let result;
    // Демо: Смотрим, чего хочет клиент: начать работу, узнать список инструментов или вызвать один из них.
    // Демо: В ответе возвращаем тот же номер запроса, чтобы клиент не перепутал ответы.
    switch (body.method) {
      case "initialize":
        result = {
          protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25"].includes(
            body.params?.protocolVersion,
          )
            ? body.params.protocolVersion
            : "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "Terminal Hub", version: project.version + "." + project.build },
          instructions:
            "Сначала используй подходящую встроенную диагностику. Для проверки приложения используй app_check. " +
            "Каждый PowerShell требует внимания владельца. Объединяй связанные проверки только для чтения в один запрос на одном устройстве. " +
            "Не собирай лишние данные. Запуск программ и изменения запрашивай отдельно. Не повторяй отклонённое действие. " +
            "For long actions use job_submit then job_status. Do not retry a timed out action automatically.",
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: tools.filter((item) => visible(item.name)) };
        break;
      // Демо: Берём имя инструмента и данные из запроса клиента.
      // Демо: Передаём их диспетчеру: он решает, нужно ли отправлять работу на ноутбук.
      case "tools/call":
        try {
          result = await execute(env, body.params?.name, body.params?.arguments ?? {});
        } catch (e) {
          result = toolError(e);
        }
        break;
      default:
        return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    }
    return json({ jsonrpc: "2.0", id, result });
  },
};

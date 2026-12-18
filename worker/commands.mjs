// Демо: Этот файл — диспетчер. Он решает, можно ли ответить в облаке или нужно поручить работу ноутбуку.
// Демо: Если нужен ноутбук, сохраняет задание и выбирает, ждать ли результат прямо сейчас.
import { appCheckArgs } from "./app-check.mjs";
import { hub } from "./http.mjs";
import { devices, normalize } from "../devices.mjs";
import { validate } from "./tool-catalog.mjs";
import { transfer } from "./transfer.mjs";
import { policy, visible, toolAllowed, localAllowed } from "../policy.mjs";
import { codexTools } from "./codex-tools.mjs";
import project from "../agent/project.json" with { type: "json" };

// Демо: На вход получает «value». Ответ передаётся туда, откуда вызвали функцию.
const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
// Демо: Получаем имя инструмента и его данные. Подготавливаем задание именно для выбранного компьютера.
async function submit(env, name, args) {
  if (name === "app_check") {
    if (!visible(name)) throw Error("Tool disabled");
    validate(name, args);
    args = { device: args.device, ...appCheckArgs(args) };
    name = "powershell_run";
  }
  validate(name, args);
  let target = normalize(args.device);
  if (!toolAllowed(name, args)) {
    const profiles = policy.deviceLocalTools;
    if (name !== "call_local_mcp" || !policy.actions.includes(name) || !profiles)
      throw Error("Tool denied by policy");
    // Сохраняем выбранное устройство до постановки в очередь, даже если изменится список онлайн.
    if (!target) {
      const online = (await hub(env).list()).filter(({ online }) => online);
      if (online.length !== 1) throw Error("Select one online device explicitly");
      target = online[0].device;
    }
    if (!Object.hasOwn(profiles, target) || !localAllowed(args.source, args.tool, args.args, profiles[target]))
      throw Error("Tool denied by policy");
  }
  const { device, ...params } = args;
  if (target && !devices.includes(target)) throw Error("Unknown device");
  const h = hub(env);
  const spec = Object.hasOwn(codexTools, name) ? codexTools[name] : undefined;
  const catalog = name === "codex_tools";
  // Демо: Отдельно различаем получение списка локальных инструментов и вызов конкретного инструмента.
  const jobName = catalog ? "list_local_mcp" : spec ? "call_local_mcp" : name;
  const jobArgs = spec ? { source: "codex", tool: spec.tool, args: params } : params;
  // Демо: Компьютер и инструмент уже выбраны. Сохраняем задание для этого компьютера.
  // Демо: Очередь возвращает уникальный номер, по которому потом найдём результат.
  const id = await h.queue(target, jobName, jobArgs);
  return { h, id, catalog };
}
// Демо: На вход получает «env», «name», «args». Для работы обращается к «visible», «Error», «text». Ответ передаётся туда, откуда вызвали функцию.
export async function execute(env, name, args) {
  if (!visible(name)) throw Error("Tool disabled");
  if (name === "file_transfer")
    return text(
      await transfer(args, async (tool, params) => {
        const result = await execute(env, tool, params);
        if (result.isError) throw Error("Transfer failed at " + tool);
        return JSON.parse(result.content[0].text);
      }),
    );
  if (name === "list_devices" || name === "agent_status") return text(await hub(env).list());
  // Демо: Долгую команду можно отправить и не держать запрос открытым.
  // Демо: Клиент сразу получит номер задания, а результат проверит отдельно через job_status.
  if (name === "job_submit") {
    if (
      !args ||
      Array.isArray(args) ||
      Object.keys(args).length !== 2 ||
      typeof args.tool !== "string" ||
      args.tool === "codex_tools" ||
      !args.args ||
      typeof args.args !== "object" ||
      Array.isArray(args.args)
    )
      throw Error("Invalid job arguments");
    const { id } = await submit(env, args.tool, args.args);
    return text({ job_id: id, state: "queued" });
  }
  if (name === "job_output" || name === "job_status" || name === "job_cancel") {
    if (
      !args ||
      Object.keys(args).length !== 1 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.job_id ?? "")
    )
      throw Error("Invalid job_id");
    const h = hub(env);
    if (name === "job_output") return text(await h.output(args.job_id));
    if (name === "job_cancel")
      return text({ job_id: args.job_id, cancelled: await h.cancel(args.job_id) });
    const row = await h.status(args.job_id);
    if (!row) return text({ job_id: args.job_id, state: "not_found" });
    const { result, id, ...meta } = row;
    return { content: [...text({ job_id: id, ...meta }).content, ...(result?.content ?? [])] };
  }
  const { h, id, catalog } = await submit(env, name, args);
  try {
    // Демо: При обычном вызове ждём готовый ответ прямо в этом запросе.
    // Демо: Если срок ожидания вышел, проверяем последнее состояние задания по номеру, а не запускаем новую команду.
    const waited = await h.waitResult(id);
    const current = waited ? null : await h.status(id);
    const r = waited ?? current?.result;
    if (r && catalog && !r.isError) {
      const entries = JSON.parse(r.content[0].text).codex;
      if (!Array.isArray(entries)) throw Error("Каталог Codex недоступен на устройстве.");
      const installed = new Set(entries.map((entry) => entry.name));
      const names = Object.entries(codexTools)
        .filter(([, spec]) => installed.has(spec.tool) && policy.localTools.codex?.includes(spec.tool))
        .map(([name]) => name);
      return { content: [{ type: "text", text: JSON.stringify(names) }] };
    }
    if (r) return r;
    const state = current?.state;
    if (state === 'uncertain') throw Error(`Command outcome uncertain. Do not retry. Check job_status with job_id=${id}`);
    if (state === 'cancelled' || state === 'expired')
      throw Error(`Command ${state} before execution. Check job_status with job_id=${id}`);
    throw Error(
      "Device did not return within " +
        project.timing.waitMs / 1000 +
        " seconds; command not retried. Check job_status with job_id=" +
        id,
    );
  } catch (e) {
    await h.cancel(id);
    throw e;
  }
}
// Демо: На вход получает «e». Ответ передаётся туда, откуда вызвали функцию.
export const toolError = (e) => ({
  isError: true,
  content: [{ type: "text", text: String(e.message ?? e).slice(0, 500) }],
});

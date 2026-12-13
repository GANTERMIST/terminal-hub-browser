import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { policy, toolAllowed } from "../policy.mjs";
import { restrictedEnvironment, textResult } from "./runtime.mjs";
import { DEFAULT_TIMEOUT } from "../admin-tools.mjs";
import { build, category, eventName } from "./monitor.mjs";

export function createJobRunner(post) {
  const diagnostics = new Set(policy.diagnostics);
  let client;

  async function execute({ id, tool, args }) {
    if (!toolAllowed(tool, args) || !args || typeof args !== "object" || Array.isArray(args))
      throw new Error("Unknown tool");

    try {
      if (!client) {
        client = new Client({ name: "terminal-hub-agent", version: build });
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
            env: restrictedEnvironment(),
            stderr: "ignore",
          }),
        );
      }
      let timeout = 45_000;
      if (tool === "call_local_mcp") timeout = (args.timeout_ms ?? 3_600_000) + 60_000;
      if (tool === "powershell_run") timeout = (args.timeout_ms ?? DEFAULT_TIMEOUT) + 45_000;
      return await client.callTool(
        {
          name: tool,
          arguments: diagnostics.has(tool) ? args : { ...args, device: "local" },
        },
        undefined,
        {
          timeout,
          ...(tool === "powershell_run"
            ? {
                onprogress: ({ message }) => {
                  if (typeof message === "string")
                    void post("/agent/progress", { id, preview: message.slice(-2048) }).catch(() => {});
                },
              }
            : {}),
        },
      );
    } catch (error) {
      await client?.close().catch(() => {});
      client = undefined;
      throw error;
    }
  }

  async function report(id, result) {
    // Повторно отправляется только результат уже выполненного задания.
    try {
      if (!(await post("/agent/finish", { id, result })).ok) throw Error("Result rejected");
    } catch {
      await delay(1_200);
      if (!(await post("/agent/finish", { id, result })).ok) throw Error("Result rejected");
    }
  }

  async function run(job) {
    const started = Date.now();
    const id = /^[a-f0-9-]{36}$/i.test(job.id) ? job.id : "unknown";
    console.log(new Date().toISOString(), eventName(job), "started", id);
    let result;
    try {
      result = await execute(job);
      if (JSON.stringify(result).length > 1_450_000) throw new Error("Result too large");
    } catch (error) {
      result = { ...textResult(String(error.message ?? error).slice(0, 350)), isError: true };
    }

    try {
      await report(job.id, result);
      console.log(
        new Date().toISOString(),
        eventName(job),
        "finished",
        id,
        category(result),
        "elapsed_ms=" + (Date.now() - started),
      );
    } catch (error) {
      console.log(new Date().toISOString(), eventName(job), "result delivery failed", id, error.message);
    }
  }

  return run;
}

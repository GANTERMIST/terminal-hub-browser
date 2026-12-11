import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { policy, toolAllowed } from "../policy.mjs";
import { devices } from "../devices.mjs";
import { restrictedEnvironment, textResult } from "./runtime.mjs";
import { ADMIN_PROTOCOL, DEFAULT_TIMEOUT } from "../admin-tools.mjs";

const { HUB_DEVICE: device, HUB_TOKEN: token, HUB_URL: url } = process.env;
delete process.env.HUB_TOKEN;
if (
  !devices.includes(device) ||
  !/^[a-f0-9]{64}$/.test(token ?? "") ||
  !/^https:\/\/[a-z0-9.-]+\.workers\.dev\/?$/.test(url ?? "")
) {
  throw new Error("Invalid agent configuration");
}

const diagnostics = new Set(policy.diagnostics);
const headers = {
  Authorization: `Bearer ${token}`,
  "X-Device": device,
  "Content-Type": "application/json",
};
let client;
let activeJob;
let connected;

async function post(path, payload) {
  const response = await fetch(new URL(path, url), {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12_000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function execute({ tool, args }) {
  if (
    !toolAllowed(tool, args) ||
    !args ||
    typeof args !== "object" ||
    Array.isArray(args)
  )
    throw new Error("Unknown tool");

  try {
    if (!client) {
      client = new Client({ name: "terminal-hub-agent", version: "1.3.0" });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
          env: restrictedEnvironment(),
          stderr: "ignore",
        })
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
      { timeout }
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
  let result;
  try {
    result = await execute(job);
    if (JSON.stringify(result).length > 1_450_000) throw new Error("Result too large");
  } catch (error) {
    result = { ...textResult(String(error.message ?? error).slice(0, 350)), isError: true };
  }

  try {
    await report(job.id, result);
    console.log(new Date().toISOString(), job.tool, "finished");
  } catch (error) {
    console.warn(new Date().toISOString(), job.tool, "result delivery failed", error.message);
  }
}

console.log(new Date().toISOString(), "Starting", device);
while (true) {
  try {
    const { job } = await post("/agent/poll", { busy: Boolean(activeJob), admin: ADMIN_PROTOCOL });
    if (!connected) console.log(new Date().toISOString(), "Connected", device);
    connected = true;
    if (!activeJob && job)
      activeJob = run(job).finally(() => {
        activeJob = undefined;
      });
  } catch (error) {
    if (connected !== false) {
      console.log(new Date().toISOString(), "Connection unavailable", error.message);
    }
    connected = false;
  }
  await delay(5_000);
}

import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { devices } from "../devices.mjs";
import { policy, toolAllowed } from "../policy.mjs";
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

import project from "./project.json" with {type:"json"};
const timing=project.timing;
const diagnostics = new Set(policy.diagnostics);
const headers = {
  Authorization: `Bearer ${token}`,
  "X-Device": device,
  "Content-Type": "application/json",
};
import {paused,heartbeat,wakeChannel,eventName,category,build} from "./monitor.mjs";
// Bind once per Windows device. The pipe accepts no data.
import {createServer} from "node:net";
if (process.platform === "win32") {
  const instance=createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    instance.once("error",reject);
    instance.listen("\\\\.\\pipe\\TerminalHub-Agent-"+device,resolve);
  });
}
const events=wakeChannel(url,headers);
let client;
let activeJob;
let connected;

async function post(path, payload) {
  const start = performance.now();
  try {
  const response = await fetch(new URL(path, url), {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timing.requestMs),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json();
  } catch (error) {
    const cause = error.cause?.errors?.[0] ?? error.cause ?? error;
    const code = String(cause.code ?? error.name);
    const safe = /^[A-Za-z0-9_]{1,48}$/.test(code) ? code : "unknown";
    const status = /^HTTP [0-9]{3}$/.test(error.message) ? error.message : "network_or_json";
    throw Error('route=' + path + ' elapsed_ms=' + Math.round(performance.now()-start) + ' code=' + safe + ' status=' + status);
  }
}

async function execute({ id, tool, args }) {
  if (
    !toolAllowed(tool, args) ||
    !args ||
    typeof args !== "object" ||
    Array.isArray(args)
  )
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
      { timeout, ...(tool==="powershell_run"?{onprogress:({message})=>{
        if(typeof message==="string") void post("/agent/progress",{id,preview:message.slice(-2048)}).catch(()=>{});
      }}:{}) }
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
    console.log(new Date().toISOString(), eventName(job), "finished", id, category(result), "elapsed_ms=" + (Date.now()-started));
  } catch (error) {
    console.log(new Date().toISOString(), eventName(job), "result delivery failed", id, error.message);
  }
}

let failures = 0;
console.log(new Date().toISOString(), "Starting", device, "logging=v2");
while (true) {
  try {
    const pause=await paused();
    const info={busy:Boolean(activeJob),paused:pause,admin:ADMIN_PROTOCOL,build};
    await events.connect();
    const {job}=await post("/agent/poll",info);
    await heartbeat({...info,device,online:true,notifications:events.online(),busy:!!job||info.busy});
    if (!connected) console.log(new Date().toISOString(), "Connected", device, "failed_polls=" + failures);
    failures = 0;
    connected = true;
    if (!activeJob && job)
      activeJob = run(job).finally(() => {
        activeJob = undefined;
      });
  } catch (error) {
    if (++failures === 1 || failures % 12 === 0) {
      console.log(new Date().toISOString(), "Connection unavailable", error.message);
    }
    await heartbeat({device,online:false});
    connected = false;
  }
  await events.wait(failures ? Math.min(timing.backoffMaxMs,timing.pollMs*2**Math.min(failures-1,12)) : timing.pollMs);
}

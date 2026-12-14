import { unlink, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import WebSocket from "ws";
import { policy } from "../policy.mjs";

const base = join(process.env.LOCALAPPDATA || ".", "TerminalHub");
import project from "./project.json" with { type: "json" };
export const build = project.version+"."+project.build;
export async function paused() {
  try { await stat(join(base,"pause.flag")); return true; }
  catch(e) { return e.code !== "ENOENT"; }
}
export async function heartbeat(info) {
  await writeFile(join(base,"status.json"), JSON.stringify({...info,build,at:Date.now()})).catch(()=>{});
}
export function eventName({tool,args}) {
  if (!policy.actions.includes(tool) && !policy.diagnostics.includes(tool)) return "unknown";
  if(tool !== "call_local_mcp") return tool;
  const {source,tool:name}=args??{};
  return Object.hasOwn(policy.localTools,source) && policy.localTools[source].includes(name)
    ? [tool,source,name].join("/") : tool;
}
export function category(result) {
  if (!result?.isError) return "ok";
  const detail = result.content?.[0]?.text ?? "";
  if (/timed_out"\s*:\s*true|timeout|timed out|истек/i.test(detail)) return "timeout";
  if (/отказ|не разреш|denied|запрещ|подтвержд/i.test(detail)) return "permission";
  if (/ENOENT|not found|не найден/i.test(detail)) return "missing";
  if (/exit_code|exitCode/.test(detail)) return "process";
  if (/ECONN|fetch failed|network/i.test(detail)) return "network";
  return "tool_error";
}
import { HttpsProxyAgent } from "https-proxy-agent";

export function wakeChannel(url, headers) {
  let socket, next = 0, retries = 0, resume, pending = false;
  const requests = new Map();
  let sequence = 0;
  function wake() {
    if (resume) resume();
    else pending = true;
  }
  function connect() {
    if (socket || Date.now() < next || process.env.HUB_HTTP_ONLY === "1") return;
    const endpoint = new URL("/agent/events", url);
    endpoint.protocol = "wss:";
    const proxy = process.env.HTTPS_PROXY || process.env.ALL_PROXY;
    if (proxy && !/^https?:\/\//i.test(proxy)) return;
    const agent = proxy ? new HttpsProxyAgent(proxy) : undefined;
    const ws = new WebSocket(endpoint, {
      headers, agent, handshakeTimeout: 8000, maxPayload: 8_000_000, perMessageDeflate: false,
    });
    socket = ws;
    ws.on("open", () => { retries = 0; wake(); });
    ws.on("message", data => {
      if (String(data) === "ready") return wake();
      try {
        const { seq, response } = JSON.parse(String(data));
        if (response && typeof response === "object") requests.get(seq)?.(response);
      } catch { ws.terminate(); }
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      socket = null;
      agent?.destroy();
      next = Date.now() + Math.min(120000, 5000 * 2 ** retries++);
      for (const resolve of requests.values()) resolve(null);
      wake();
    });
  }
  function online() { return socket?.readyState === WebSocket.OPEN; }
  return {
    async connect() {
      try { await unlink(join(base,"reconnect.flag")); socket?.terminate(); next = 0; } catch {}
      try { connect(); } catch { next = Date.now() + 30000; }
    },
    online,
    wake,
    async request(path, body) {
      if (!online() || !["/agent/poll", "/agent/finish"].includes(path)) return null;
      const ws = socket, seq = ++sequence;
      const frame = JSON.stringify({ seq, path, body });
      if (Buffer.byteLength(frame) > 950000) return null;
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          requests.get(seq)?.(null);
          ws.terminate();
        }, 4000);
        requests.set(seq, response => {
          clearTimeout(timer);
          requests.delete(seq);
          resolve(response);
        });
        try { ws.send(frame); } catch { requests.get(seq)?.(null); }
      });
    },
    wait(ms) {
      if (pending) { pending = false; return Promise.resolve(); }
      return new Promise(resolve => {
        const timer = setTimeout(() => resume(), ms);
        resume = () => { clearTimeout(timer); resume = null; resolve(); };
      });
    },
  };
}

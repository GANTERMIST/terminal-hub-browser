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
// Only a wake-up signal. HTTPS remains the sole transport for jobs and results.
export function wakeChannel(url, headers) {
  let socket, next = 0, retries = 0, resume, pending = false;
  function connect() {
    if (socket || Date.now()<next || process.env.HTTPS_PROXY || process.env.ALL_PROXY ||
        process.env.HUB_HTTP_ONLY === "1") return;
    const endpoint = new URL("/agent/events",url);
    endpoint.protocol="wss:";
    socket = new WebSocket(endpoint,{headers,handshakeTimeout:8000,maxPayload:64,perMessageDeflate:false});
    socket.on("open",()=>{retries=0;});
    socket.on("message",data=>{
      if (String(data)!=="ready") return;
      if (resume) resume(); else pending=true;
    });
    socket.on("error",()=>{});
    socket.on("close",()=>{ socket=null; next=Date.now()+Math.min(120000,5000*2**retries++); });
  }
  return {
    async connect(){
      try { await unlink(join(base,"reconnect.flag"));socket?.terminate();next=0; } catch {}
      connect();
    },
    online:()=>socket?.readyState===WebSocket.OPEN,
    wait(ms){
      if(pending){ pending=false; return Promise.resolve(); }
      return new Promise(resolve=>{
        const timer=setTimeout(()=>resume(),ms);
        resume=()=>{clearTimeout(timer);resume=null;resolve();};
      });
    }
  };
}

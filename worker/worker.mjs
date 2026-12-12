import {panel} from "./panel.mjs";
import {transfer} from "./transfer.mjs";
import { usagePage } from "./usage.mjs";
import { policy, visible, toolAllowed } from "../policy.mjs";
import { codexTools } from "./codex-tools.mjs";
import { tools, validate } from "./tool-catalog.mjs";
import { devices } from "../devices.mjs";
import { REQUEST_LIMIT } from "../admin-tools.mjs";
export { TerminalHub } from "./queue.mjs";
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
const json = (x, status = 200) => Response.json(x, { status, headers: { "Cache-Control": "no-store" } });
const normalize = (v) =>
  ({ local: "ar", ol13: "al13" })[String(v ?? "").toLowerCase()] ?? String(v ?? "").toLowerCase();

async function hash(s) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))),
    (x) => x.toString(16).padStart(2, "0")
  ).join("");
}
async function valid(s, h) {
  if (typeof s !== "string" || !/^[a-f0-9]{64}$/.test(s) || !h) return false;
  const x = await hash(s);
  let z = 0;
  for (let i = 0; i < 64; i++) z |= x.charCodeAt(i) ^ h.charCodeAt(i);
  return z === 0;
}
function bearer(req) {
  return req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? "";
}
const hub = (env) => env.HUB.get(env.HUB.idFromName("private-terminal-hub-v1"));
const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
async function submit(env, name, args) {
  if (!toolAllowed(name, args)) throw Error("Tool denied by policy");
  validate(name, args);
  const target = normalize(args.device);
  const { device, ...params } = args;
  if (target && !devices.includes(target)) throw Error("Unknown device");
  const h = hub(env);
  const spec = Object.hasOwn(codexTools, name) ? codexTools[name] : undefined;
  const catalog = name === "codex_tools";
  const jobName = catalog ? "list_local_mcp" : spec ? "call_local_mcp" : name;
  const jobArgs = spec ? { source: "codex", tool: spec.tool, args: params } : params;
  const id = await h.queue(target, jobName, jobArgs);
  return { h, id, catalog };
}
async function execute(env, name, args) {
 
  if (!visible(name)) throw Error("Tool disabled");
  if (name==="file_transfer") return text(await transfer(args,async(tool,params)=>{
    const result=await execute(env,tool,params);
    if(result.isError) throw Error("Transfer failed at "+tool);
    return JSON.parse(result.content[0].text);
  }));
  if (name === "list_devices" || name === "agent_status") return text(await hub(env).list());
  if (name === "job_submit") {
    if (!args || Array.isArray(args) || Object.keys(args).length !== 2 ||
        typeof args.tool !== "string" || args.tool === "codex_tools" ||
        !args.args || typeof args.args !== "object" || Array.isArray(args.args)) throw Error("Invalid job arguments");
    const { id } = await submit(env, args.tool, args.args);
    return text({ job_id: id, state: "queued" });
  }
  if (name === "job_output" || name === "job_status" || name === "job_cancel") {
    if (!args || Object.keys(args).length !== 1 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.job_id ?? "")) throw Error("Invalid job_id");
    const h = hub(env);
    if (name === "job_output") return text(await h.output(args.job_id));
    if (name === "job_cancel") return text({ job_id: args.job_id, cancelled: await h.cancel(args.job_id) });
    const row = await h.status(args.job_id);
    if (!row) return text({ job_id: args.job_id, state: "not_found" });
    const { result, id, ...meta } = row;
    return { content: [...text({ job_id: id, ...meta }).content, ...(result?.content ?? [])] };
  }
  const { h, id, catalog } = await submit(env, name, args);
  try {
    const r = await h.waitResult(id);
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
    throw Error("Device did not return within 55 seconds; command not retried. Check job_status with job_id=" + id);
  } catch (e) {
    await h.cancel(id);
    throw e;
  }
}
const toolError = (e) => ({
  isError: true,
  content: [{ type: "text", text: String(e.message ?? e).slice(0, 500) }],
});
const mcpHandler = {
  async fetch(req, env, ctx) {
    if (ctx.props?.userId !== "owner") return json({ error: "forbidden" }, 403);
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (Number(req.headers.get("content-length") ?? 0) > REQUEST_LIMIT) return json({ error: "too large" }, 413);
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
        400
      );
    const id = body.id;
    if (id === undefined) return new Response(null, { status: 202 });
    let result;
    switch (body.method) {
      case "initialize":
        result = {
          protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25"].includes(
            body.params?.protocolVersion
          )
            ? body.params.protocolVersion
            : "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "Terminal Hub", version: "1.3.0" },
          instructions: "For long actions use job_submit then job_status. Do not retry a timed out action automatically.",
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: tools.filter(item => visible(item.name)) };
        break;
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
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const defaultHandler = {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (path === "/" || path === "/usage") return usagePage(req, env);
    if (path === "/dashboard" && req.method==="GET") return panel();
    if (path === "/health") return json({ service: "terminal-hub", status: "ok" });
    if (["/agent/events","/agent/poll","/agent/finish","/agent/progress"].includes(path)) {
      if (req.method !== (path.endsWith("events")?"GET":"POST")) return json({ error: "method" }, 405);
      const id = req.headers.get("x-device");
      if (
        !["ar","al13"].includes(id) || !devices.includes(id) ||
        !(await valid(bearer(req), id === "ar" ? env.AR_HASH : env.AL13_HASH))
      )
        return json({ error: "unauthorized" }, 401);
      if (path.endsWith("events")) return hub(env).fetch(new Request(req.url,{headers:{"X-Device":id,Upgrade:req.headers.get("upgrade")||""}}));
      const raw = await req.text();
      if (raw.length > (path.endsWith("finish") ? 1600000 : path.endsWith("progress") ? 14000 : 2000))
        return json({ error: "too large" }, 413);
      let b;
      try {
        b = JSON.parse(raw);
      } catch {
        return json({ error: "invalid JSON" }, 400);
      }
      if (path.endsWith("progress")) return json({ok:await hub(env).progress(id,b.id,b.preview)});
      if (path.endsWith("poll")) return json({ job: await hub(env).poll(id, b.busy === true, b.admin,b) });
      return json({ ok: await hub(env).finish(id, b.id, b.result) });
    }
    if (path === "/owner-check" && req.method === "POST") {
      if (!(await valid(bearer(req), env.OWNER_HASH))) return json({ error: "unauthorized" }, 401);
      const b = await req.json();
      if (
        !policy.ownerCheck.includes(
          b.name
        )
      )
        return json({ error: "read-only" }, 403);
      try {
        return json(await execute(env, b.name, b.args ?? {}));
      } catch (e) {
        return json(toolError(e));
      }
    }
    if (path !== "/authorize") return new Response("Terminal Hub", { status: 404 });
    const oauth = env.OAUTH_PROVIDER;
    try {
      if (req.method === "GET") {
        const ar = await oauth.parseAuthRequest(req);
        const d = await oauth.describeConsent(ar);
        if (!policy.oauthRedirectHosts.includes(d.redirectHost))
          return new Response("Only ChatGPT authorization is allowed.", { status: 403 });
        const c = await oauth.beginConsent(ar);
        c.headers.set("Content-Type", "text/html; charset=utf-8");
        c.headers.set("Cache-Control", "no-store");
        return new Response(
          '<!doctype html><meta charset="utf-8"><title>Terminal Hub</title><h1>Authorize Terminal Hub</h1><p>Client: ' +
            esc(d.clientName) +
            "</p><p>Redirect: " +
            esc(d.redirectHost) +
            "</p><p>Access: " +
            esc(d.scope.join(", ")) +
            '; control AR and AL13 using locally approved actions.</p><form method="post"><input type="hidden" name="handle" value="' +
            esc(c.handle) +
            '"><label>Owner key <input name="owner" type="password" required autocomplete="off"></label><button name="decision" value="approve">Allow</button><button name="decision" value="deny" formnovalidate>Deny</button></form>',
          { headers: c.headers }
        );
      }
      if (req.method === "POST") {
        const f = await req.formData(),
          handle = String(f.get("handle"));
        if (f.get("decision") !== "approve") {
          const d = await oauth.denyConsent(req, handle);
          return new Response(null, { status: 302, headers: d.headers });
        }
        if (!(await valid(String(f.get("owner")), env.OWNER_HASH)))
          return new Response("Incorrect owner key. Restart authorization.", { status: 403 });
        const a = await oauth.approveConsent(req, handle);
        const { redirectTo } = await oauth.completeAuthorization({
          request: a.request,
          userId: "owner",
          metadata: {},
          scope: a.request.scope,
          props: { userId: "owner" },
        });
        a.headers.set("Location", redirectTo);
        return new Response(null, { status: 302, headers: a.headers });
      }
    } catch {
      return new Response("Authorization failed. Start again from ChatGPT.", { status: 400 });
    }
    return new Response(null, { status: 405 });
  },
};
export default new OAuthProvider({
  resourceMetadata: {
    resource: "https://terminal-hub.owerkilsowerkil.workers.dev/mcp",
    authorization_servers: ["https://terminal-hub.owerkilsowerkil.workers.dev"],
    resource_name: "Terminal Hub",
  },
  apiRoute: "/mcp",
  apiHandler: mcpHandler,
  defaultHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/register",
  scopesSupported: ["mcp:access", "offline_access"],
  clientIdMetadataDocumentEnabled: true,
  accessTokenTTL: 3600,
  refreshTokenTTL: 31536000,
  refreshTokenIdleTTL: 31536000,
  clientRegistrationTTL: 31536000,
});

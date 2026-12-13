import { json, hub } from "./http.mjs";
import { execute, toolError } from "./commands.mjs";
import { mcpHandler } from "./mcp.mjs";
import { panel } from "./panel.mjs";
import { usagePage } from "./usage.mjs";
import { policy } from "../policy.mjs";
import { devices, secretName } from "../devices.mjs";
export { TerminalHub } from "./queue.mjs";
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import project from "../agent/project.json" with { type: "json" };

async function hash(s) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))),
    (x) => x.toString(16).padStart(2, "0")
  ).join("");
}
async function valid(s, h) {
  if (typeof s !== "string" || !/^[a-f0-9]{64}$/.test(s) || typeof h !== "string" || !/^[a-f0-9]{64}$/.test(h)) return false;
  const x = await hash(s);
  let z = 0;
  for (let i = 0; i < 64; i++) z |= x.charCodeAt(i) ^ h.charCodeAt(i);
  return z === 0;
}
function bearer(req) {
  return req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? "";
}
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
        !devices.includes(id) ||
        !(await valid(bearer(req), env[secretName(id)]))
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
            '; control registered devices using locally approved actions.</p><form method="post"><input type="hidden" name="handle" value="' +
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
    resource: project.workerOrigin + "/mcp",
    authorization_servers: [project.workerOrigin],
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

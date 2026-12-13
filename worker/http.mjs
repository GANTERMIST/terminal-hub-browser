export const json = (x, status = 200) =>
  Response.json(x, { status, headers: { "Cache-Control": "no-store" } });
export const hub = (env) => env.HUB.get(env.HUB.idFromName("private-terminal-hub-v1"));

// Демо: Короткая проверка базовой работы локального клиента: помогает отловить поломки запуска и диагностики.
import { visible } from "../policy.mjs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { restrictedEnvironment } from "./runtime.mjs";

const client = new Client({ name: "terminal-hub-smoke", version: "1.0.0" });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
      env: restrictedEnvironment(),
    })
  );
  const { tools } = await client.listTools();
  assert.equal(tools.some(({ name }) => name === "call_local_mcp"), visible("call_local_mcp"));
  if (visible("uptime")) {
  const result = await client.callTool({ name: "uptime", arguments: {} });
  assert(!result.isError);
  assert(Number.isInteger(JSON.parse(result.content[0].text).seconds));
  }
  console.log(`Local MCP: OK (${tools.length} tools)`);
} finally {
  await client.close();
}

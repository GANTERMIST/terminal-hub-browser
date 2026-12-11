import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const childVariables =
  /^(path|systemroot|windir|temp|tmp|userprofile|localappdata|appdata|programfiles|username|systemdrive|homedrive|homepath|home)$/i;

export function restrictedEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => childVariables.test(name)));
}

export function textResult(text) {
  return { content: [{ type: "text", text }] };
}

export function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export async function verifyHash(path, expected) {
  if (digest(await readFile(path)) !== expected) {
    throw new Error("Local consent component changed; action blocked.");
  }
}

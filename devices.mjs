import { policy } from "./policy.mjs";
import project from "./agent/project.json" with { type: "json" };

export function deviceRegistry(ids, aliases={}) {
  const valid = id => typeof id==="string" && /^[a-z][a-z0-9_]{0,30}$/.test(id)
    && !["owner","constructor","prototype","con","aux","nul","prn"].includes(id)
    && !/^(?:com|lpt)[1-9]$/.test(id);
  if (!Array.isArray(ids) || !ids.every(valid) || new Set(ids).size!==ids.length)
    throw Error("Invalid permissions.json devices");
  const names = new Map(ids.map(id=>[id,id]));
  for (const [alias,id] of Object.entries(aliases)) {
    if (!valid(alias) || !valid(id)) throw Error("Invalid project.json alias");
    if (ids.includes(id) && !names.has(alias)) names.set(alias,id);
  }
  return {
    choices:[...names.keys()],
    normalize(value) {
      if(value==null) return "";
      const id=typeof value==="string" && names.get(value.toLowerCase());
      if(!id) throw Error("Unknown device");
      return id;
    },
    secretName(id) {
      if(!ids.includes(id)) throw Error("Unknown device");
      return id.toUpperCase()+"_HASH";
    }
  };
}
export const devices = policy.devices;
export const {choices,normalize,secretName}=deviceRegistry(devices,project.aliases);

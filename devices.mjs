// Демо: Общий список идентификаторов компьютеров. Он нужен, чтобы запрос относился к конкретному агенту.
import { policy } from "./policy.mjs";
import project from "./agent/project.json" with { type: "json" };

// Демо: На вход получает «ids», «aliases». Для работы обращается к «Array.isArray», «Set», «Error». Ответ передаётся туда, откуда вызвали функцию.
export function deviceRegistry(ids, aliases={}) {
  // Демо: На вход получает «id». Для работы обращается к «test». Ответ передаётся туда, откуда вызвали функцию.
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
    // Демо: На вход получает «value». Для работы обращается к «value.toLowerCase», «Error». Ответ передаётся туда, откуда вызвали функцию.
    normalize(value) {
      if(value==null) return "";
      const id=typeof value==="string" && names.get(value.toLowerCase());
      if(!id) throw Error("Unknown device");
      return id;
    },
    // Демо: По ID устройства получаем имя настройки, в которой Worker хранит хеш ключа.
    secretName(id) {
      if(!ids.includes(id)) throw Error("Unknown device");
      return id.toUpperCase()+"_HASH";
    }
  };
}
export const devices = policy.devices;
export const {choices,normalize,secretName}=deviceRegistry(devices,project.aliases);

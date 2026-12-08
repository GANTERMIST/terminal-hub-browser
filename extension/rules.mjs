import { validExtra } from './extra-rules.mjs';
export const hostName = 'org.mycodex.browser';
export const extensionId = 'jgefbahiecaocdmnmgopdoagaliellpe';
export const wireVersion = 3;
export const queryMaxLength = 160;
export const historyMaxResults = 50;
export const historyMaxTime = 253_402_300_799_999;
export const isTabId = (value) => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
export const isId = (value) => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const validQuery = (value) => typeof value === 'string' && value.length <= queryMaxLength && value.trim() !== '';
const isHistoryTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= historyMaxTime;

export function pageUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password || !['http:', 'https:'].includes(url.protocol) ? null : url;
  } catch {
    return null;
  }
}

export function validCommand(operation, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  if (validExtra(operation,args,validCommand)) return true;
  const count = Object.keys(args).length;
  if (operation === 'status' || operation === 'snapshot') return count === 0;
  if (operation === 'tabs' || operation === 'read') {
    return Object.keys(args).every((key) => {
      if (key === 'offset') return args.offset === 0 || isTabId(args.offset);
      return key === 'query' && validQuery(args.query);
    });
  }
  if (operation === 'history') {
    const { start_ms: start, end_ms: end } = args;
    const valid = Object.keys(args).every((key) => {
      const value = args[key];
      if (key === 'start_ms' || key === 'end_ms') return isHistoryTime(value);
      if (key === 'limit') return Number.isSafeInteger(value) && value >= 1 && value <= historyMaxResults;
      return key === 'query' && validQuery(value);
    });
    return valid && (start === undefined || end === undefined || start < end);
  }
  if (operation === 'delete_history') {
    return count === 2 && isId(args.history_id) && typeof args.ref === 'string' && /^h[1-9]\d?$/.test(args.ref);
  }
  if (operation === 'clear_history') {
    return count === 2 && isHistoryTime(args.start_ms) && isHistoryTime(args.end_ms) && args.start_ms < args.end_ms;
  }
  if (operation === 'open_tab') return count === 1 && args.url?.length <= 2048 && Boolean(pageUrl(args.url));
  if (operation === 'switch_tab') return count === 1 && isTabId(args.tab_id);
  if (operation === 'scroll') return count === 1 && ['up', 'down'].includes(args.direction);
  if (operation !== 'click' && operation !== 'fill') return false;
  if (!isId(args.snapshot_id) || typeof args.ref !== 'string' || !/^e[1-9]\d?$/.test(args.ref)) return false;
  return operation === 'click' ? count === 2 : count === 3 && typeof args.text === 'string' && args.text.length <= 1000;
}

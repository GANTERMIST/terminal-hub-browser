import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export { extensionId, isId, validCommand, wireVersion } from '../extension/rules.mjs';
export const projectDirectory = fileURLToPath(new URL('../', import.meta.url));
export const stateDirectory = process.env.CODEX_BROWSER_STATE_DIR || join(projectDirectory, 'state');
export const clientTokenPath = join(stateDirectory, 'host.json');
export const newToken = () => randomBytes(32).toString('base64url');
export const isToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const pipeFor = (secret) => '\\\\.\\pipe\\my-codex-browser-' + createHash('sha256').update(secret).digest('hex').slice(0, 40);

export function frame(message) {
  const data = Buffer.from(JSON.stringify(message), 'utf8');
  if (!data.length || data.length > 900_000) throw new Error('Превышен размер сообщения.');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  return Buffer.concat([length, data]);
}

export function readFrames(stream, accept, fail) {
  let buffered = Buffer.alloc(0);
  let failed = false;
  stream.on('data', (chunk) => {
    if (failed) return;
    try {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 4) {
        const length = buffered.readUInt32LE();
        if (!length || length > 900_000) throw new Error('Недопустимый размер сообщения.');
        if (buffered.length < length + 4) break;
        const message = JSON.parse(buffered.toString('utf8', 4, length + 4));
        buffered = buffered.subarray(length + 4);
        if (!isObject(message)) throw new Error('Ожидалось сообщение JSON.');
        accept(message);
      }
    } catch (error) {
      failed = true;
      fail(error);
    }
  });
}

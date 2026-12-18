// Демо: Общие заготовки для тестов очереди: сценарии работают с изолированным тестовым состоянием.
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
const source = (await readFile(new URL('../worker/queue.mjs', import.meta.url),'utf8'))
 .replace('import { DurableObject } from "cloudflare:workers";', 'class DurableObject { constructor(ctx,env){ this.ctx=ctx; this.env=env; } }')
 .replace('import { devices } from "../devices.mjs";', 'const devices=["ar","al13"];')
 .replace('"./range.mjs"', JSON.stringify(new URL('../worker/range.mjs', import.meta.url).href))
 .replace('"../agent/project.json"', JSON.stringify(new URL('../agent/project.json', import.meta.url).href))
 .replace('"../admin-tools.mjs"', JSON.stringify(new URL('../admin-tools.mjs', import.meta.url).href));
export const { TerminalHub } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

// Демо: На вход получает «preload». Для работы обращается к «DatabaseSync», «preload», «TerminalHub». Ответ передаётся туда, откуда вызвали функцию.
export function setup(preload) {
  const db = new DatabaseSync(':memory:');
  preload?.(db);
  const counts = { statements: 0, rows: 0 };
  const storage = {
    sql: {
      // Демо: На вход получает «query», «args». Для работы обращается к «db.prepare», «test», «statement.run». Ответ передаётся туда, откуда вызвали функцию.
      exec(query, ...args) {
        counts.statements++;
        const statement = db.prepare(query);
        if (!/^\s*SELECT/i.test(query)) return {rowsWritten:statement.run(...args).changes};
        const rows = statement.all(...args);
        counts.rows += rows.length;
        return rows;
      },
    },
    // Демо: На вход получает «operation». Для работы обращается к «db.exec», «operation». Ответ передаётся туда, откуда вызвали функцию.
    transactionSync(operation) {
      db.exec('BEGIN');
      try {
        const result = operation();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, storage, counts, h: new TerminalHub({ storage }, {}) };
}

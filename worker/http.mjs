// Демо: Общие HTTP-утилиты Worker: формируют ответы и помогают обратиться к объекту очереди.
export const json = (x, status = 200) =>
  Response.json(x, { status, headers: { "Cache-Control": "no-store" } });
// Демо: На вход получает «env». Для работы обращается к «env.HUB.idFromName». Ответ передаётся туда, откуда вызвали функцию.
export const hub = (env) => env.HUB.get(env.HUB.idFromName("private-terminal-hub-v1"));

// Демо: Запускает Windows-агента: создаёт сетевой канал и связывает цикл опроса с обработчиком заданий.
import { createServer } from "node:net";
import { devices } from "../devices.mjs";
import project from "./project.json" with { type: "json" };
import { observeReconnect, wakeChannel } from "./monitor.mjs";
import { createPost } from "./transport.mjs";
import { createJobRunner } from "./jobs.mjs";
import { createResourceLimit, pollForever } from "./polling.mjs";

const { HUB_DEVICE: device, HUB_TOKEN: token, HUB_URL: url } = process.env;
// Демо: Агент уже прочитал ключ. Удаляем его из окружения, чтобы дочерние процессы не унаследовали его.
delete process.env.HUB_TOKEN;
if (
  !devices.includes(device) ||
  !/^[a-f0-9]{64}$/.test(token ?? "") ||
  !/^https:\/\/[a-z0-9.-]+\.workers\.dev\/?$/.test(url ?? "")
) {
  throw new Error("Invalid agent configuration");
}

// Демо: Агент отправляет ключ устройства в заголовке запроса к Worker.
// Демо: В другом заголовке указывает имя компьютера. Так Worker знает, с каким сохранённым отпечатком сравнить ключ.
// Демо: В команду PowerShell этот ключ не передаётся.
const headers = {
  Authorization: `Bearer ${token}`,
  "X-Device": device,
  "Content-Type": "application/json",
};

if (process.platform === "win32") {
  const instance = createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    // Демо: Этот обработчик запускается, когда приходит событие «ошибка».
    instance.once("error", reject);
    instance.listen("\\\\.\\pipe\\TerminalHub-Agent-" + device, resolve);
  });
}

const http = createPost(url, headers, project.timing);
const events = wakeChannel(url, headers);
observeReconnect(events.wake);
// Демо: На вход получает «path», «body». Для работы обращается к «events.request», «http». Ответ передаётся туда, откуда вызвали функцию.
const post = async (path, body) => (await events.request(path, body)) ?? http(path, body);
// Демо: Связываем сетевой цикл с исполнителем заданий и ограничением нагрузки.
await pollForever({
  device,
  post,
  events,
  run: createJobRunner(post),
  resourceLimit: createResourceLimit(),
  timing: project.timing,
});

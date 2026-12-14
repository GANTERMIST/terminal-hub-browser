import { randomUUID } from "node:crypto";
import { ADMIN_PROTOCOL } from "../admin-tools.mjs";
import { build, heartbeat, paused } from "./monitor.mjs";

export function nextDelay(timing, failures, code) {
  if (!failures) return timing.pollMs;
  if (failures === 1 && code === "UND_ERR_CONNECT_TIMEOUT") return 500;
  return Math.min(timing.backoffMaxMs, timing.pollMs * 2 ** Math.min(failures - 1, 12));
}

export async function pollForever({
  device,
  post,
  events,
  run,
  timing,
  readPause = paused,
  publish = heartbeat,
}) {
  const active = new Set();
  const capacity = 4;
  function occupancy() {
    return {busy:active.size > 0, activeJobId:active.values().next().value ?? null,
      activeJobIds:[...active], capacity};
  }
  const jobSession = randomUUID();
  let connected = false;
  let failures = 0, rttMs;
  console.log(new Date().toISOString(), "Starting", device, "logging=v3");
  while (true) {
    let code;
    const info = { rttMs, capture: true, ...occupancy(), paused: await readPause(), admin: ADMIN_PROTOCOL, build, jobSession };
    try {
      await events.connect();
      const start = performance.now();
      const { job } = await post("/agent/poll", info);
      rttMs = Math.round(performance.now() - start);
      if (!connected)
        console.log(new Date().toISOString(), "Connected", device, "failed_polls=" + failures);
      connected = true;
      failures = 0;
      if (!info.paused && job && active.size < capacity && !active.has(job.id)
          && (!info.busy || job.parallel === true)) {
        active.add(job.id);
        if (job.parallel && active.size < capacity) events.wake?.();
        void Promise.resolve().then(() => run(job)).catch(() => {
          console.log(new Date().toISOString(), "Job runner failed; outcome uncertain");
        }).finally(() => {
          active.delete(job.id);
          events.wake?.();
        });
      }
    } catch (error) {
      code = error.code;
      if (++failures === 1 || failures % 12 === 0) {
        console.log(new Date().toISOString(), "Connection unavailable", error.message);
      }
      connected = false;
    }
    await publish({
      ...info,
      device,
      online: connected,
      ...occupancy(),
      notifications: events.online(),
      failedPolls: failures,
    });
    await events.wait(nextDelay(timing, failures, code));
  }
}

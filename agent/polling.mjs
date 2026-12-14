import { randomUUID } from "node:crypto";
import { ADMIN_PROTOCOL } from "../admin-tools.mjs";
import { build, heartbeat, paused } from "./monitor.mjs";
import { failureSummary } from "./transport.mjs";

export function nextDelay(timing, failures, code, random = () => 1) {
  if (!failures) return timing.pollMs;
  if (failures === 1 && code === "UND_ERR_CONNECT_TIMEOUT") return 500;
  const delay = Math.min(timing.backoffMaxMs, timing.pollMs * 2 ** Math.min(failures - 1, 12));
  return failures === 1 ? delay : Math.round(delay * (0.8 + 0.2 * random()));
}

export async function pollForever({
  device,
  post,
  events,
  run,
  timing,
  readPause = paused,
  publish = heartbeat,
  random = Math.random,
}) {
  const active = new Set();
  const capacity = 4;
  function occupancy() {
    return {busy:active.size > 0, activeJobId:active.values().next().value ?? null,
      activeJobIds:[...active], capacity};
  }
  const jobSession = randomUUID();
  let connected = false;
  let failures = 0, pollSequence = 0, rttMs;
  console.log(new Date().toISOString(), "Starting", device, "logging=v3");
  while (true) {
    let code;
    let info;
    try {
      await events.connect();
      const paused = await readPause();
      info = { rttMs, capture: true, queueHint:true, ...occupancy(), paused, admin: ADMIN_PROTOCOL, build, jobSession, pollSequence:++pollSequence };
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
        if (job.parallel && job.more !== false && active.size < capacity) events.wake?.();
        void Promise.resolve().then(() => run(job)).catch(() => {
          console.log(new Date().toISOString(), "Job runner failed; outcome uncertain");
        }).finally(() => {
          active.delete(job.id);
          events.wake?.();
        });
      }
    } catch (error) {
      code = error?.code;
      if (++failures === 1 || failures % 12 === 0) {
        console.log(new Date().toISOString(), "Connection unavailable", failureSummary(error));
      }
      connected = false;
    }
    await publish({
      ...(info ?? { paused: true, jobSession, build }),
      device,
      online: connected,
      ...occupancy(),
      notifications: events.online(),
      failedPolls: failures,
    });
    await events.wait(nextDelay(timing, failures, code, random));
  }
}

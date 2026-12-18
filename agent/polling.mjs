import { randomUUID } from "node:crypto";
import { cpus, freemem, totalmem } from "node:os";
import { ADMIN_PROTOCOL } from "../admin-tools.mjs";
import { build, heartbeat, paused } from "./monitor.mjs";
import { connectionFailure, failureSummary, transportConfiguration } from "./transport.mjs";
import project from "./project.json" with { type: "json" };

// До согласования с Worker на линии остаётся формат прежнего агента.
const LEGACY_CAPACITY = 4;
const MAX_CAPACITY = Number.isSafeInteger(project.maxParallelJobs)
  ? Math.max(1, Math.min(20, project.maxParallelJobs))
  : LEGACY_CAPACITY;

export function acceptCapacityGrant(job, current = LEGACY_CAPACITY, maximum = MAX_CAPACITY) {
  if (job?.parallel !== true || !Number.isSafeInteger(job.capacity) ||
      job.capacity < 1 || job.capacity > maximum || job.capacity > 20) return current;
  return job.capacity;
}

// Учитываем общую загрузку Windows, не передавая сведения о процессах на сервер.
export function createResourceLimit({ cpuTimes = cpus, free = freemem, total = totalmem, now = Date.now } = {}) {
  let previous, sampledAt = -Infinity, scale = 1;
  return maximum => {
    const at = now();
    if (at - sampledAt >= 2000 || at < sampledAt) {
      sampledAt = at;
      try {
        let sum = 0, idle = 0;
        for (const { times } of cpuTimes()) {
          sum += times.user + times.nice + times.sys + times.idle + times.irq;
          idle += times.idle;
        }
        const usage = previous && sum > previous.sum
          ? 1 - (idle - previous.idle) / (sum - previous.sum) : 0;
        previous = {sum, idle};
        const available = free(), memory = total();
        if (usage >= 0.95 || available < 512 * 1024 ** 2 || available < memory * 0.05) scale = 0;
        else if (usage >= 0.85 || available < memory * 0.12) scale = 0.5;
        else if (usage < 0.75 && available >= memory * 0.16) scale = Math.min(1, scale + 0.25);
      } catch { scale = 1; }
    }
    return Math.max(1, Math.floor(maximum * scale));
  };
}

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
  canAccept = run?.canAccept,
  maximum = MAX_CAPACITY,
  resourceLimit = value => value,
}) {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 20) throw Error("Invalid maxParallelJobs");
  const active = new Set();
  let wireCapacity = LEGACY_CAPACITY;
  let capacity = Math.min(maximum, wireCapacity);
  function occupancy() {
    return {busy:active.size > 0, activeJobId:active.values().next().value ?? null,
      activeJobIds:[...active], capacity};
  }
  const jobSession = randomUUID();
  let connected = false, previouslyOnline = false;
  let failures = 0, pollSequence = 0, rttMs;
  let lastFailure = null;
  console.log(new Date().toISOString(), "Starting", device, "logging=v3");
  while (true) {
    let code;
    let info;
    let outboxBlocked = false;
    let loadLimit = maximum;
    try {
      await events.connect();
      const paused = await readPause();
      loadLimit = resourceLimit(maximum);
      if (!Number.isSafeInteger(loadLimit) || loadLimit < 1 || loadLimit > maximum) loadLimit = maximum;
      info = { rttMs, capture: true, queueHint:true, ...occupancy(),
        capacity: wireCapacity, maxCapacity: maximum, loadLimit,
        paused, admin: ADMIN_PROTOCOL, build, jobSession, pollSequence:++pollSequence };
      let mayPoll = paused || active.size < Math.min(capacity,loadLimit);
      if (mayPoll && !paused && canAccept) {
        try { mayPoll = await canAccept({ activeCount: active.size, capacity }); }
        catch { mayPoll = false; }
        outboxBlocked = !mayPoll;
      }
      if (mayPoll) {
        const start = performance.now();
        const { job } = await post("/agent/poll", info);
        wireCapacity = acceptCapacityGrant(job, wireCapacity, maximum);
        capacity = Math.min(maximum, wireCapacity);
        rttMs = Math.round(performance.now() - start);
        if (!connected)
          console.log(new Date().toISOString(), "Connected", device, "failed_polls=" + failures);
        connected = true;
        failures = 0;
        if (!info.paused && job && active.size < capacity && !active.has(job.id)
            && (!info.busy || job.parallel === true)) {
          active.add(job.id);
          if (job.parallel && job.more !== false && active.size < Math.min(capacity,loadLimit)) events.wake?.();
          void Promise.resolve().then(() => run(job)).catch(() => {
            console.log(new Date().toISOString(), "Job runner failed; outcome uncertain");
          }).finally(() => {
            active.delete(job.id);
            events.wake?.();
          });
        }
      } else {
        connected = events.online?.() ?? connected;
      }
    } catch (error) {
      code = error?.code;
      lastFailure = { ...connectionFailure(error), at: new Date().toISOString() };
      if (++failures === 1 || failures % 12 === 0) {
        console.log(new Date().toISOString(), "Connection unavailable", failureSummary(error));
      }
      connected = false;
    }
    // При возврате связи сразу доставляем уже сохранённые ответы.
    if (connected && !previouslyOnline && typeof run.flushOutbox === "function")
      void run.flushOutbox().catch(() => {});
    previouslyOnline = connected;
    const pollWaitMs = nextDelay(timing, failures, code, random);
    await publish({
      ...(info ?? { paused: true, jobSession, build }),
      device,
      online: connected,
      ...occupancy(),
      notifications: events.online(),
      notificationSequence: events.generation?.(),
      failedPolls: failures,
      acceptingJobs: connected && !info?.paused && active.size < Math.min(capacity,loadLimit) && !outboxBlocked,
      outboxBlocked,
      lastFailure,
      pollWaitMs,
      transport: transportConfiguration(),
    });
    await events.wait(pollWaitMs);
  }
}

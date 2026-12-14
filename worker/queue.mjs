import { DurableObject } from "cloudflare:workers";

import { devices } from "../devices.mjs";
import { ADMIN_PROTOCOL, adminTools } from "../admin-tools.mjs";

import project from "../agent/project.json" with {type:"json"};
const QUEUE_TTL = project.timing.queuedMs;
const IDLE_PROOF_MS = Math.max(10000, 2 * project.timing.pollMs);
const SESSION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const EXECUTION_TTL = 2 * 60 * 60_000;
const RESULT_TTL = 24 * 60 * 60_000;
const METRICS_TTL = 30 * 86400000;
const FILE_CHUNK_TTL = 10 * 60_000;

// Не запускаем одновременно операции над одним интерактивным рабочим столом.
const independent = new Set(["git_version","powershell_version","disk_free","system_status","cpu_info",
  "memory_info","uptime","disk_usage","battery_status","network_status","display_info","connection_diagnostics",
  "list_local_mcp","powershell_run"]);
function lane(tool,args) {
  if (independent.has(tool)) return "independent";
  if (tool === "call_local_mcp" && typeof args.source === "string" &&
      !["browser","browseros","browseros-codex","my_codex_browser","browseros-neo","soundcraft","artcraft","codex"].includes(args.source))
    return "mcp:"+args.source;
  return "exclusive";
}
function compatible(name,args,others) {
  const key=lane(name,args);
  return others.every(row=>{
    const other=lane(row.tool,JSON.parse(row.args));
    return key!=="exclusive" && other!=="exclusive" && (key==="independent" || key!==other);
  });
}

export class TerminalHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.previews = new Map();
    this.seen = new Map();
    this.waiters = new Map();
    this.lastCleanup = 0;
    this.networkHistory = new Map();
    this.sql.exec("CREATE TABLE IF NOT EXISTS network_samples (device TEXT, minute INTEGER, rtt INTEGER, PRIMARY KEY(device,minute))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS timings (id TEXT PRIMARY KEY, device TEXT, claimed INTEGER, queued INTEGER, finished INTEGER, execution INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS timings_device_finished ON timings(device,finished)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connections (device TEXT, opened INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS connections_opened ON connections(opened)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS timings_claimed ON timings(claimed)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS network_minute ON network_samples(minute)");
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY,last_seen INTEGER NOT NULL,busy INTEGER NOT NULL)"
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,device TEXT NOT NULL,tool TEXT NOT NULL,args TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,result TEXT)"
    );
    this.sql.exec("CREATE TABLE IF NOT EXISTS panel_sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS idle_proofs (device TEXT PRIMARY KEY,session TEXT NOT NULL,since INTEGER NOT NULL,checked INTEGER NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_device_state_created ON jobs(device,state,created)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_state_created ON jobs(state,created)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_done_chunks_created ON jobs(created) WHERE tool='file_read_chunk' AND state='done'");
  }
  openPanel(digest, expires) {
    this.sql.exec("DELETE FROM panel_sessions WHERE expires <= ?", Date.now());
    this.sql.exec("INSERT INTO panel_sessions VALUES (?, ?)", digest, expires);
  }
  closePanel(digest) {
    this.sql.exec("DELETE FROM panel_sessions WHERE digest = ?", digest);
  }
  hasPanel(digest) {
    return Array.from(this.sql.exec(
      "SELECT 1 FROM panel_sessions WHERE digest = ? AND expires > ?", digest, Date.now()
    )).length === 1;
  }
  async fetch(req) {
    const id = req.headers.get("x-device");
    if (!devices.includes(id) || req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response(null,{status:400});
    const [client,server] = Object.values(new WebSocketPair());
    for (const old of this.ctx.getWebSockets(id)) old.close(1000,"Reconnected");
    this.ctx.acceptWebSocket(server,[id]);
    this.sql.exec("INSERT INTO connections VALUES (?,?)", id, Date.now());
    return new Response(null,{status:101,webSocket:client});
  }
  async webSocketMessage(socket, message) {
    const [device] = this.ctx.getTags(socket);
    if (!devices.includes(device) || typeof message !== "string" || message.length > 950000)
      return socket.close(1008, "Invalid frame");
    let frame;
    try { frame = JSON.parse(message); } catch { return socket.close(1008, "Invalid JSON"); }
    const { seq, path, body } = frame ?? {};
    if (!Number.isSafeInteger(seq) || !body || typeof body !== "object" || Array.isArray(body))
      return socket.close(1008, "Invalid request");
    let response;
    if (path === "/agent/poll" && message.length <= 2048) {
      response = { job: await this.poll(device, body.busy === true, body.admin, body, true) };
    } else if (path === "/agent/finish") {
      response = { ok: await this.finish(device, body.id, body.result, body.executionMs) };
    } else return socket.close(1008, "Unsupported path");
    socket.send(JSON.stringify({seq, response}));
  }
  async dashboard(period="hour") {
    const now = Date.now();
    const [minutes, bins] = new Map([
      ["day",[10,144]], ["week",[60,168]], ["month",[360,120]],
    ]).get(period) ?? [1,60];
    const interval = minutes * 60000;
    const since = now - bins*interval;
    const first = Math.floor(since / interval);
    const start = first * interval;
    const size = bins+1;
    const indexOf = time => Math.floor(time/interval)-first;
    return (await this.list()).map(row => {
      const current = this.seen.get(row.device);
      const samples = Array.from(this.sql.exec(
        "SELECT queued,execution,finished,finished-claimed+queued AS total FROM timings WHERE device=? AND finished>=? ORDER BY finished DESC",
        row.device, since
      ));
      const totals = samples.map(s => s.total).sort((a,b) => a-b);
      const count = totals.length;
      const network = Array(size).fill(null);
      const cacheKey = row.device + ":" + interval;
      const currentMinute = Math.floor(now/60000);
      const readNetwork = (from,to) => Array.from(this.sql.exec(
        "SELECT CAST(minute / ? AS INTEGER) AS bucket, ROUND(AVG(rtt)) AS rtt FROM network_samples WHERE device=? AND minute BETWEEN ? AND ? GROUP BY bucket",
        minutes,row.device,from,to
      ));
      // В закрытых интервалах минутные замеры уже не меняются.
      let history = this.networkHistory.get(cacheKey);
      const boundary = (first+bins)*minutes;
      if (history?.boundary !== boundary) {
        history = {boundary, rows:readNetwork((first+1)*minutes,boundary-1)};
        this.networkHistory.set(cacheKey,history);
      }
      const edges = [...readNetwork(Math.floor(since/60000),(first+1)*minutes-1),
        ...readNetwork(boundary,currentMinute)];
      for (const point of [...history.rows,...edges])
        network[point.bucket-first] = {rtt:point.rtt};
      const reconnects = Array(size).fill(0);
      const links = Array(24).fill(0);
      for (const point of this.sql.exec("SELECT opened FROM connections WHERE device=? AND opened>? AND opened<=?",row.device,Math.min(since,now-86400000),now)) {
        if (point.opened > now-86400000) links[23-Math.floor((now-point.opened)/3600000)]++;
        if (point.opened > since) reconnects[indexOf(point.opened)]++;
      }
      const opens = links.reduce((sum,n) => sum+n,0);
      const groups = Array.from({length:size}, () => []);
      for (const sample of samples) if (sample.finished<=now) groups[indexOf(sample.finished)].push(sample);
      const commands = groups.map(values => {
        values.sort((a,b) => a.total-b.total);
        const n = values.length;
        const mean = fn => n ? Math.round(values.reduce((sum,v)=>sum+fn(v),0)/n) : null;
        const known = values.every(v => v.execution != null && v.total >= v.queued + v.execution);
        return {count:n, avg:mean(v=>v.total), p95:values[Math.ceil(n*0.95)-1]?.total ?? null,
          queue:mean(v=>v.queued), execution:known ? mean(v=>v.execution) : null,
          transfer:known ? mean(v=>v.total-v.queued-v.execution) : null};
      });
      return {...row, start, interval, since, sampledAt:now, network, links, reconnects, commands, opens, rtt: current?.rtt, ws: current?.ws && row.notifications,
        last: samples[0], count,
        average: count ? Math.round(totals.reduce((a,b) => a+b, 0)/count) : null,
        p95: totals[Math.ceil(count*0.95)-1] ?? null };
    });
  }
  webSocketClose(socket,code) { socket.close(1000); }
  webSocketError() {}
  progress(device,id,preview) {
    if(typeof preview!=="string" || preview.length>2048 || typeof id!=="string") return false;
    const row=Array.from(this.sql.exec("SELECT id FROM jobs WHERE device=? AND id=? AND state='claimed' AND tool='powershell_run' AND created>?",device,id,Date.now()-EXECUTION_TTL))[0];
    if(!row) return false;
    this.previews.set(id,{device,id,preview,at:Date.now()});
    return true;
  }
  output(id) {
    const job=this.status(id);
    if(!job) return {state:"not_found"};
    const p=this.previews.get(id);
    return {state:job.state,preview:job.state==="claimed" && p?.id===id ? p.preview:null, result:job.result};
  }
  async list(withSpeed = false, period="hour") {
    if (withSpeed === true) return this.dashboard(period);
    const rows = Array.from(this.sql.exec("SELECT * FROM devices"));
    const pending = Array.from(this.sql.exec("SELECT id,device,state,created FROM jobs WHERE state IN ('queued','claimed') AND created>? ORDER BY created", Date.now()-EXECUTION_TTL));
    return devices.map((id) => {
      const r = this.seen.get(id) ?? rows.find((x) => x.id === id);
      const jobs = pending.filter(x=>x.device===id).map(x=>({id:x.id,state:x.state,age_ms:Math.max(0,Date.now()-x.created)}));
      return {
        device: id,
        online: !!r && Date.now() - r.last_seen < project.timing.offlineMs,
        busy: !!r?.busy, build:r?.build ?? null, paused:!!r?.paused, notifications:!!this.ctx.getWebSockets?.(id).length,
        last_seen: r ? new Date(r.last_seen).toISOString() : null,
        pending_job: jobs[0] ?? null, pending_jobs: jobs, capacity:r?.capacity ?? 1,
      };
    });
  }
  async poll(id, busy, admin, info={}, ws=false) {
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      if (now - this.lastCleanup >= 60000) {
        this.expire(now);
        this.sql.exec("DELETE FROM network_samples WHERE minute<?", Math.floor((now-METRICS_TTL)/60000));
        this.sql.exec("DELETE FROM timings WHERE claimed<?", now-METRICS_TTL);
        this.sql.exec("DELETE FROM connections WHERE opened<?", now-METRICS_TTL);
        this.sql.exec("DELETE FROM jobs WHERE created < ?", now - RESULT_TTL);
        this.sql.exec("DELETE FROM jobs WHERE tool='file_read_chunk' AND state='done' AND created < ?", now - FILE_CHUNK_TTL);
        this.lastCleanup = now;
      }
      const prev = this.seen.get(id);
      const state = busy ? 1 : 0;
      const write = !prev || prev.busy !== state || now - prev.persisted >= 20000;
      // A new agent explicitly reports its process session and current job. Two idle observations
      // from that session allow recovery of a claim whose result was lost. Never replay it.
      const parallel = info.capacity===4 && Array.isArray(info.activeJobIds) && info.activeJobIds.length<=4 &&
        info.activeJobIds.every(id=>typeof id==="string" && SESSION_ID.test(id)) &&
        busy===(info.activeJobIds.length>0) && (info.activeJobIds[0]??null)===info.activeJobId;
      const idleSession = !busy && (!info.activeJobIds || info.activeJobIds.length===0) && typeof info.jobSession === "string" && SESSION_ID.test(info.jobSession) && info.activeJobId === null ? info.jobSession : null;
      const proof = Array.from(this.sql.exec("SELECT session,since,checked FROM idle_proofs WHERE device=?",id))[0];
      if (idleSession && proof?.session !== idleSession) {
        this.sql.exec("INSERT INTO idle_proofs VALUES (?,?,?,0) ON CONFLICT(device) DO UPDATE SET session=excluded.session,since=excluded.since,checked=0",id,idleSession,now);
      } else if (!idleSession && proof) {
        this.sql.exec("DELETE FROM idle_proofs WHERE device=?",id);
      }
      const rtt = Number.isSafeInteger(info.rttMs) && info.rttMs >= 0 && info.rttMs < 60000 ? info.rttMs : null;
      const minute = Math.floor(now/60000);
      if (prev?.minute !== minute || (prev?.rtt == null && rtt != null)) {
        this.sql.exec("INSERT OR REPLACE INTO network_samples VALUES (?,?,?)", id, minute, rtt);
      }
      this.seen.set(id, { id, capacity:parallel?4:1, minute, rtt, ws, capture: info.capture === true, last_seen: now, busy: state, admin, build: typeof info.build==="string" && /^[0-9][a-zA-Z0-9.-]{0,47}$/.test(info.build)?info.build:null, paused:info.paused===true, persisted: write ? now : prev.persisted });
      if (write)
        this.sql.exec(
          "INSERT INTO devices VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,busy=excluded.busy",
          id,
          now,
          state
        );
      if (idleSession && proof?.session === idleSession && !proof.checked && now - proof.since >= IDLE_PROOF_MS) {
        this.sql.exec("UPDATE idle_proofs SET checked=1 WHERE device=?",id);
        this.sql.exec("UPDATE jobs SET state='uncertain' WHERE device=? AND state='claimed' AND created<=?", id, now - IDLE_PROOF_MS);
        for (const [key,preview] of this.previews)
          if (preview.device===id && !Array.from(this.sql.exec("SELECT id FROM jobs WHERE id=? AND state='claimed'",key)).length)
            this.previews.delete(key);
      }
      if (info.paused===true || (busy && (!parallel || info.activeJobIds.length>=4))) return null;
      const j = Array.from(
        this.sql.exec(
          "SELECT id,tool,args,created FROM jobs WHERE device=? AND state='queued' AND created>? ORDER BY created LIMIT 1",
          id,
          now - QUEUE_TTL
        )
      )[0];
      if (!j) return null;
      const running=Array.from(this.sql.exec("SELECT id,tool,args FROM jobs WHERE device=? AND state='claimed'",id));
      if (running.length && (!parallel || running.length>=4 ||
          !running.every(row=>info.activeJobIds.includes(row.id)) ||
          !compatible(j.tool,JSON.parse(j.args),running))) return null;
      // A poll that hands out work cannot serve as an idle confirmation for that work.
      if (idleSession || proof) this.sql.exec("DELETE FROM idle_proofs WHERE device=?",id);
      if (Object.hasOwn(adminTools, j.tool)) {
        if (admin !== ADMIN_PROTOCOL) return null;
        this.sql.exec("UPDATE jobs SET state='claimed',args='{}' WHERE id=?", j.id);
      } else {
        this.sql.exec("UPDATE jobs SET state='claimed' WHERE id=?", j.id);
      }
      this.sql.exec("INSERT INTO timings VALUES (?,?,?,?,NULL,NULL)", j.id, id, now, Math.max(0, now-j.created));
      return { ...(parallel ? {parallel:true} : {}), id: j.id, tool: j.tool, args: JSON.parse(j.args) };
    });
  }
  async finish(id, jobId, result, executionMs) {
    if (
      typeof jobId !== "string" ||
      !Array.isArray(result?.content) ||
      JSON.stringify(result).length > 1500000
    )
      return false;
    const ok = this.ctx.storage.transactionSync(() => {
      const j = Array.from(
        this.sql.exec(
          "SELECT id,state FROM jobs WHERE id=? AND device=? AND state IN ('claimed','uncertain','done') AND created>?",
          jobId,
          id,
          Date.now() - EXECUTION_TTL
        )
      )[0];
      if (!j) return false;
      if (j.state === "claimed" || j.state === "uncertain") {
        this.sql.exec("UPDATE jobs SET state='done',result=? WHERE id=?", JSON.stringify(result), jobId);
        const ms = Number.isSafeInteger(executionMs) && executionMs >= 0 && executionMs <= EXECUTION_TTL ? executionMs : null;
        this.sql.exec("UPDATE timings SET finished=?,execution=? WHERE id=?", Date.now(), ms, jobId);
      }
      return true;
    });
    if (ok) this.previews.delete(jobId);
    if (ok) this.waiters.get(jobId)?.();
    return ok;
  }
  async queue(target, name, args) {
    const list = await this.list();
    if (!target) {
      const online = list.filter((x) => x.online);
      if (online.length !== 1) throw Error("Select one online device explicitly");
      target = online[0].device;
    }
    if (list.some(x=>x.device===target && x.paused)) throw Error("Agent paused");
    if (!list.some((x) => x.device === target && x.online)) throw Error("Device offline: " + target);
    const queued = this.ctx.storage.transactionSync(() => {
      if (Object.hasOwn(args, "capture_after_ms") && !this.seen.get(target)?.capture)
        throw Error("Для снимка после действия обновите агент");
      if (Object.hasOwn(adminTools, name) && this.seen.get(target)?.admin !== ADMIN_PROTOCOL)
        throw Error("Wait for the updated agent to check in: " + target);
      this.expire(Date.now());
      const outstanding = Array.from(
        this.sql.exec(
          "SELECT id,tool,args FROM jobs WHERE device=? AND state IN ('queued','claimed') AND created>? LIMIT 4",
          target,
          Date.now() - EXECUTION_TTL
        )
      );
      if (outstanding.length && (outstanding.length >= (this.seen.get(target)?.capacity ?? 1)
          || !compatible(name,args,outstanding))) throw Error("Device already has a pending command");
      const id = crypto.randomUUID();
      this.sql.exec(
        "INSERT INTO jobs VALUES (?,?,?,?,?,?,NULL)",
        id,
        target,
        name,
        JSON.stringify(args),
        "queued",
        Date.now()
      );
      return id;
    });
    for (const socket of this.ctx.getWebSockets?.(target) ?? []) {
      try { socket.send("ready"); } catch { /* poll fallback */ }
    }
    return queued;
  }
  result(id) {
    return this.ctx.storage.transactionSync(() => {
      const r = Array.from(this.sql.exec("SELECT state,result FROM jobs WHERE id=?", id))[0];
      if (r?.state !== "done") return null;
      return JSON.parse(r.result);
    });
  }
  async waitResult(id) {
    const existing = this.result(id);
    if (existing) return existing;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        resolve(null);
      }, project.timing.waitMs);
      this.waiters.set(id, () => {
        clearTimeout(timer);
        this.waiters.delete(id);
        try {
          resolve(this.result(id));
        } catch (e) {
          reject(e);
        }
      });
    });
  }
  expire(now) {
    for (const [device,p] of this.previews) if(now-p.at>EXECUTION_TTL) this.previews.delete(device);
    this.sql.exec(
      "UPDATE jobs SET state='expired',args=CASE WHEN tool='file_write_chunk' THEN '{}' ELSE args END WHERE state='queued' AND created<=?",
      now - QUEUE_TTL
    );
    this.sql.exec("UPDATE jobs SET state='uncertain' WHERE state='claimed' AND created<=?", now - EXECUTION_TTL);
  }
  status(id) {
    return this.ctx.storage.transactionSync(() => {
      this.expire(Date.now());
      const now = Date.now();
      const row = Array.from(this.sql.exec(
        "SELECT id,device,tool,state,created,result FROM jobs WHERE id=? AND created>? AND (tool<>'file_read_chunk' OR state<>'done' OR created>=?)",
        id, now - RESULT_TTL, now - FILE_CHUNK_TTL
      ))[0];
      if (!row) return null;
      const result = row.state === "done" ? JSON.parse(row.result) : null;
      return { id: row.id, device: row.device, tool: row.tool,
        state: row.state === "done" ? (result?.isError ? "failed" : "succeeded") : row.state,
        created: new Date(row.created).toISOString(), result };
    });
  }
  async cancel(id) {
    return this.ctx.storage.transactionSync(() => {
      this.sql.exec("UPDATE jobs SET state='cancelled',args='{}' WHERE id=? AND state='queued'", id);
      return Array.from(this.sql.exec("SELECT state FROM jobs WHERE id=?", id))[0]?.state === "cancelled";
    });
  }
}

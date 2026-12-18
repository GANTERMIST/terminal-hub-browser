// Демо: Это очередь заданий и их ответов. Она похожа на список заказов: новый заказ ждёт, его берут в работу, потом отмечают готовым.
// Демо: Список хранится в SQLite — базе данных, которая остаётся у облачного сервера.
import { DurableObject } from "cloudflare:workers";
import { range, offset, minute } from "./range.mjs";

import { devices } from "../devices.mjs";
import { ADMIN_PROTOCOL, adminTools } from "../admin-tools.mjs";

import project from "../agent/project.json" with {type:"json"};
const QUEUE_TTL = project.timing.queuedMs;
const IDLE_PROOF_MS = Math.max(10000, 2 * project.timing.pollMs);
const SESSION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
// Старые агенты сообщают четыре слота. С новыми согласуем меньший из двух пределов.
const LEGACY_CAPACITY = 4;
const MAX_CAPACITY = Number.isSafeInteger(project.maxParallelJobs)
  ? Math.max(1, Math.min(20, project.maxParallelJobs))
  : LEGACY_CAPACITY;
const EXECUTION_TTL = 2 * 60 * 60_000;
const RESULT_TTL = 24 * 60 * 60_000;
const METRICS_TTL = 30 * 86400000;
const FILE_CHUNK_TTL = 10 * 60_000;

// Не запускаем одновременно операции над одним интерактивным рабочим столом.
const independent = new Set(["git_version","powershell_version","disk_free","system_status","cpu_info",
  "memory_info","uptime","disk_usage","battery_status","network_status","display_info","connection_diagnostics",
  "list_local_mcp","powershell_run"]);
// Демо: На вход получает «tool», «args». Для работы обращается к «SESSION_ID.test», «args.session_id.toLowerCase», «args.transfer_id.toLowerCase». Ответ передаётся туда, откуда вызвали функцию.
function lane(tool,args) {
  if (independent.has(tool)) return "independent";
  if (["read_process_output","interact_with_process","terminate_process"].includes(tool))
    return SESSION_ID.test(args.session_id ?? "") ? "terminal:"+args.session_id.toLowerCase() : "exclusive";
  if (["file_read_chunk","file_write_chunk","file_commit","file_close"].includes(tool))
    return SESSION_ID.test(args.transfer_id ?? "") ? "file:"+args.transfer_id.toLowerCase() : "exclusive";
  if (tool === "directory_list") return "independent";
  if (tool === "start_process" || tool === "list_sessions") return "independent";
  if (tool === "call_local_mcp" && typeof args.source === "string" &&
      !["browser","browseros","browseros-codex","my_codex_browser","browseros-neo","soundcraft","artcraft","codex"].includes(args.source))
    return "mcp:"+args.source;
  return "exclusive";
}
// Для занятых сеансов и передач достаточно отпечатка UUID. Аргументы удаляются при выдаче.
// Демо: На вход получает «tool», «args». Для работы обращается к «lane», «crypto.subtle.digest», «encode». Ответ передаётся туда, откуда вызвали функцию.
async function scopeFor(tool, args) {
  const key = lane(tool, args);
  if (!key.startsWith("terminal:") && !key.startsWith("file:")) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}
// Демо: На вход получает «key», «others». Ответ передаётся туда, откуда вызвали функцию.
function compatible(key,others) {
  return others.every(row=>{
    const other=row.scope ?? lane(row.tool,JSON.parse(row.args));
    return key!=="exclusive" && other!=="exclusive" && (key==="independent" || key!==other);
  });
}

export class TerminalHub extends DurableObject {
  // Демо: На вход получает «ctx», «env». Для работы обращается к «Map», «this.sql.exec», «Array.from».
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.previews = new Map();
    this.seen = new Map();
    this.waiters = new Map();
    this.lastCleanup = 0;
    this.networkHistory = new Map();
    this.commandHistory = new Map();
    this.sql.exec("CREATE TABLE IF NOT EXISTS network_samples (device TEXT, minute INTEGER, rtt INTEGER, PRIMARY KEY(device,minute))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS timings (id TEXT PRIMARY KEY, device TEXT, claimed INTEGER, queued INTEGER, finished INTEGER, execution INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS tool_metrics (id TEXT PRIMARY KEY, tool TEXT NOT NULL, outcome INTEGER NOT NULL, finish_attempts INTEGER NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS timings_device_finished ON timings(device,finished)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connections (device TEXT, opened INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS connections_opened ON connections(opened)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS connections_device_opened ON connections(device,opened)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS timings_claimed ON timings(claimed)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS network_minute ON network_samples(minute)");
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY,last_seen INTEGER NOT NULL,busy INTEGER NOT NULL)"
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,device TEXT NOT NULL,tool TEXT NOT NULL,args TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,result TEXT)"
    );
    this.sql.exec("CREATE TABLE IF NOT EXISTS job_scopes (id TEXT PRIMARY KEY,scope TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS metrics_migrations (version INTEGER PRIMARY KEY)");
    if (!Array.from(this.sql.exec("SELECT version FROM metrics_migrations WHERE version=1")).length) {
      this.sql.exec("INSERT OR IGNORE INTO tool_metrics SELECT timings.id,jobs.tool,CASE WHEN json_valid(jobs.result) AND json_extract(jobs.result,'$.isError')=1 THEN 1 ELSE 0 END,1 FROM timings JOIN jobs ON jobs.id=timings.id WHERE timings.finished IS NOT NULL");
      this.sql.exec("INSERT OR IGNORE INTO metrics_migrations VALUES (1)");
    }
    this.sql.exec("CREATE TABLE IF NOT EXISTS panel_sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS paused_devices (id TEXT PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS claim_sessions (device TEXT PRIMARY KEY,session TEXT,sequence INTEGER,snapshot TEXT,since INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_device_state_created ON jobs(device,state,created)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_state_created ON jobs(state,created)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS jobs_done_chunks_created ON jobs(created) WHERE tool='file_read_chunk' AND state='done'");
  }
  // Демо: Сохраняем отпечаток браузерной сессии и время её истечения.
  openPanel(digest, expires) {
    this.sql.exec("DELETE FROM panel_sessions WHERE expires <= ?", Date.now());
    this.sql.exec("INSERT INTO panel_sessions VALUES (?, ?)", digest, expires);
  }
  // Демо: Удаляем запись сессии панели при выходе.
  closePanel(digest) {
    this.sql.exec("DELETE FROM panel_sessions WHERE digest = ?", digest);
  }
  // Демо: Проверяем, что сессия существует и не истекла.
  hasPanel(digest) {
    return Array.from(this.sql.exec(
      "SELECT 1 FROM panel_sessions WHERE digest = ? AND expires > ?", digest, Date.now()
    )).length === 1;
  }
  // Демо: На вход получает «req». Для работы обращается к «toLowerCase», «Response», «Object.values». Ответ передаётся туда, откуда вызвали функцию.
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
  // Демо: На вход получает «socket», «message». Для работы обращается к «this.ctx.getTags», «socket.close», «Number.isSafeInteger». Ответ передаётся туда, откуда вызвали функцию.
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
  // Демо: Складываем законченные задания в группы по времени, например по минутам.
  // Демо: Из каждой группы получаем одну точку графика вместо длинного списка отдельных команд.
  #commandSummary(device, since, end, interval, size, indexOf) {
    const cached = this.commandHistory.get(device);
    if (cached && cached.since <= since && since <= cached.end && cached.oldest >= since &&
        cached.interval === interval && cached.end <= end) {
      if (cached.end === end || !Array.from(this.sql.exec(
        "SELECT 1 FROM timings WHERE device=? AND finished>=? AND finished<? LIMIT 1", device, cached.end, end
      )).length) {
        const shift = -indexOf(cached.since);
        if (shift || cached.summary.commands.length !== size) {
          const commands = cached.summary.commands.slice(shift);
          while (commands.length < size) commands.push({count:0, avg:null, p95:null, queue:null, execution:null, transfer:null});
          cached.summary = {...cached.summary, commands};
        }
        cached.since = since;
        cached.end = end;
        return cached.summary;
      }
    }
    const buckets = Array.from({length:size}, () => ({ totals:[], sum:0, queue:0, execution:0, known:true }));
    const totals = [];
    let last, sum = 0, oldest = Infinity;
    const perTool = new Map();
    let errors = 0, retries = 0;
    for (const sample of this.sql.exec(
      "SELECT tool,outcome,finish_attempts,queued,execution,finished,finished-claimed+queued AS total FROM timings LEFT JOIN tool_metrics USING(id) WHERE device=? AND finished>=? AND finished<? ORDER BY finished DESC",
      device, since, end
    )) {
      last ??= sample;
      oldest = sample.finished;
      const bucket = buckets[indexOf(sample.finished)];
      bucket.totals.push(sample.total);
      totals.push(sample.total);
      sum += sample.total;
      bucket.sum += sample.total;
      bucket.queue += sample.queued;
      let metric = perTool.get(sample.tool ?? "unknown");
      if (!metric) perTool.set(sample.tool ?? "unknown", metric = { count:0, errors:0, retries:0, totals:[], sum:0 });
      metric.count++;
      metric.totals.push(sample.total);
      metric.sum += sample.total;
      if (sample.outcome === 1) { metric.errors++; errors++; }
      const repeated = Math.max(0, (sample.finish_attempts ?? 1) - 1);
      metric.retries += repeated;
      retries += repeated;
      if (sample.execution == null || sample.total < sample.queued + sample.execution) bucket.known = false;
      else bucket.execution += sample.execution;
    }
    // Демо: На вход получает «values». Для работы обращается к «Math.ceil». Ответ передаётся туда, откуда вызвали функцию.
    const percentile = values => values.sort((left,right) => left-right)[Math.ceil(values.length*0.95)-1] ?? null;
    const commands = buckets.map(bucket => {
      const count = bucket.totals.length;
      // Демо: На вход получает «value». Для работы обращается к «Math.round». Ответ передаётся туда, откуда вызвали функцию.
      const mean = value => count ? Math.round(value/count) : null;
      return { count, avg:mean(bucket.sum), p95:percentile(bucket.totals), queue:mean(bucket.queue),
        execution:bucket.known ? mean(bucket.execution) : null,
        transfer:bucket.known ? mean(bucket.sum-bucket.queue-bucket.execution) : null };
    });
    const count = totals.length;
    const tools = [...perTool.entries()].map(([tool, metric]) => ({
      tool, count:metric.count, errors:metric.errors, retries:metric.retries,
      average:Math.round(metric.sum/metric.count), p95:percentile(metric.totals),
    })).sort((a,b) => b.count-a.count || a.tool.localeCompare(b.tool));
    const summary = { commands, last, count, average:count ? Math.round(sum/count) : null,
      p95:percentile(totals), errors, retries, tools };
    this.commandHistory.set(device, { since, end, interval, oldest, summary });
    return summary;
  }
  // Демо: Собираем по устройствам команды, задержки и переподключения для графиков.
  async dashboard(period="hour", includeConnections=true) {
    const now = Date.now();
    const {step:minutes,interval,from:since,to:end,first,start,size} = range(period,now);
    // Демо: На вход получает «time». Для работы обращается к «Math.floor». Ответ передаётся туда, откуда вызвали функцию.
    const indexOf = time => Math.floor((time+offset*minute)/interval)-first;
    return (await this.list()).map(row => {
      const current = this.seen.get(row.device);
      const summary = this.#commandSummary(row.device, since, end, interval, size, indexOf);
      const network = Array(size).fill(null);
      const cacheKey = row.device + ":" + interval;
      const fromMinute=Math.floor(since/minute), toMinute=Math.ceil(end/minute)-1;
      // Демо: На вход получает «from», «to». Для работы обращается к «Array.from», «this.sql.exec». Ответ передаётся туда, откуда вызвали функцию.
      const readNetwork = (from,to) => from>to?[]:Array.from(this.sql.exec(
        "SELECT CAST((minute + ?) / ? AS INTEGER) AS bucket, ROUND(AVG(rtt)) AS rtt FROM network_samples WHERE device=? AND minute BETWEEN ? AND ? GROUP BY bucket",
        offset,minutes,row.device,from,to
      ));
      const leftEnd=Math.min(toMinute,(first+1)*minutes-offset-1);
      const rightStart=(first+size-1)*minutes-offset;
      const innerFrom=leftEnd+1, innerTo=rightStart-1;
      let history=this.networkHistory.get(cacheKey);
      if(history?.from!==innerFrom || history?.to!==innerTo){
        history={from:innerFrom,to:innerTo,rows:readNetwork(innerFrom,innerTo)};
        this.networkHistory.set(cacheKey,history);
      }
      const edges=[...readNetwork(fromMinute,leftEnd),...readNetwork(Math.max(leftEnd+1,rightStart),toMinute)];
      for(const point of [...history.rows,...edges]){
        const i=point.bucket-first;
        if(i>=0&&i<size)network[i]={rtt:point.rtt};
      }
      const data = {...row, ...summary, start, interval, since, end, sampledAt:now, network,
        rtt: current?.rtt, ws: current?.ws && row.notifications };
      if (!includeConnections) return data;
      const reconnects = Array(size).fill(0);
      const links = Array(24).fill(0);
      for (const point of this.sql.exec("SELECT opened FROM connections WHERE device=? AND opened>=? AND opened<=?",row.device,Math.min(since,now-86400000),now)) {
        if (point.opened > now-86400000) links[23-Math.floor((now-point.opened)/3600000)]++;
        if (point.opened >= since && point.opened < end) reconnects[indexOf(point.opened)]++;
      }
      const opens = links.reduce((sum,n) => sum+n,0);
      return {...data, links, reconnects, opens};
    });
  }
  // Демо: На вход получает «socket», «code». Для работы обращается к «socket.close».
  webSocketClose(socket,code) { socket.close(1000); }
  webSocketError() {}
  // Демо: На вход получает «device», «id», «preview». Для работы обращается к «Array.from», «this.sql.exec», «Date.now». Ответ передаётся туда, откуда вызвали функцию.
  progress(device,id,preview) {
    if(typeof preview!=="string" || preview.length>2048 || typeof id!=="string") return false;
    const row=Array.from(this.sql.exec("SELECT id FROM jobs WHERE device=? AND id=? AND state='claimed' AND tool IN ('powershell_run','read_process_output') AND created>?",device,id,Date.now()-EXECUTION_TTL))[0];
    if(!row) return false;
    this.previews.set(id,{device,id,preview,at:Date.now()});
    return true;
  }
  // Демо: На вход получает «id». Для работы обращается к «this.status». Ответ передаётся туда, откуда вызвали функцию.
  output(id) {
    const job=this.status(id);
    if(!job) return {state:"not_found"};
    const p=this.previews.get(id);
    return {state:job.state,preview:job.state==="claimed" && p?.id===id ? p.preview:null, result:job.result};
  }
  // Демо: На вход получает «withSpeed», «period», «includeConnections». Для работы обращается к «this.dashboard», «Date.now», «Map». Ответ передаётся туда, откуда вызвали функцию.
  async list(withSpeed = false, period="hour", includeConnections=true) {
    if (withSpeed === true) return this.dashboard(period, includeConnections);
    const now = Date.now();
    const rows = new Map(Array.from(this.sql.exec("SELECT devices.*,paused_devices.id IS NOT NULL AS paused FROM devices LEFT JOIN paused_devices USING(id)"), row => [row.id, row]));
    const pending = new Map();
    for (const job of this.sql.exec("SELECT id,device,state,created FROM jobs WHERE (state='queued' AND created>?) OR (state='claimed' AND created>?) ORDER BY created,rowid", now-QUEUE_TTL, now-EXECUTION_TTL)) {
      if (!pending.has(job.device)) pending.set(job.device, []);
      pending.get(job.device).push({id:job.id, state:job.state, age_ms:Math.max(0, now-job.created)});
    }
    return devices.map((id) => {
      const r = this.seen.get(id) ?? rows.get(id);
      const jobs = pending.get(id) ?? [];
      return {
        device: id,
        online: !!r && now - r.last_seen < project.timing.offlineMs,
        busy: !!r?.busy, build:r?.build ?? null, paused:!!r?.paused, notifications:!!this.ctx.getWebSockets?.(id).length,
        last_seen: r ? new Date(r.last_seen).toISOString() : null,
        pending_job: jobs[0] ?? null, pending_jobs: jobs, capacity:r?.capacity ?? 1,
      };
    });
  }
  // Демо: На вход получает «id», «busy», «admin», «info», «ws». Для работы обращается к «Date.now», «this.ctx.storage.transactionSync», «this.commandHistory.clear». Ответ передаётся туда, откуда вызвали функцию.
  async poll(id, busy, admin, info={}, ws=false) {
    const now = Date.now();
    const cleanup = now - this.lastCleanup >= 60000;
    const uncertain = [];
    let observation, removedTimings;
    const job = this.ctx.storage.transactionSync(() => {
      const prev = this.seen.get(id);
      const owner = prev ? prev.owner : Array.from(this.sql.exec("SELECT * FROM claim_sessions WHERE device=?", id))[0];
      const session = typeof info.jobSession === 'string' && SESSION_ID.test(info.jobSession) ? info.jobSession : null;
      const sequence = Number.isSafeInteger(info.pollSequence) && info.pollSequence > 0 ? info.pollSequence : null;
      const sameSession = session && owner?.session === session;
      if (info.pollSequence !== undefined && (!session || sequence == null)) return null;
      if (sameSession && owner.sequence != null && (sequence == null || sequence <= owner.sequence)) return null;
      if (session && prev?.session === session && prev.sequence != null && (sequence == null || sequence <= prev.sequence)) return null;
      if (cleanup) {
        this.expire(now);
        this.sql.exec("DELETE FROM network_samples WHERE minute<?", Math.floor((now-METRICS_TTL)/60000));
        removedTimings = this.sql.exec("DELETE FROM timings WHERE claimed<?", now-METRICS_TTL).rowsWritten;
        this.sql.exec("DELETE FROM tool_metrics WHERE NOT EXISTS (SELECT 1 FROM timings WHERE timings.id=tool_metrics.id)");
        this.sql.exec("DELETE FROM connections WHERE opened<?", now-METRICS_TTL);
        this.sql.exec("DELETE FROM jobs WHERE created < ?", now - RESULT_TTL);
        this.sql.exec("DELETE FROM job_scopes WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.id=job_scopes.id AND state IN ('queued','claimed'))");
        this.sql.exec("DELETE FROM jobs WHERE tool='file_read_chunk' AND state='done' AND created < ?", now - FILE_CHUNK_TTL);
      }
      const state = busy ? 1 : 0;
      const write = !prev || prev.busy !== state || now - prev.persisted >= 20000;
      const wasPaused = prev?.paused ?? !!Array.from(this.sql.exec("SELECT 1 FROM paused_devices WHERE id=?", id)).length;
      const modernCapacity = Number.isSafeInteger(info.maxCapacity) && info.maxCapacity >= 1 && info.maxCapacity <= 20;
      const agreed = Math.min(MAX_CAPACITY, modernCapacity ? info.maxCapacity : LEGACY_CAPACITY);
      const reportedCapacity = modernCapacity
        ? ([LEGACY_CAPACITY, agreed].includes(info.capacity) ? Math.min(info.capacity, agreed) : 0)
        : (info.maxCapacity === undefined && info.capacity === LEGACY_CAPACITY ? agreed : 0);
      const parallel = reportedCapacity > 0 && Array.isArray(info.activeJobIds) &&
        info.activeJobIds.length<=reportedCapacity &&
        new Set(info.activeJobIds).size===info.activeJobIds.length &&
        info.activeJobIds.every(id=>typeof id==="string" && SESSION_ID.test(id)) &&
        busy===(info.activeJobIds.length>0) && (info.activeJobIds[0]??null)===info.activeJobId;
      const legacyIdle = !busy && info.capacity == null && info.activeJobIds == null && info.activeJobId === null;
      const advertisesCapacity = Object.hasOwn(info, "capacity") || Object.hasOwn(info, "maxCapacity");
      const malformed = (advertisesCapacity && !parallel) || (info.busy !== undefined && info.busy !== busy) ||
        (info.paused !== undefined && typeof info.paused !== 'boolean');
      const paused = info.paused === true || (wasPaused && (info.paused !== false || malformed));
      const active = parallel ? info.activeJobIds : [];
      const claims = !prev?.claims || cleanup ? Array.from(this.sql.exec(
        "SELECT id FROM jobs WHERE device=? AND state='claimed' AND created>?", id, now-EXECUTION_TTL
      ), row => row.id) : [...prev.claims];
      if (claims.length && owner?.session && !sameSession) {
        if (info.paused === true && !wasPaused) {
          this.sql.exec("INSERT INTO paused_devices VALUES (?)", id);
          if (prev) observation = {...prev, paused:true};
        }
        if (owner.snapshot != null) {
          this.sql.exec("UPDATE claim_sessions SET snapshot=NULL,since=NULL WHERE device=?", id);
          if (prev) observation = {...(observation ?? prev), owner:{...owner, snapshot:null, since:null}};
        }
        return null;
      }
      if (paused !== wasPaused) this.sql.exec(paused ? "INSERT INTO paused_devices VALUES (?)" : "DELETE FROM paused_devices WHERE id=?", id);
      const rtt = Number.isSafeInteger(info.rttMs) && info.rttMs >= 0 && info.rttMs < 60000 ? info.rttMs : null;
      const minute = Math.floor(now/60000);
      if (prev?.minute !== minute || (prev?.rtt == null && rtt != null)) {
        this.sql.exec("INSERT OR REPLACE INTO network_samples VALUES (?,?,?)", id, minute, rtt);
      }
      const loadLimit = modernCapacity && Number.isSafeInteger(info.loadLimit) && info.loadLimit >= 1
        ? Math.min(agreed,info.loadLimit) : agreed;
      const availableCapacity = parallel ? loadLimit : 1;
      observation = { id, owner, claims, session, sequence, capacity:availableCapacity, minute, rtt, ws, capture: info.capture === true, last_seen: now, busy: state, admin, build: typeof info.build==="string" && /^[0-9][a-zA-Z0-9.-]{0,47}$/.test(info.build)?info.build:null, paused, persisted: write ? now : prev.persisted };
      if (write)
        this.sql.exec(
          "INSERT INTO devices VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,busy=excluded.busy",
          id,
          now,
          state
        );
      // Демо: На вход получает «snapshot», «since». Для работы обращается к «this.sql.exec».
      const saveOwner = (snapshot = null, since = null) => {
        this.sql.exec("INSERT OR REPLACE INTO claim_sessions VALUES (?,?,?,?,?)", id, session, sequence, snapshot, since);
        observation.owner = {session, sequence, snapshot, since};
      };
      const valid = !paused && !malformed && (parallel || legacyIdle)
        && active.every(jobId => claims.includes(jobId));
      if (claims.length && (!valid || !sameSession)) {
        if (sameSession && (owner.snapshot != null || sequence != null)) saveOwner();
        return null;
      }
      if (claims.length > active.length) {
        if (busy && (sequence == null || owner.sequence == null)) {
          if (owner.snapshot != null) saveOwner();
          return null;
        }
        const snapshot = JSON.stringify([[...claims].sort(), [...active].sort()]);
        if (snapshot !== owner.snapshot || now - owner.since < IDLE_PROOF_MS) {
          if (snapshot !== owner.snapshot || sequence != null) saveOwner(snapshot, snapshot === owner.snapshot ? owner.since : now);
          return null;
        }
        for (const jobId of claims) {
          if (active.includes(jobId)) continue;
          this.sql.exec("UPDATE jobs SET state='uncertain' WHERE device=? AND id=? AND state='claimed'", id, jobId);
          uncertain.push(jobId);
        }
        observation.claims = [...active];
        saveOwner();
      } else if ((claims.length && (owner.snapshot != null || sequence != null)) || paused !== wasPaused) saveOwner();
      if (paused || malformed || (busy && (!parallel || active.length>=Math.min(reportedCapacity,availableCapacity)))) return null;
      const hint = parallel && info.queueHint === true;
      // Демо: Когда агент просит работу, ищем самое старое ожидающее задание для его устройства.
      // Демо: Смотрим ещё одну запись только для подсказки: есть ли что забрать следующим.
      const [j, next] = Array.from(
        this.sql.exec(
          "SELECT jobs.id,tool,args,created,scope FROM jobs LEFT JOIN job_scopes USING(id) WHERE device=? AND state='queued' AND created>? ORDER BY created,jobs.rowid LIMIT 2",
          id,
          now - QUEUE_TTL
        )
      );
      if (!j) return null;
      const running=Array.from(this.sql.exec("SELECT jobs.id,tool,args,scope FROM jobs LEFT JOIN job_scopes USING(id) WHERE device=? AND state='claimed' AND created>?",id,now-EXECUTION_TTL));
      if (parallel && running.length !== info.activeJobIds.length) return null;
      if (running.length && (!parallel || running.length>=reportedCapacity ||
          !running.every(row=>info.activeJobIds.includes(row.id)) ||
          !compatible(j.scope ?? lane(j.tool,JSON.parse(j.args)),running))) return null;
      if (running.length && !sameSession) return null;
      if (Object.hasOwn(adminTools, j.tool) && admin !== ADMIN_PROTOCOL) return null;
      if (observation.owner === owner) saveOwner();
      observation.claims.push(j.id);
      if (Object.hasOwn(adminTools, j.tool)) {
        this.sql.exec("UPDATE jobs SET state='claimed',args='{}' WHERE id=?", j.id);
      } else {
        this.sql.exec("UPDATE jobs SET state='claimed' WHERE id=?", j.id);
      }
      // Демо: Задание уже помечено как взятое в работу.
      // Демо: Записываем момент выдачи и время, которое оно провело в очереди.
      this.sql.exec("INSERT INTO timings VALUES (?,?,?,?,NULL,NULL)", j.id, id, now, Math.max(0, now-j.created));
      return { ...(parallel ? {parallel:true, ...(modernCapacity ? {capacity:agreed} : {})} : {}), ...(hint ? {more:!!next} : {}),
        id: j.id, tool: j.tool, args: JSON.parse(j.args) };
    });
    if (cleanup && removedTimings !== undefined) {
      this.lastCleanup = now;
      if (removedTimings) this.commandHistory.clear();
      for (const current of this.seen.values()) {
        if (current.claims?.length) current.claims = undefined;
      }
    }
    if (observation) this.seen.set(id, observation);
    for (const jobId of uncertain) {
      this.previews.delete(jobId);
      this.#settle(jobId, null);
    }
    return job;
  }
  // Демо: Компьютер прислал номер задания и ответ. Сверяем номер с устройством, которому отдали работу.
  // Демо: Так ответ одного ноутбука не попадёт в карточку задания другого.
  async finish(id, jobId, result, executionMs) {
    if (typeof jobId !== "string" || !Array.isArray(result?.content)) return false;
    const encoded = JSON.stringify(result);
    if (encoded.length > 1500000) return false;
    const previous = this.ctx.storage.transactionSync(() => {
      const j = Array.from(
        this.sql.exec(
          "SELECT id,state,tool,created FROM jobs WHERE id=? AND device=? AND state IN ('claimed','uncertain','done') AND created>?",
          jobId,
          id,
          Date.now() - EXECUTION_TTL
        )
      )[0];
      if (!j) return false;
      // Демо: Сохраняем ответ и отмечаем задание законченным.
      // Демо: Если тот же ответ придёт повторно, результат не заменяем. Считаем только повторную доставку.
      if (j.state === "claimed" || j.state === "uncertain") {
        this.sql.exec("UPDATE jobs SET state='done',result=? WHERE id=?", encoded, jobId);
        if (Object.hasOwn(adminTools, j.tool)) this.sql.exec("DELETE FROM job_scopes WHERE id=?", jobId);
        const ms = Number.isSafeInteger(executionMs) && executionMs >= 0 && executionMs <= EXECUTION_TTL ? executionMs : null;
        this.sql.exec("UPDATE timings SET finished=?,execution=? WHERE id=?", Date.now(), ms, jobId);
        this.sql.exec("INSERT INTO tool_metrics VALUES (?,?,?,1) ON CONFLICT(id) DO UPDATE SET outcome=excluded.outcome", jobId, j.tool, result.isError === true ? 1 : 0);
      } else {
        this.sql.exec("UPDATE tool_metrics SET finish_attempts=finish_attempts+1 WHERE id=?", jobId);
      }
      return j;
    });
    if (previous) this.commandHistory.delete(id);
    if (previous && previous.state !== 'done') {
      this.previews.delete(jobId);
      const current = this.seen.get(id);
      if (current?.claims) current.claims = current.claims.filter(claim => claim !== jobId);
      if (this.waiters.has(jobId)) {
        const expired = previous.tool === 'file_read_chunk' && previous.created < Date.now()-FILE_CHUNK_TTL;
        this.#settle(jobId, expired ? null : JSON.parse(encoded));
      }
    }
    return !!previous;
  }
  // Демо: Кладём в список работу для конкретного компьютера: имя инструмента, данные и новый номер.
  // Демо: Сначала у неё состояние queued, то есть «ждёт, пока ноутбук заберёт».
  async queue(target, name, args) {
    if (!target) {
      const online = (await this.list()).filter((x) => x.online);
      if (online.length !== 1) throw Error("Select one online device explicitly");
      target = online[0].device;
    }
    const scope = await scopeFor(name,args);
    const queued = this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const device = devices.includes(target) && (this.seen.get(target) ??
        Array.from(this.sql.exec("SELECT last_seen,paused_devices.id IS NOT NULL AS paused FROM devices LEFT JOIN paused_devices USING(id) WHERE devices.id=?", target))[0]);
      if (device?.paused) throw Error("Agent paused");
      if (!device || now-device.last_seen >= project.timing.offlineMs) throw Error("Device offline: " + target);
      if (Object.hasOwn(args, "capture_after_ms") && !this.seen.get(target)?.capture)
        throw Error("Для снимка после действия обновите агент");
      if (Object.hasOwn(adminTools, name) && this.seen.get(target)?.admin !== ADMIN_PROTOCOL)
        throw Error("Wait for the updated agent to check in: " + target);
      const outstanding = Array.from(
        this.sql.exec(
          "SELECT tool,args,scope FROM jobs LEFT JOIN job_scopes USING(id) WHERE device=? AND state IN ('queued','claimed') AND created>? AND (state='claimed' OR created>?) LIMIT ?",
          target, now - EXECUTION_TTL, now - QUEUE_TTL, MAX_CAPACITY + 1
        )
      );
      if (outstanding.length && (outstanding.length >= (this.seen.get(target)?.capacity ?? 1)
          || !compatible(scope ?? lane(name,args),outstanding))) throw Error("Device already has a pending command");
      const id = crypto.randomUUID();
      this.sql.exec(
        "INSERT INTO jobs VALUES (?,?,?,?,?,?,NULL)",
        id,
        target,
        name,
        JSON.stringify(args),
        "queued",
        now
      );
      if (scope) this.sql.exec("INSERT INTO job_scopes VALUES (?,?)", id, scope);
      return id;
    });
    // Демо: Посылаем ноутбуку короткое «есть работа». Саму команду в этот сигнал не кладём.
    // Демо: Услышав сигнал, ноутбук самостоятельно запрашивает задание.
    for (const socket of this.ctx.getWebSockets?.(target) ?? []) {
      try { socket.send("ready"); } catch { /* poll fallback */ }
    }
    return queued;
  }
  // Демо: На вход получает «id». Для работы обращается к «this.status». Ответ передаётся туда, откуда вызвали функцию.
  result(id) {
    return this.status(id)?.result ?? null;
  }
  // Демо: На вход получает «id». Для работы обращается к «this.status», «Promise». Ответ передаётся туда, откуда вызвали функцию.
  async waitResult(id) {
    const job = this.status(id);
    if (!job || !['queued','claimed'].includes(job.state)) return job?.result ?? null;
    return new Promise((resolve, reject) => {
      const listeners = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, listeners);
      const deadline = Date.now() + project.timing.waitMs;
      let timer;
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «listeners.delete», «this.waiters.delete».
      const remove = () => {
        listeners.delete(done);
        if (!listeners.size) this.waiters.delete(id);
      };
      // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «remove».
      const timeout = () => { remove(); resolve(null); };
      // Демо: На вход получает «value». Для работы обращается к «clearTimeout».
      const done = value => {
        clearTimeout(timer);
        resolve(value);
      };
      listeners.add(done);
      if (job.state === 'queued') {
        // Демо: Этот блок работы вызывается отдельно, без входных параметров. Для работы обращается к «this.status», «remove», «this.settle». Ответ передаётся туда, откуда вызвали функцию.
        const check = () => {
          let current;
          try { current = this.status(id); }
          catch (error) { remove(); reject(error); return; }
          if (!current || ['expired','cancelled','uncertain'].includes(current.state)) return this.#settle(id, null);
          if (current.result) return this.#settle(id, current.result);
          timer = setTimeout(timeout, Math.max(0, deadline-Date.now()));
        };
        timer = setTimeout(check, Math.max(0, Date.parse(job.created)+QUEUE_TTL-Date.now()));
      } else timer = setTimeout(timeout, project.timing.waitMs);
    });
  }
  // Демо: На вход получает «id», «value». Для работы обращается к «this.waiters.delete», «done».
  #settle(id, value) {
    const listeners = this.waiters.get(id);
    if (!listeners) return;
    this.waiters.delete(id);
    for (const done of listeners) done(value);
  }
  // Демо: На вход получает «now». Для работы обращается к «this.previews.delete», «this.sql.exec».
  expire(now) {
    for (const [device,p] of this.previews) if(now-p.at>EXECUTION_TTL) this.previews.delete(device);
    this.sql.exec(
      "UPDATE jobs SET state='expired',args=CASE WHEN tool='file_write_chunk' THEN '{}' ELSE args END WHERE state='queued' AND created<=?",
      now - QUEUE_TTL
    );
    this.sql.exec("UPDATE jobs SET state='uncertain' WHERE state='claimed' AND created<=?", now - EXECUTION_TTL);
  }
  // Демо: На вход получает «id». Для работы обращается к «Date.now», «Array.from», «this.sql.exec». Ответ передаётся туда, откуда вызвали функцию.
  status(id) {
    const now = Date.now();
    const row = Array.from(this.sql.exec(
      "SELECT id,device,tool,state,created,result FROM jobs WHERE id=? AND created>? AND (tool<>'file_read_chunk' OR state<>'done' OR created>=?)",
      id, now - RESULT_TTL, now - FILE_CHUNK_TTL
    ))[0];
    if (!row) return null;
    if (row.state === 'queued' && row.created <= now - QUEUE_TTL) {
      this.sql.exec("UPDATE jobs SET state='expired',args=CASE WHEN tool='file_write_chunk' THEN '{}' ELSE args END WHERE id=? AND state='queued'", id);
      row.state = 'expired';
      this.#settle(id, null);
    } else if (row.state === 'claimed' && row.created <= now - EXECUTION_TTL) {
      this.sql.exec("UPDATE jobs SET state='uncertain' WHERE id=? AND state='claimed'", id);
      row.state = 'uncertain';
      this.previews.delete(id);
      const current = this.seen.get(row.device);
      if (current) current.claims = undefined;
      this.#settle(id, null);
    }
    const result = row.state === "done" ? JSON.parse(row.result) : null;
    return { id: row.id, device: row.device, tool: row.tool,
      state: row.state === "done" ? (result?.isError ? "failed" : "succeeded") : row.state,
      created: new Date(row.created).toISOString(), result };
  }
  // Демо: На вход получает «id». Для работы обращается к «this.ctx.storage.transactionSync», «this.settle». Ответ передаётся туда, откуда вызвали функцию.
  async cancel(id) {
    const state = this.ctx.storage.transactionSync(() => {
      this.sql.exec("UPDATE jobs SET state=CASE WHEN created<=? THEN 'expired' ELSE 'cancelled' END,args='{}' WHERE id=? AND state='queued'", Date.now()-QUEUE_TTL, id);
      return Array.from(this.sql.exec("SELECT state FROM jobs WHERE id=?", id))[0]?.state;
    });
    if (state === 'cancelled' || state === 'expired') this.#settle(id, null);
    return state === 'cancelled';
  }
}

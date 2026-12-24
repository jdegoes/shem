// The worker pool's server checks (decision 598), test.sh's pool part, on a server of its own started with
// --restartable (scripts/golem-server.mjs): every one of the main component's 64 pooled workers is held, one worker is
// deleted by hand, the server is restarted, so nothing else may run beside them.
// - pool-workers-held: 64 calls of `fnlatch`, each holding its latch, run on 64 distinct pooled workers
//   (`ShemFunction("w-3-<j>-<i>")`): 63 triggered (`Prefer: respond-async`), one through the router awaited (W's).
// - pool-worker-deleted: W deleted by hand (REST DELETE) mid-run while every other worker is held and a call of `stamp`
//   waits for one: W's caller ends `Unavailable` `Unconfirmed` ("deleted during its run", `ran: true`; 500 with the
//   `unavailable` body, as Http.handler answers an `Unavailable` end, only `Exhausted` being 503) within DELETED_BOUND of
//   the deletion (the claim agent's watch, `wWatch`), W's slot no longer holds its call, and the waiting call gets
//   W's slot and runs on W made again (200, `stamp` reporting from W). Mutant `deleted-worker-call-hangs` (the watch
//   never ends a begun run whose worker is gone: W's caller does not end within its bound).
// - pool-worker-exhausted: with all 64 held again, a call of `stamp` waits for a worker and ends 503 `Unavailable`
//   `Exhausted{resource: "worker", limit: 64}`, `ran: false`, `Retry-After: 1`, between EXHAUSTED_MIN and
//   EXHAUSTED_MAX of its request's start, and never runs. Mutant `worker-exhausted-at-once` (the claim does not wait:
//   the call ends before EXHAUSTED_MIN).
// - pool-worker-replay: one worker free (X, the others held), REPLAY_RUNS calls of `price` on it (a function that
//   makes no agent), one at a time (its slot's generation rising by as many), the server's RSS over them said per 1000
//   runs, then X interrupted, resumed and asked (`timedLook`): the time said, with its oplog's length and its latest
//   snapshot (the oplog read a page at a time, only counted). pool-worker-replay-bound holds it to REPLAY_MAX only on Golem 1.6.5 or later,
//   and is skipped "waits on G61 (ticket 112)" before: on 1.6.4 a pooled worker may never snapshot, so its replay
//   grows with its history (decision 602), and this says what it costs.
// - pool-worker-restart-generation: one worker free (X, the others held), so every call runs on X: calls of `stamp`,
//   one at a time, until X's latest snapshot (every invocation, `WORKER_SNAPSHOT_EVERY`, decision 698) comes after its last
//   run; the server SIGKILLed and started again on its data; then a run addressed to X at the generation X last
//   accepted, triggered by hand, is refused by X itself (ShemLog `worker-stale`: "not past ..., the last it accepted")
//   and never runs. Mutant `worker-generation-unsnapshotted` (the worker's snapshot drops its last accepted
//   generation: X, restored from it, accepts the run, which its claim slot then refuses instead, so X's own refusal
//   never comes).
// - pool-workers-freed: every latch released, every claim agent's slots are free within FREED_BOUND.
// Bounds: measured on a server running this alone (ticket 32, 2026-12-19); each said at its constant.
//   node scripts/worker-pool.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import { restartServer } from "./restart-server.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { need } from "./env.mjs"
import { envelope } from "./envelope.mjs"
import { slotOf, workerOf, workerSlot } from "./pool-slots.mjs"
import { skipUnlessDeleting } from "./deletion.mjs"
import { sayEvery } from "./said-progress.mjs"
import { writeEvidence } from "./evidence.mjs"
import { items } from "./oplog-items.mjs"
import { logEntriesOf } from "./shem-log.mjs"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
/** The main component's pool (its default, `POOL_DEFAULTS`): 64 workers, claimed through 8 claim agents of 8 slots. */
const WORKERS = 64, CLAIM_AGENTS = 8
/** The router's budget for a request (`REQUEST_BUDGET`) and the claim's longest back-off (`WATCH_PACE`), as
 *  src/shem-golem.ts has them: an exhausted claim ends between the budget less one back-off and the budget, plus the
 *  answer's way back, 15 s at most, as router-checks allows its bounds. */
const REQUEST_BUDGET = 40_000, WATCH_PACE = 3_000
const EXHAUSTED_MIN = REQUEST_BUDGET - WATCH_PACE - 2_000, EXHAUSTED_MAX = REQUEST_BUDGET + 15_000
/** From the deletion to W's caller's answer: the claim agent's watch (every WATCH_PACE), its look at W's metadata, the
 *  end flushed to the call's inbox, the router's next read. Measured 2138 ms on a server running this alone
 *  (2026-12-19); at worst one watch period more: four watch periods. */
const DELETED_BOUND = 4 * WATCH_PACE
/** A latch's worker starting (Golem makes it: 71 s once under a full suite's load, deletion-replay's WORKER_STARTS). */
const LATCHED_BOUND = 180_000
/** Every slot freed once the latches are released: each run's end and its `wDone`, 64 of them at once. */
const FREED_BOUND = 60_000
/** The restarted server's start (golem-server's START_BOUND) and X's refusal after it (its replay first). */
const RESTART_BOUND = 300_000, REFUSED_BOUND = 120_000
/** Calls on X before its latest snapshot follows its last run: one snapshot every invocation (decision 698), so one at
 *  most; kept at 60, its bound before. */
const SNAPSHOT_RUNS = 60
/** Runs on one worker before its replay is measured (decision 591); and its bound where Golem counts `everyN` per agent
 *  (1.6.5): a worker restored from a snapshot at most one invocation behind (decision 698; 50 before), as timers-pending.mjs's REPLAY_MAX for a
 *  timer agent (four times the 187 ms it measured). Not yet measured for a worker on 1.6.5: this server is 1.6.4. */
const REPLAY_RUNS = 900, REPLAY_MAX = 750
/** A pooled worker's runs before it is retired, as src/shem-golem.ts's `WORKER_RETIRE` (ticket 32). REPLAY_RUNS and
 *  the restart check's SNAPSHOT_RUNS stay below it, so X is the same worker through both. */
const WORKER_RETIRE = 1000
/** What a worker keeps, at most, in oplog entries: its WORKER_RETIRE runs at the entries a run adds, measured on it,
 *  and a quarter more for Golem's own entries between runs (snapshots, a resume). */
const STORED_SLACK = 1.25
/** A retired worker deleting itself, from its last run's end: its closing work, then Golem's deletion. */
const RETIRED_GONE = 60_000
/** A step's bound where none is its own: 4 min, under the harness's 5 min silence limit (said every 30 s meanwhile). */
const STEP_MAX = 240_000

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`) }
}
const say = (s) => console.log(`# worker-pool: ${s}`)
/** Each step of a check, said as it begins and ends with its time (and every 30 s while it runs, `sayEvery`), and
 *  bounded by `ms`, under the harness's 5 min silence limit, so that a slow step fails by its name with its time, never
 *  as a hang (window7c: the replay check was silent 5 min after its 1000 runs, which step unknown). Kept in `steps` for
 *  the check's evidence. */
const steps = []
const step = async (name, ms, f) => {
  const t0 = Date.now()
  say(`step ${name}: begins`)
  const stop = sayEvery("worker-pool", `step ${name}`, () => undefined)
  let timer
  try {
    const v = await Promise.race([f(), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`step ${name}: not within ${ms} ms`)), ms) })])
    steps.push({ name, ms: Date.now() - t0 })
    say(`step ${name}: ${Date.now() - t0} ms`)
    return v
  } catch (e) { steps.push({ name, ms: Date.now() - t0, failed: String(e?.message ?? e).split("\n")[0] }); throw e }
  finally { clearTimeout(timer); stop() }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms, f) => {
  for (const by = Date.now() + ms; ; await sleep(250)) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    if (Date.now() > by) throw new Error(`${what}: not within ${ms} ms`)
  }
}
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 256 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
const post = async (path, body, headers = {}, ms = 120_000) => {
  const t = Date.now()
  try {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text(), headers: r.headers, ms: Date.now() - t }
  } catch (e) { return { status: 0, text: String(e), headers: new Headers(), ms: Date.now() - t } }
}
const noteOf = async (name) => {
  const r = await post(`/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`, undefined, {}, 60_000)
  if (r.status === 503) return undefined
  if (r.status !== 200) throw new Error(`hbnote get ${name}: ${r.status} ${r.text.slice(0, 200)}`)
  const v = JSON.parse(r.text)
  return v === "" ? undefined : v
}
/** A latch's promise completed through Golem's REST API (`complete`), not by a function call: with every pooled worker
 *  held, `releasepromise` would wait for one, and end `Exhausted`. The promise id as `fnlatch` notes it. */
const releaseFromOutside = async (note) => {
  const o = JSON.parse(await noteOf(`${note}-latch`))
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(o.agent)}/complete`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ oplogIdx: Number(o.at), data: [] }), signal: AbortSignal.timeout(60_000) })
  const text = await r.text()
  assert.equal(r.status, 200, `the REST complete of ${note}'s latch: ${text.slice(0, 300)}`)
}
/** A latch call's worker once it holds its latch (its `-callee` note, then its `-latch`). */
const latched = async (note) => {
  const callee = await until(`${note}'s worker started`, LATCHED_BOUND, () => noteOf(`${note}-callee`))
  await until(`${note} on its latch`, 60_000, () => noteOf(`${note}-latch`))
  return String(callee).replace(/^[^/]*\//, "")
}
/** What `stamp`'s runs reported to `TriggerLog(<tag>)`. */
const stamped = async (tag) => {
  const r = await golem(["agent", "invoke", "-L", "--format", "json", `TriggerLog("${tag}")`, "list"])
  const line = r.out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`TriggerLog ${tag}: ${r.err.slice(-300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value).map((e) => typeof e === "string" ? JSON.parse(e) : e)
    .map((e) => ({ ...e, agent: String(e.agent).replace(/^[^/]*\//, "") }))
}
/** Every held worker slot of the main component's claim agents: `{ worker, call }`. */
const heldSlots = async () => (await Promise.all(Array.from({ length: CLAIM_AGENTS }, async (_, j) => {
  const r = await golem(["agent", "invoke", "-L", "--format", "json", `ShemInbox("wpool-3-${j}")`, "workers"])
  const line = r.out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`wpool-3-${j} workers: ${r.err.slice(-300)}`)
  const { incarnation, workers } = JSON.parse(JSON.parse(line).resultJson.value.value)
  return Object.entries(workers).map(([i, w]) => ({ worker: workerOf(j, Number(i), w.r ?? 0), incarnation, ...w }))
}))).flat()
/** The server's RSS samples (golem-server.mjs's rss.log, SHEM_GOLEM_RSS_LOG) from `since` on: [ms, bytes]. */
const rssSince = (since) => !process.env.SHEM_GOLEM_RSS_LOG ? [] : readFileSync(process.env.SHEM_GOLEM_RSS_LOG, "utf8").split("\n").filter(Boolean)
  .map((l) => { const [t, b] = l.split(" "); return [Date.parse(t), Number(b)] }).filter(([t]) => t >= since)
const gib = (b) => `${(b / 2 ** 30).toFixed(2)} GiB`
const rssNow = () => { const r = rssSince(0); return r.length === 0 ? "unknown" : gib(r.at(-1)[1]) }
const typeOf = (e) => e.entry?.type ?? e.entryType ?? e.type ?? ""
const indexOf = (e) => Number(e.oplogIndex ?? e.index ?? 0)
/** An agent of the main component's REST oplog, read a page at a time and kept only as counts: its entries, by type,
 *  and the index of its latest snapshot and of its latest invocation's start (undefined: none). A worker that never
 *  snapshots (G61) has an oplog that grows with every run: read whole, 1000 runs' of it took more than node's 4 GB heap
 *  (t19, ticket 32). A page that fails throws. */
/** An agent's oplog from `from` on (ticket 32's ruling 5: a pooled worker's whole oplog, about 2.7 MB a call, 2.7 GB
 *  after 1000 runs, took more than STEP_MAX to read, and a read with no step bound hung its check): its entries
 *  counted by type, its latest snapshot and its latest invocation's start. Mutant `oplog-from-0` (SHEM_WP_MUTANT) reads
 *  from the start, as before, and fails by its step's bound, by name. A read whose step gave up stops (`stopped`). */
const oplogCounts = async (agent, from, stopped = () => false) => {
  const out = { count: 0, types: {}, snap: undefined, last: undefined, from }
  for (let at = process.env.SHEM_WP_MUTANT === "oplog-from-0" ? 1 : from; ;) {
    if (stopped()) throw new Error(`${agent}'s oplog read from ${from}: given up`)
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${at}`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    assert.equal(r.status, 200, `${agent}'s oplog from ${at}: ${text.slice(0, 300)}`)
    const j = JSON.parse(text)
    const got = items(j.entries)
    for (const e of got) {
      const t = typeOf(e)
      out.count++
      out.types[t] = (out.types[t] ?? 0) + 1
      if (/snapshot/i.test(t)) out.snap = indexOf(e)
      if (t === "AgentInvocationStarted") out.last = indexOf(e)
    }
    if (!j.next || got.length === 0) return out
    at = j.next.nextOplogIndex
  }
}
/** An agent's last oplog index, without reading its oplog: the highest `from` whose one-entry page is not empty,
 *  found by doubling, then halving (about 40 one-entry reads for 300,000 entries). */
const lastIndex = async (agent) => {
  const has = async (i) => {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?count=1&from=${i}`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    assert.equal(r.status, 200, `${agent}'s oplog at ${i}: ${text.slice(0, 300)}`)
    return (JSON.parse(text).entries ?? []).length > 0
  }
  let lo = 1, hi = 2
  while (await has(hi)) { lo = hi; hi *= 2 }
  while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (await has(mid)) lo = mid; else hi = mid }
  return lo
}
/** A step's read, which stops when its step gives up. */
const bounded = (name, ms, f) => { let gone = false; return step(name, ms, () => f(() => gone)).finally(() => { gone = true }) }
/** A bounded read's bound: the tail of one call or two (about 600 entries, measured at ... below). */
const TAIL_READ = 60_000
/** In a batch of `n` at a time, `f` over `xs`. */
const inBatches = async (xs, n, f) => { const out = []; for (let k = 0; k < xs.length; k += n) out.push(...await Promise.all(xs.slice(k, k + n).map(f))); return out }

const held = Array.from({ length: WORKERS - 1 }, (_, k) => `wp-${run}-${k}`)
const wNote = `wp-${run}-w`, extraNote = `wp-${run}-x`
let wCall, wWorker, xWorker, xReleased = false
let fatal = false

await check("pool-workers-held: 64 calls held, each on a pooled worker of its own", async () => {
  const sent = await inBatches(held, 8, (note) => post("/fn/fnlatch", { note }, { prefer: "respond-async" }))
  const refused = sent.filter((r) => r.status !== 202)
  assert.equal(refused.length, 0, `a triggered latch call not kept: ${refused.map((r) => `${r.status} ${r.text.slice(0, 200)}`).join("; ")}`)
  const workers = await inBatches(held, 8, latched)
  // (W's, awaited through the router: its caller is the one pool-worker-deleted hears)
  wCall = post("/fn/fnlatch", { note: wNote }, {}, 600_000)
  wWorker = await latched(wNote)
  const all = [...workers, wWorker]
  for (const w of all) slotOf(w)
  assert.equal(new Set(all).size, WORKERS, `the 64 calls ran on ${new Set(all).size} workers: ${all.join(", ")}`)
  const slots = await heldSlots()
  assert.equal(slots.filter((s) => s.call?.began !== undefined).length, WORKERS, `not every slot holds a begun call: ${JSON.stringify(slots.filter((s) => s.call?.began === undefined))}`)
  say(`64 calls held on 64 workers; W is ${wWorker}`)
})
// (the rest need every worker held)
fatal = wWorker === undefined || failed

if (!fatal) await check("pool-worker-deleted: a pooled worker deleted mid-run ends its caller by name, frees its slot, and the next claim runs on it made again", async () => {
  const wSlot = await workerSlot(wWorker)
  assert.ok(wSlot?.call?.began !== undefined, `W's slot holds no begun call: ${JSON.stringify(wSlot)}`)
  const tag = `${run}-wp-next`
  const next = post("/fn/stamp", { run: tag, n: 66 }, {}, REQUEST_BUDGET + 60_000)
  const del = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(wWorker)}`, { method: "DELETE", headers: auth, signal: AbortSignal.timeout(30_000) })
  const deletedAt = Date.now()
  assert.ok(del.status >= 200 && del.status < 300, `the REST DELETE of ${wWorker}: ${del.status} ${await del.text()}`)
  const heard = await Promise.race([wCall, sleep(DELETED_BOUND + 60_000).then(() => undefined)])
  assert.ok(heard !== undefined, `W's caller did not end within ${DELETED_BOUND + 60_000} ms of the deletion`)
  const ms = Date.now() - deletedAt
  say(`W's caller answered ${ms} ms after the deletion: ${heard.status} ${heard.text.slice(0, 300)}`)
  let body
  try { body = JSON.parse(heard.text) } catch { body = undefined }
  assert.equal(heard.status, 500, `W's caller: ${heard.status} ${heard.text.slice(0, 300)}`)
  assert.deepEqual([body?.unavailable?.reason?._tag, body?.unavailable?.ran, body?.unavailable?.name], ["Unconfirmed", true, "fnlatch"], heard.text.slice(0, 300))
  assert.match(heard.text, /deleted during its run/, "the reason does not name the deletion")
  assert.ok(ms <= DELETED_BOUND, `W's caller ended ${ms} ms after the deletion, over ${DELETED_BOUND} ms`)
  const after = await workerSlot(wWorker)
  assert.notEqual(after?.call?.handle, wSlot.call.handle, `W's slot still holds its call: ${JSON.stringify(after)}`)
  const n = await next
  assert.deepEqual([n.status, n.text], [200, "66"], `the waiting call: ${n.status} ${n.text.slice(0, 300)}`)
  const ran = await stamped(tag)
  assert.deepEqual(ran.map((e) => e.agent), [wWorker], `the waiting call ran on ${JSON.stringify(ran)}, not once on W made again`)
  say(`the waiting call ran on ${wWorker} made again, ${n.ms} ms after it was sent`)
})

if (!fatal) await check("pool-worker-exhausted: every worker held, a call waits for its bound, then ends Exhausted{worker}", async () => {
  const sent = await post("/fn/fnlatch", { note: extraNote }, { prefer: "respond-async" })
  assert.equal(sent.status, 202, sent.text)
  xWorker = await latched(extraNote)
  const tag = `${run}-wp-exhausted`
  const r = await post("/fn/stamp", { run: tag, n: 1 }, {}, EXHAUSTED_MAX + 30_000)
  say(`the 65th call: ${r.status} in ${r.ms} ms, retry-after ${r.headers.get("retry-after")}: ${r.text.slice(0, 300)}`)
  let body
  try { body = JSON.parse(r.text) } catch { body = undefined }
  assert.equal(r.status, 503, r.text.slice(0, 300))
  // (Http's documented body for an Unavailable end, decision 635: `{"defect": ..., "unavailable": {kind, name, reason,
  // ran}}`, nothing else at its top: the router's older `{error, ran, unavailable}` is gone, ec203814)
  assert.deepEqual(Object.keys(body ?? {}).sort(), ["defect", "unavailable"], `the 503's body is not {defect, unavailable}: ${r.text.slice(0, 300)}`)
  assert.equal(typeof body.defect, "string", r.text.slice(0, 300))
  assert.deepEqual([body.unavailable?.kind, body.unavailable?.name, body.unavailable?.ran, body.unavailable?.reason], ["function", "stamp", false, { _tag: "Exhausted", resource: "worker", limit: WORKERS }], r.text.slice(0, 300))
  assert.equal(r.headers.get("retry-after"), "1")
  assert.ok(r.ms >= EXHAUSTED_MIN && r.ms <= EXHAUSTED_MAX, `ended ${r.ms} ms after its start, not within [${EXHAUSTED_MIN}, ${EXHAUSTED_MAX}] ms: it did not wait its bound for a worker`)
  assert.deepEqual(await stamped(tag), [], "the exhausted call ran")
})

// (Golem 1.6.4 counts everyN within one residency of an agent, G61, ticket 112: on a busy server a pooled worker's loop
// is rebuilt every minute and it never snapshots, so there is no snapshot to restore it from. The server's own version
// decides, `GET /version`; 1.6.5 counts per agent)
const WAITS_ON_G61 = "waits on G61 (ticket 112)"
const serverVersion = await fetch(`${api}/version`, { headers: auth, signal: AbortSignal.timeout(30_000) })
  .then(async (r) => r.status === 200 ? String((await r.json()).version ?? "") : `HTTP ${r.status}`, (e) => String(e))
const atLeast = (v, [a, b, c]) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v); if (!m) return undefined; const x = [+m[1], +m[2], +m[3]]; return x[0] !== a ? x[0] > a : x[1] !== b ? x[1] > b : x[2] >= c }
const countsPerAgent = atLeast(serverVersion, [1, 6, 5])
// (one worker's replay after REPLAY_RUNS runs, decision 591: measured and said on any Golem; held to REPLAY_MAX only
// where everyN counts per agent, as a worker then replays from a snapshot at most one invocation behind, decision 698)
let replayed
if (!fatal && countsPerAgent !== undefined) await check(`pool-worker-replay: a worker's replay after ${REPLAY_RUNS} runs, measured`, async () => {
  // (every worker held: X's latch released from outside, so that X is the one free worker, as the restart check has it)
  await releaseFromOutside(extraNote)
  xReleased = true
  await until(`${xWorker}'s slot freed`, FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
  const from = (await workerSlot(xWorker)).gen
  const start = await step("last-index-before", TAIL_READ, () => lastIndex(xWorker))
  const t = Date.now()
  // (`price`, a function that makes no agent: `stamp` reports each run to a TriggerLog agent of its tag's, one more
  // agent per call; that X ran each is its slot's generation, below)
  // (SHEM_WP_REPLAY_AT, a measurement, ticket 32's ruling 6: X's replay also measured after each of these counts of
  // runs, its entries by index, to say whether a replay grows with the calls a worker has served)
  const at = (process.env.SHEM_WP_REPLAY_AT ?? "").split(",").map(Number).filter((n) => n > 0 && n < REPLAY_RUNS)
  const curve = []
  for (let k = 0; k < REPLAY_RUNS; k++) {
    const item = `wp-r-${k}`
    const r = await post("/fn/price", { item }, {}, REQUEST_BUDGET + 30_000)
    assert.deepEqual([r.status, r.text], [200, String(item.length * 100)], `call ${k} on X: ${r.status} ${r.text.slice(0, 200)}`)
    if (k % 100 === 99) say(`${k + 1} calls on X in ${Math.round((Date.now() - t) / 1000)} s; the server's RSS ${rssNow()}`)
    if (at.includes(k + 1)) {
      await until(`${xWorker}'s slot freed after ${k + 1} calls`, FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
      const end = await step(`last-index-at-${k + 1}`, TAIL_READ, () => lastIndex(xWorker))
      const r0 = Date.now()
      for (const verb of ["interrupt", "resume"]) await step(`${verb}-at-${k + 1}`, 60_000, async () => { const x = await golem(["agent", verb, "-L", xWorker]); assert.ok(x.ok, `${verb} ${xWorker}: ${x.err.slice(-300)}`) })
      const looked = await step(`timed-look-at-${k + 1}`, STEP_MAX, () => golem(["agent", "invoke", "-L", "--format", "json", xWorker, "timedLook", ...envelope({})], STEP_MAX))
      assert.ok(looked.ok, `${xWorker} timedLook after its resume at ${k + 1} runs: ${looked.err.slice(-300)}`)
      curve.push({ runs: k + 1, entries: end - start, replayMs: Date.now() - r0 })
      say(`replay curve: ${JSON.stringify(curve.at(-1))}`)
    }
  }
  // (the server's RSS over the runs, golem-server.mjs's samples: what one worker's runs cost it, per 1000 runs)
  const rss = rssSince(t)
  if (rss.length >= 2) say(`the server's RSS over the ${REPLAY_RUNS} runs: ${gib(rss[0][1])} to ${gib(rss.at(-1)[1])}, peak ${gib(Math.max(...rss.map(([, b]) => b)))}: ${gib((rss.at(-1)[1] - rss[0][1]) * 1000 / REPLAY_RUNS)} per 1000 runs (${rss.length} samples)`)
  // (each run freed X's slot, raising its generation: all ran on X, the one free worker)
  let slot, counts
  try {
    slot = await step("slot-freed", FREED_BOUND + 5_000, () => until(`${xWorker}'s slot freed after the calls`, FREED_BOUND, async () => { const w = await workerSlot(xWorker); return w?.call === undefined ? w : undefined }))
    assert.equal(slot.gen - from, REPLAY_RUNS, `X's slot rose by ${slot.gen - from} generations over ${REPLAY_RUNS} calls`)
    // (its entries over the runs by index, unread; the last run's tail read, its types and any snapshot there)
    const end = await step("last-index-after", TAIL_READ, () => lastIndex(xWorker))
    const tail = await bounded("oplog-tail-read", TAIL_READ, (stopped) => oplogCounts(xWorker, Math.max(end - 600, start + 1), stopped))
    counts = { ...tail, count: end - start, tail: tail.count }
    say(`${xWorker}'s oplog over ${REPLAY_RUNS} runs: ${counts.count} entries (${(counts.count / REPLAY_RUNS).toFixed(1)} a run, from ${start} to ${end}); its last ${tail.count} by type ${JSON.stringify(tail.types)}; a snapshot among them ${tail.snap ?? "none"}`)
    const r0 = Date.now()
    for (const verb of ["interrupt", "resume"]) await step(verb, 60_000, async () => { const r = await golem(["agent", verb, "-L", xWorker]); assert.ok(r.ok, `${verb} ${xWorker}: ${r.err.slice(-300)}`) })
    const looked = await step("timed-look", STEP_MAX, () => golem(["agent", "invoke", "-L", "--format", "json", xWorker, "timedLook", ...envelope({})], STEP_MAX))
    const replay = Date.now() - r0
    assert.ok(looked.ok, `${xWorker} timedLook after its resume: ${looked.err.slice(-300)}`)
    curve.push({ runs: REPLAY_RUNS, entries: counts.count, replayMs: replay })
    if (curve.length > 1) say(`replay curve: ${JSON.stringify(curve)}`)
    say(`${xWorker} after ${slot.gen} runs (${REPLAY_RUNS} here): ${counts.count} oplog entries, its latest snapshot ${counts.snap === undefined ? "none" : `at ${counts.snap}`}; interrupted, resumed and answered in ${replay} ms`)
    replayed = replay
  } catch (e) {
    const at = writeEvidence("worker-pool", "replay", { worker: xWorker, from, slot, counts, steps, curve, rss: rssSince(t).map(([ms, b]) => [new Date(ms).toISOString(), b]) })
    throw new Error(`${String(e?.message ?? e).split("\n")[0]} (steps ${JSON.stringify(steps)}${at ? `; evidence ${at}` : ""})`)
  }
})
if (replayed !== undefined && !countsPerAgent) console.log(`skip - pool-worker-replay-bound: ${WAITS_ON_G61} (the server is Golem ${serverVersion}; the replay measured ${replayed} ms)`)
else if (replayed !== undefined) await check(`pool-worker-replay-bound: within ${REPLAY_MAX} ms`, async () => assert.ok(replayed <= REPLAY_MAX, `its replay took ${replayed} ms, over ${REPLAY_MAX}`))
if (!fatal && countsPerAgent === undefined) await check("pool-worker-restart-generation: the server's version", async () => { throw new Error(`GET /version answered ${serverVersion}, not a version`) })
else if (!fatal && !countsPerAgent) console.log(`skip - pool-worker-restart-generation: ${WAITS_ON_G61} (the server is Golem ${serverVersion})`)
else if (!fatal) await check("pool-worker-restart-generation: after a server restart, a worker restored from its snapshot still refuses a run at the generation it last accepted", async () => {
  const restart = process.env.SHEM_GOLEM_RESTART
  assert.ok(restart, "no SHEM_GOLEM_RESTART: run it under scripts/golem-server.mjs --restartable")
  // (every worker held: X's latch released from outside (by the replay check, if it ran), so that X is the one free
  // worker)
  if (!xReleased) await releaseFromOutside(extraNote)
  xReleased = true
  await until(`${xWorker}'s slot freed`, FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
  // (calls on X, the one free worker, until its latest snapshot follows its last run)
  let k = 0, snap, last
  for (; k < SNAPSHOT_RUNS; k++) {
    const tag = `${run}-wp-x-${k}`
    const callFrom = (await step(`last-index-${k}`, TAIL_READ, () => lastIndex(xWorker))) + 1
    const r = await post("/fn/stamp", { run: tag, n: k }, {}, REQUEST_BUDGET + 30_000)
    assert.deepEqual([r.status, r.text], [200, String(k)], `call ${k} on X: ${r.status} ${r.text.slice(0, 200)}`)
    const on = (await stamped(tag)).map((e) => e.agent)
    assert.deepEqual(on, [xWorker], `call ${k} ran on ${on.join(", ")}, not on X, the one free worker`)
    await until(`${xWorker}'s slot freed after call ${k}`, FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
    const counts = await bounded(`oplog-tail-read-${k}`, TAIL_READ, (stopped) => oplogCounts(xWorker, callFrom, stopped))
    snap = counts.snap
    last = counts.last
    if (snap !== undefined && last !== undefined && snap > last) break
    // (none: what X's oplog holds, by entry type, for the failure)
    if (k === SNAPSHOT_RUNS - 1) say(`no snapshot of X after ${SNAPSHOT_RUNS} calls: its oplog's entries by type: ${JSON.stringify(counts.types)}`)
  }
  assert.ok(snap !== undefined && snap > last, `no snapshot of ${xWorker} after its last run within ${SNAPSHOT_RUNS} calls (its last snapshot ${snap === undefined ? "none" : snap}, its last invocation ${last})`)
  const slot = await workerSlot(xWorker), claim = slotOf(xWorker)
  const inc = (await heldSlots()).find((s) => s.worker === xWorker)?.incarnation
  assert.ok(slot?.gen > 0 && slot.call === undefined && typeof slot.winc === "string" && typeof inc === "string", `X's slot: ${JSON.stringify(slot)}, its claim agent's incarnation ${inc}`)
  say(`X ran ${k + 1} calls; its snapshot at ${snap}, after its last run at ${last}; its slot at generation ${slot.gen}`)
  // (the server killed and started again on its data)
  await restartServer(RESTART_BOUND)
  const restartedAt = Date.now()
  // (a run addressed to X at the generation X last accepted, its slot's now less one, triggered by hand)
  const handle = `wp-stale-${run}`, tag = `${run}-wp-stale`
  const wire = { t: "call", handle, name: "stamp", argument: { run: tag, n: 1 }, key: `wp-stale-key-${run}`, replyTo: { kind: "void" }, worker: { agent: claim.agent.slice('ShemInbox("'.length, -2), inc, i: claim.i, gen: slot.gen - 1, winc: slot.winc } }
  const t = await golem(["agent", "invoke", "-L", "--trigger", xWorker, "run", ...envelope({ wire: JSON.stringify(wire) })], 120_000)
  assert.ok(t.ok, `the stale run's trigger: ${t.err.slice(-300)}`)
  // (ShemLog worker-stale's entries, `{ at, agent, text }`: X's own names X and the generation it kept)
  let mine = []
  const line = await until("X's own refusal in ShemLog worker-stale", REFUSED_BOUND, async () => {
    const r = await post("/~log/worker-stale", undefined, {}, 30_000)
    mine = r.status === 200 ? logEntriesOf(r.text).filter((e) => e.text.includes(handle)) : []
    return mine.find((e) => e.agent.replace(/^[^/]*\//, "") === xWorker)?.text
  }).catch((e) => { throw new Error(`${e.message}: ${xWorker} did not refuse it itself (the log's entries for it: ${JSON.stringify(mine).slice(0, 600)})`) })
  say(`refused ${Date.now() - restartedAt} ms after the restart: ${line.slice(0, 300)}`)
  assert.match(line, new RegExp(`generation ${slot.gen - 1}, not past ${slot.gen - 1}, the last it accepted`), `not X's own refusal at its kept generation: ${line.slice(0, 300)}`)
  // (X refuses before it runs anything, so the refusal said, nothing of it ran or will)
  assert.deepEqual(await stamped(tag), [], "the stale run ran")
})

// (ticket 32: a pooled worker retired after WORKER_RETIRE runs, deleting itself, behind deleteHelpers, decision 503;
// with it off, its checks wait on G32 and G38, ticket 91. X, the one free worker, runs until its slot retires it twice)
/** X's slot as its claim agent says it, and the worker it names now. */
const xSlot = async () => { const { j, i } = slotOf(xWorker); const w = await workerSlot(xWorker); return { w, worker: workerOf(j, i, w?.r ?? 0) } }
/** Whether Golem has the agent (REST metadata, 404 for none). */
const exists = async (agent) => {
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`, { headers: auth, signal: AbortSignal.timeout(30_000) })
  await r.text()
  if (r.status !== 200 && r.status !== 404) throw new Error(`${agent}'s metadata: ${r.status}`)
  return r.status === 200
}
/** One `price` call, which runs on X's slot (every other worker held). */
const priced = async (k) => {
  const item = `wp-t-${k}`
  const r = await post("/fn/price", { item }, {}, REQUEST_BUDGET + 30_000)
  assert.deepEqual([r.status, r.text], [200, String(item.length * 100)], `call ${k} on X's slot: ${r.status} ${r.text.slice(0, 200)}`)
}
/** Calls on X's slot until its worker is retired (its runs since its last retirement start again): the worker that was
 *  retired, and the calls it took. */
const untilRetired = async (tag) => {
  for (let k = 0; k <= WORKER_RETIRE; k++) {
    const before = await xSlot()
    await priced(`${tag}-${k}`)
    await until(`X's slot freed after call ${k}`, FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
    const after = await xSlot()
    if ((after.w?.runs ?? 0) < (before.w?.runs ?? 0) + 1) return { retired: before.worker, r: before.w?.r ?? 0, calls: k + 1 }
  }
  throw new Error(`X's slot not retired within ${WORKER_RETIRE + 1} calls`)
}
let retiredOnce
if (!fatal && xWorker !== undefined && !skipUnlessDeleting("pool-worker-retire-race")) await check("pool-worker-retire-race: the claim right after a worker's retirement runs on a worker of a fresh name, and the retired one deletes itself", async () => {
  if (!xReleased) await releaseFromOutside(extraNote)
  xReleased = true
  await until(`${xWorker}'s slot freed`, FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
  const got = await untilRetired("race")
  retiredOnce = got
  // (the next claim at once, while the retired worker may still be deleting itself: `stamp` says the agent it ran on)
  const tag = `${run}-wp-retire`
  const r = await post("/fn/stamp", { run: tag, n: 7 }, {}, REQUEST_BUDGET + 30_000)
  assert.deepEqual([r.status, r.text], [200, "7"], `the call after the retirement: ${r.status} ${r.text.slice(0, 200)}`)
  const on = (await stamped(tag)).map((e) => e.agent)
  const fresh = workerOf(slotOf(xWorker).j, slotOf(xWorker).i, got.r + 1)
  assert.ok(!on.includes(got.retired), `a run after the retirement reached the retired worker, ${got.retired} (it ran on ${on.join(", ")})`)
  assert.deepEqual(on, [fresh], `the call after the retirement ran on ${on.join(", ")}, not on ${fresh}`)
  await until(`${got.retired} deleted`, RETIRED_GONE, async () => !(await exists(got.retired)))
  say(`${got.retired} retired after ${got.calls} calls here; the next ran on ${fresh}, and ${got.retired} is gone`)
})
if (!fatal && xWorker !== undefined && !skipUnlessDeleting("pool-worker-retired-storage")) await check(`pool-worker-retired-storage: after 2 x ${WORKER_RETIRE} runs on one slot, every worker it had keeps at most ${WORKER_RETIRE} runs' entries`, async () => {
  if (!xReleased) await releaseFromOutside(extraNote)
  xReleased = true
  await until(`${xWorker}'s slot freed`, FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
  // (a run's entries, measured on the worker now: 10 calls)
  const now = (await xSlot()).worker
  const a = await step("last-index-a", TAIL_READ, () => lastIndex(now))
  for (let k = 0; k < 10; k++) await priced(`m-${k}`)
  await until("X's slot freed after the measure", FREED_BOUND, async () => (await workerSlot(xWorker))?.call === undefined)
  const b = await step("last-index-b", TAIL_READ, () => lastIndex(now))
  const perRun = (b - a) / 10, bound = Math.ceil(WORKER_RETIRE * perRun * STORED_SLACK)
  // (on to the next retirement, a second if the race check did not run, so the slot has served 2 x WORKER_RETIRE runs)
  if (retiredOnce === undefined) await untilRetired("s1")
  await untilRetired("s2")
  const { j, i } = slotOf(xWorker), r = (await xSlot()).w?.r ?? 0
  const seen = []
  for (let k = 0; k <= r; k++) {
    const w = workerOf(j, i, k)
    const there = await until(`${w} deleted or within the bound`, RETIRED_GONE, async () => !(await exists(w)) || k === r ? true : undefined).then(() => exists(w))
    const entries = there ? await step(`last-index-${k}`, TAIL_READ, () => lastIndex(w)) : 0
    seen.push({ worker: w, there, entries })
    assert.ok(entries <= bound, `${w} keeps ${entries} entries, over the bound of ${bound} (${WORKER_RETIRE} runs at ${perRun.toFixed(1)} a run, x${STORED_SLACK})`)
  }
  say(`X's slot after its retirements: ${JSON.stringify(seen)}; the bound ${bound} entries`)
})

if (!fatal) await check("pool-workers-freed: every latch released, every worker slot is free", async () => {
  // (X's latch too, unless the restart check released it: it is skipped below Golem 1.6.5, G61)
  // (each release timed: in t20 one note's read stalled 60 s, "hbnote get …-latch: 0 TimeoutError"; on any failure the
  // releases' times and errors are the evidence)
  const released = []
  const timedRelease = async (note) => {
    const t0 = Date.now()
    try { await releaseFromOutside(note); released.push({ note, ms: Date.now() - t0 }) }
    catch (e) { released.push({ note, ms: Date.now() - t0, failed: String(e?.message ?? e).split("\n")[0] }); throw e }
  }
  try { await inBatches([...held, ...(xWorker !== undefined && !xReleased ? [extraNote] : [])], 8, timedRelease) }
  catch (e) {
    const at = writeEvidence("worker-pool", "freed-releases", { released, rss: rssSince(0).slice(-30).map(([ms, b]) => [new Date(ms).toISOString(), b]) })
    const slow = [...released].sort((a, b) => b.ms - a.ms).slice(0, 3).map((r) => `${r.note} ${r.ms} ms${r.failed ? " (failed)" : ""}`).join(", ")
    throw new Error(`${String(e?.message ?? e).split("\n")[0]}; the slowest releases: ${slow}${at ? `; evidence ${at}` : ""}`)
  }
  const t = Date.now()
  let left = []
  await until("every slot freed", FREED_BOUND, async () => { left = (await heldSlots()).filter((s) => s.call !== undefined); return left.length === 0 })
    .catch((e) => { throw new Error(`${e.message}: ${left.length} held: ${left.slice(0, 4).map((s) => `${s.worker} ${s.call.name}`).join(", ")}`) })
  say(`all ${WORKERS} slots free ${Date.now() - t} ms after the releases`)
})
process.exit(failed || fatal ? 1 : 0)

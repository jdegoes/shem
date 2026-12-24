// await-watch: G52 in Shem. Golem 1.6.4 does not finish an invocation while a promise await it started is pending, even
// once its code has returned (G52 in the bug package): a run interrupted while it waits in a Golem promise leaves its
// worker suspended for good, unless the worker completes the promise itself (`awaitOwn`, src/shem-golem.ts, which each
// `run` ends with). A function call through the router whose caller goes away is interrupted by its worker's own
// watch of its caller (the poller's look at its starter every `CALLER_RENEW`, the writer's watch of its reader), from
// timers in the run, which fire beside a pending await. Three calls, each caller gone once its run is under way:
//   control  `fnhang`: its run never ends, `Effect.never`, no promise outstanding. Interrupted within BOUND, and its
//            worker's invocation finished (its oplog's `AgentInvocationFinished`) within FINISHED after.
//   room     `fnfloodread`, reading one element of `fnflood` and no more: `fnflood`'s run waits for room, in a Golem
//            promise of Shem's own (the caller dropped once its oplog has the await, `get_promise_result`). The caller's
//            interrupt cancels it: its invocation must finish within BOUND + FINISHED of the leave. Mutant
//            `own-promises-kept` (`releaseOwn` a no-op): it stays Suspended.
//   replayed the room case, but its `fnflood` worker interrupted (`interrupt`, its oplog's `Interrupted` the proof it
//            landed) and resumed while it waits for room, so its run is replayed from its oplog and waits again: the
//            set of its own promises is memory, rebuilt by the replay, and its end completes the same promise.
//            Its invocation must finish as the room case's does (mutant `own-promises-kept`: Suspended).
//   user     `fnawaithang`: its run blocked in a Golem promise of the user's own (`Promises.await` in the function's
//            code, which Shem cannot see: the guide says such a function must complete it itself). Interrupted within
//            BOUND, as the control is (the watch looks beside the await); its invocation does not finish, G52. Should
//            it finish, Golem no longer has G52: the check says so (ticket 97: drop `awaitOwn`'s end completion).
// BOUND: CLEANUP (Golem's HTTP session cleanup, after which it interrupts the router) plus `IN_RUN_CAP` (the watch's
// longest gap) plus PROMPT (a look, a host call, and the interrupt). Each worker's oplog after the leave, by host
// function, is printed: whether the watch looked.
//   node scripts/await-watch.mjs <run>
import { need } from "./env.mjs"
import { IN_RUN_CAP } from "../src/watch-pace.ts"
import { sayWhileQuiet } from "./said-progress.mjs"
import { items } from "./oplog-items.mjs"
import { execFileSync } from "node:child_process"
import { oneCall } from "./call-slice.mjs"

sayWhileQuiet("await-watch")
const CLEANUP = 2000, PROMPT = 1000, BOUND = CLEANUP + IN_RUN_CAP + PROMPT, OBSERVE = 30_000, STARTED = 20_000, FINISHED = 15_000, WAITING = 30_000
const run = Number(process.argv[2]) + 90
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const comp = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
/** What a call's run reported to `TriggerLog(<tag>)`. */
const logOf = (tag) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${tag}")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`TriggerLog("${tag}").list: no result in: ${out.slice(0, 300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
/** The agent's name a run reported (its `GOLEM_AGENT_ID`, the component's id before a `/`), or undefined. */
const workerOf = (es) => { const a = es.find((e) => e.started)?.agent; if (typeof a !== "string" || a === "") return undefined; return a.includes("/") ? a.slice(a.indexOf("/") + 1) : a }
/** An agent's oplog entries: when, their type, and the host function each names (if any). */
const oplogOf = async (agent) => {
  const entries = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) throw new Error(`the oplog of ${agent}: ${r.status} ${(await r.text()).slice(0, 300)}`)
    const j = await r.json()
    entries.push(...items(j.entries).map((e) => ({ t: Date.parse(e.entry.timestamp), type: e.entry.type ?? "", fn: e.entry.functionName ?? "", raw: e })))
    if (!j.next || (j.entries ?? []).length === 0) break
    from = j.next.nextOplogIndex
  }
  return entries
}
/** The entries of the one run of a pooled worker whose start names `mark` (its argument's run tag): a worker is reused
 *  across calls (decision 598), so only this run's are read (scripts/call-slice.mjs). Throws, naming the mark, where no
 *  run or more than one names it. */
const runOf = async (agent, mark) => {
  const all = await oplogOf(agent)
  const one = oneCall(all.map((e) => e.raw), mark, agent)
  if (one.refusal) throw new Error(one.refusal)
  const from = one.inv.start.oplogIndex, to = one.inv.finish?.oplogIndex ?? Infinity
  return all.filter((e) => e.raw.oplogIndex >= from && e.raw.oplogIndex <= to)
}
/** `runOf`, or undefined while its run is not yet in the oplog (Golem's REST oplog lags): the waits below poll it. */
const runOrNone = (agent, mark) => runOf(agent, mark).catch((e) => /^no invocation of/.test(e.message) ? undefined : Promise.reject(e))
const statusOf = async (agent) => { const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}`, { headers: auth, signal: AbortSignal.timeout(10_000) }); return r.status === 200 ? (await r.json()).status : `HTTP ${r.status}` }
/** Until `ok()` or `ms` pass, every 250 ms (`ok` may be async): whether it came. */
const until = async (ms, ok) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (await ok()) return true; await sleep(250) } return await ok() }
/** A worker's invocation, after `left`: when it finished (its `AgentInvocationFinished`), if within `ms`, its status,
 *  and its host calls since, by function. */
const ending = async (agent, mark, left, ms) => {
  let after = []
  // (this run's invocation only, by its tag: another call on the reused worker finishing proves nothing)
  await until(ms, async () => (after = ((await runOrNone(agent, mark)) ?? []).filter((e) => e.t >= left)).some((e) => e.type === "AgentInvocationFinished"))
  const byFn = {}
  for (const e of after) { const k = e.fn || e.type; byFn[k] = (byFn[k] ?? 0) + 1 }
  const at = after.find((e) => e.type === "AgentInvocationFinished")?.t
  return { finished: at === undefined ? undefined : at - left, status: await statusOf(agent), byFn }
}
const cases = [
  { label: "control", fn: "fnhang", finishes: true },
  { label: "room", fn: "fnfloodread", inner: true, finishes: true },
  { label: "replayed", fn: "fnfloodread", inner: true, finishes: true, restart: true },
  { label: "user", fn: "fnawaithang", finishes: false }
]
const results = {}
for (const c of cases) {
  const tag = `aw-${c.label}-${run}`
  const caller = new AbortController()
  // (the caller's abort is the expected end; an answer before it, or another failure, is said)
  let answered
  const call = fetch(`${base}/fn/${c.fn}`, { method: "POST", body: JSON.stringify({ run: tag }), signal: caller.signal })
    .then(async (r) => `answered ${r.status} ${(await r.text()).slice(0, 200)}`, (e) => e?.name === "AbortError" ? undefined : `failed: ${String(e?.message ?? e)}`)
  call.then((a) => { answered = a })
  const r = results[c.label] = {}
  let es = [], inner = []
  if (!(await until(STARTED, () => answered !== undefined || (es = logOf(tag)).length > 0 && (!c.inner || (inner = logOf(`${tag}-inner`)).length > 0))) || es.length === 0) {
    caller.abort(); r.wrong = answered !== undefined ? `its call ended before its run started: ${answered}` : `its run${c.inner ? " or its inner call's" : ""} did not start within ${STARTED} ms`; continue
  }
  const worker = workerOf(es), innerWorker = c.inner ? workerOf(inner) : undefined
  // (a run that reported no worker: said at once, naming the log looked at, never a read of the oplog of "")
  if (worker === undefined || (c.inner && innerWorker === undefined)) {
    caller.abort(); r.wrong = `no worker in TriggerLog("${worker === undefined ? tag : `${tag}-inner`}")'s started entry: ${JSON.stringify(worker === undefined ? es : inner).slice(0, 300)}`; continue
  }
  const innerMark = `${tag}-inner`
  // (its run under way: every watch's timer armed, and the await's promise made, before its caller leaves; the room
  // case's inner run waiting for room, its oplog's await of it)
  if (innerWorker !== undefined && !(await until(WAITING, async () => ((await runOrNone(innerWorker, innerMark)) ?? []).some((e) => e.fn === "golem::api::get_promise_result")))) {
    caller.abort(); r.wrong = `${innerWorker}'s run of ${innerMark} never waited for room (no get_promise_result in that run within ${WAITING} ms)`; continue
  }
  if (c.restart) {
    // (interrupted while it waits, then resumed: replayed, its room wait made again, a get_promise_result after the
    // Interrupted entry; Golem ignores an interrupt of an agent it takes for idle, so it is tried until one lands)
    const post = (op) => fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(innerWorker)}/${op}`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) }).then((x) => x.status, (e) => `failed: ${String(e?.message ?? e)}`)
    let at
    const landed = await until(WAITING, async () => {
      // (an interruption inside this run only: one of another call on the reused worker proves nothing)
      const ops = (await runOrNone(innerWorker, innerMark)) ?? []
      at = ops.find((e) => e.type === "Interrupted")?.t
      if (at === undefined) { await post("interrupt?recovery-immediately=false"); return false }
      return true
    })
    if (!landed) { caller.abort(); r.wrong = `no interrupt of ${innerWorker} landed within ${WAITING} ms (no Interrupted in its run of ${innerMark})`; continue }
    const resumed = await post("resume")
    // (resumed: Golem replays its run from its oplog, the room wait's await, still pending, made again in the replay;
    // its status Running or Suspended again, and its oplog's entries since the interrupt said)
    let since = [], status
    if (!(await until(WAITING, async () => (since = ((await runOrNone(innerWorker, innerMark)) ?? []).filter((e) => e.t > at)).length > 0 && ["Running", "Suspended"].includes(status = await statusOf(innerWorker))))) {
      caller.abort(); r.wrong = `${innerWorker}, interrupted and resumed (${resumed}), not running again within ${WAITING} ms (status ${status}; since: ${since.map((e) => e.fn || e.type).join(", ")})`; continue
    }
    await sleep(3000)
    since = ((await runOrNone(innerWorker, innerMark)) ?? []).filter((e) => e.t > at)
    console.log(`# await-watch: replayed: ${innerWorker} interrupted, resumed (${resumed}), ${await statusOf(innerWorker)}; its oplog since the interrupt: ${since.map((e) => e.fn || e.type).join(", ")}`)
  }
  await sleep(1500)
  const left = Date.now()
  caller.abort()
  const early = await call
  if (early !== undefined) { r.wrong = `its call ended before its caller left: ${early}`; continue }
  let interruptedAt
  await until(OBSERVE, () => (es = logOf(tag)).some((e) => e.interrupted) && (interruptedAt = Date.now()) !== undefined)
  r.interrupted = interruptedAt === undefined ? undefined : interruptedAt - left
  const watched = innerWorker ?? worker
  Object.assign(r, { worker: watched }, await ending(watched, innerWorker ? innerMark : tag, left, (r.interrupted ?? OBSERVE) + (c.finishes ? FINISHED : 5_000)))
  console.log(`# await-watch: ${c.label} (${c.fn}${innerWorker ? `, its fnflood on ${innerWorker}` : ` on ${worker}`}): ${r.interrupted === undefined ? `not interrupted ${OBSERVE} ms after its caller left` : `interrupted ${r.interrupted} ms after its caller left`}, ${r.finished === undefined ? "its invocation not finished" : `its invocation finished ${r.finished} ms after`}, status ${r.status}; its oplog since: ${JSON.stringify(r.byFn)}`)
  if (r.interrupted === undefined) r.wrong = `not interrupted ${OBSERVE} ms after its caller left`
  else if (r.interrupted > BOUND) r.wrong = `interrupted ${r.interrupted} ms after its caller left, over ${BOUND} ms`
  else if (c.finishes && (r.finished === undefined || r.finished > r.interrupted + FINISHED)) r.wrong = `its run interrupted ${r.interrupted} ms after its caller left, but ${watched}'s invocation not finished ${FINISHED} ms after that (status ${r.status})`
  else if (!c.finishes && r.finished !== undefined) r.wrong = `its invocation finished ${r.finished} ms after its caller left, its user's promise still pending: Golem no longer has G52 (ticket 97: drop awaitOwn's end completion, and this case's expectation)`
}
const wrong = Object.entries(results).flatMap(([l, r]) => r.wrong !== undefined ? [`${l}: ${r.wrong}`] : [])
if (wrong.length > 0) { console.log(`not ok - await-watch: ${wrong.join("; ")} (bound ${BOUND} ms: Golem's cleanup ${CLEANUP} + IN_RUN_CAP ${IN_RUN_CAP} + ${PROMPT})`); process.exit(1) }
console.log(`ok - await-watch: interrupted ${results.control.interrupted}, ${results.room.interrupted}, ${results.replayed.interrupted} and ${results.user.interrupted} ms after their callers left (bound ${BOUND} ms); the control's, the room wait's and the replayed room wait's invocations finished ${results.control.finished}, ${results.room.finished} and ${results.replayed.finished} ms after; the user's await left its worker ${results.user.status} (G52)`)

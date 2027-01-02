// Ticket 14: a function's `triggerAt` (`Fn.client(F).triggerAt`), called from a function running in a worker agent,
// is kept in a timer agent (`ShemFunction("timers-<i>")`, decision 599: armed with the call, its `run` scheduled by
// Golem, which runs the call on a pooled worker, decision 598), as memory and SQLite keep it in their store: it
// runs at its time after its caller's run has ended (its run of `plan`, found in its pooled worker's oplog by its tag,
// finished: the worker is reused, never deleted, decision 598), once, with its key, through the function's implementation (one built only inside
// the caller's Layer), in that worker; and, with deletion on (scripts/deletion.mjs), its worker is kept (Invariant Q: nothing is scheduled into a deletable agent, so a timed worker is never
// deleted, the Q-gate's rule 14, the `timed-worker-deletes` mutant), a check that waits on G32 and G38 with it off; and a run whose worker loses its instance mid-run (interrupted and resumed, proven by its own oplog) is carried on by Golem until it ends, with its key.
// Before the fix it ran in its caller's agent, a fiber sleeping there, and was lost with it.
// Run by test.sh: node scripts/trigger-at.mjs <run> <component id>. Prints `ok - <name>` or `not ok - <name>: ...`.
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"
import { items } from "./oplog-items.mjs"
import { deleting, skipUnlessDeleting } from "./deletion.mjs"
import { onceOf, runOfMark, timedRunOf } from "./call-judges.mjs"
import { answerOf, envelope } from "./envelope.mjs"
import { followLog, untilOwn } from "./creations.mjs"
import { agentOwn, workerOwn } from "./route-own.mjs"

const [run, component] = process.argv.slice(2)
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** `later.plan` through the router: the worker agent `plan` ran in. */
const plan = async (tag, n, delay, wait) => {
  const r = await fetch(`${base}/later/${encodeURIComponent("arg:")}/plan`, { method: "POST", body: JSON.stringify({ run: `${run}-${tag}`, n, delay, wait }) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`plan answered ${r.status}: ${text}`)
  return JSON.parse(text)
}
/** What the triggered function's runs reported to `TriggerLog(<run>-<tag>)`. */
const log = (tag) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${run}-${tag}")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`no result in: ${out.slice(0, 300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
/** Every timed call the main component keeps for later (decision 599): each of its 16 timer agents'
 *  (`ShemFunction("timers-<i>")`, `TIMER_AGENTS` in src/shem-golem.ts) pending map, read by its `timedLook`:
 *  `{ agent, handle, at, wire }` (as deploys.mjs's `timedPending` reads them). */
const timedPending = () => Array.from({ length: 16 }, (_, i) => `ShemFunction("timers-${i}")`).flatMap((agent) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", agent, "timedLook", ...envelope({})], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`${agent} timedLook: no result in: ${out.slice(0, 300)}`)
  return Object.entries(JSON.parse(answerOf(JSON.parse(line).resultJson.value))).map(([handle, e]) => ({ agent, handle, at: e.at, wire: e.wire }))
})
/** An agent's whole oplog, through Golem's REST API (paged by its cursor); a read that fails throws, naming it. */
const oplogOf = async (agent) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    if (r.status !== 200) throw new Error(`the oplog of ${agent} from ${from}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    all.push(...items(j.entries))
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
/** Whether a Golem agent exists, through Golem's REST API. */
const exists = async (agent) => {
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` } })
  await r.text()
  return r.status !== 404
}
// (ticket 494 part c: a wait on a run's worker, `own` (scripts/route-own.mjs's `workerOwn`, learned from the run's
// first log entry, or `agentOwn` once it is known), is judged by that worker's progress in the server's log, its
// bound running from its last record (scripts/creations.mjs's `untilOwn`); every other wait keeps its bound)
followLog()
const until = async (what, ms, f, own) => {
  if (own !== undefined) { await untilOwn(what, async () => (await f()) ? true : undefined, ms, own, 500); return }
  const deadline = Date.now() + ms
  while (!(await f())) { if (Date.now() > deadline) throw new Error(`${what}, after ${ms} ms`); await sleep(500) }
}

let heldWorker
// runs once, with its key, at its time, after the run that triggered it has ended (its agent deleted, with deletion on)
await check("trigger-at-kept", async () => {
  const caller = await plan("a", 1, 9000, 0)
  if (!caller.startsWith("ShemFunction(")) throw new Error(`plan answered ${caller}`)
  const a = workerOwn()
  await until("it did not run", 25000, async () => { const es = log("a"); a.learn(es[0]?.agent); return es.some((e) => e.done) }, a)
  // (once: nothing left that could run it again, from exact state, then its runs counted by its key (ticket 284: a 4 s
  // sleep before the count proved nothing of a run coming later, the mutant `timed-run-late`): no timer agent keeps an
  // entry naming its key, and its worker holds its one run, finished, and nothing queued naming it (onceOf). Golem
  // CLI lists no scheduled invocation before it is due (G55; a REST listing unverified), so what this proves is: ran once by its end, and nothing kept
  // or queued that could run it again)
  const ran = log("a")
  const noteAgent = ran[0]?.agent
  if (typeof noteAgent !== "string") throw new Error(`no worker in its log: ${JSON.stringify(ran)}`)
  // (its log's last entry is written inside its run: the run's end in its worker's oplog waited for, as a state)
  await until(`its run (tk-${run}-a-1) in ${noteAgent} had not finished`, 25000, async () => { const r = runOfMark(await oplogOf(noteAgent), `tk-${run}-a-1`, undefined, noteAgent); return r.finished === true || /invocations of .* name/.test(r.refusal ?? "") }, agentOwn(noteAgent))
  const left = onceOf(await oplogOf(noteAgent), timedPending(), { key: `tk-${run}-a-1`, noteAgent })
  if (left.length > 0) throw new Error(`not once: ${left.join("; ")}`)
  const es = log("a")
  if (es.length !== 2 || es[0].done || !es[1].done || es.some((e) => e.n !== 1 || e.key !== `tk-${run}-a-1`)) throw new Error(`ran otherwise than once with its key: ${JSON.stringify(es)}`)
  // (ticket 284: at its time and after its caller's run ended, judged once both runs are over from their workers'
  // oplogs, by the server's own times (call-judges.mjs's timedRunOf): its run of `plan` found in its pooled worker's
  // oplog by its tag, finished (the worker is reused and never deleted, decision 598, so neither its deletion nor its
  // being Idle says anything of this call), and the note's run, by its key, begun no earlier than that run's start plus
  // the delay, and after it finished. A read of the note's log before its time raced the time, and a loaded machine's
  // read lost the race: "too slow to check before its time", 8824 ms, ticket 279's verdict, 2026-12-28)
  const wrong = timedRunOf(await oplogOf(caller), await oplogOf(es[0].agent), { mark: `${run}-a`, key: `tk-${run}-a-1`, delay: 9000, planAgent: caller, noteAgent: es[0].agent })
  if (wrong.length > 0) throw new Error(wrong.join("; "))
  // (on one of its component's pooled workers, decisions 598 and 599: its caller's own, a pooled worker too, may be
  // the one, its run long over)
  if (!/^ShemFunction\("w-3-\d+-\d+"\)$/.test(es[0].agent)) throw new Error(`ran in ${es[0].agent}, not a pooled worker`)
  heldWorker = es[0].agent
})
// (its worker, a pooled one, kept, never deleted, decision 598; its input, if any, a slot of a pool inbox, decision 591)
if (heldWorker !== undefined && !skipUnlessDeleting("trigger-at-helpers-gone")) await check("trigger-at-helpers-gone", async () => {
  if (!(await exists(heldWorker))) throw new Error(`the pooled worker ${heldWorker} is gone: it is never deleted`)
})

/** The worker agent's REST path. */
const workerPath = (agent) => `${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`
const auth = { authorization: `Bearer ${token}` }
/** Whether the run named by `mark` holds an `Interrupted` entry at or after `since` inside its own invocation (the
 *  worker is pooled and reused, decision 598: an interruption of another call proves nothing of this one). */
let lastRun
const interruptedSince = async (agent, since, mark) => { lastRun = runOfMark(await oplogOf(agent), mark, since, agent); return lastRun.interrupted === true }

// a run whose worker loses its instance mid-run is carried on (Golem recovers it from its oplog), to its end, with its
// key, once. The worker is interrupted while the run waits (4 s) inside its invocation, proven by an `Interrupted`
// entry in its own oplog, and resumed at once: Golem drops the agent's instance and recovers it as after a crash. A
// simulated crash (`golem agent simulate-crash`) is not used: it leaves nothing on the agent that shows it landed (its
// oplog and metadata are the same with and without one, and Golem ignores one on an idle agent), and the server's
// restart count it was proven by before is the whole server's, not this agent's (the fifth audit)
/** On trigger-at-crash's failure only: the worker's oplog at the resume and now (30 s on), its status, and the entries
 *  from its last snapshot (or the 60 before its interruption) to its end, each with its type, host function, the Start
 *  it completes, its time and a slice of its payload, so the durable call a stuck replay waits on can be named against
 *  Golem's server log ("replay could not reproduce CompletionDelivered at <i> for durable call Start at <j>"). Golem's
 *  oplog names no Effect fiber; a host call's fiber is told from what makes it (the run's own calls, or the worker's
 *  watch of its caller: its sleeps and metadata reads). Written whole to golem-temp too (outside the tree's checked
 *  files). */
const saidStuck = async (agent, atResume) => {
  const now = await oplogOf(agent).catch((e) => ({ unread: String(e?.message ?? e) }))
  const status = await fetch(workerPath(agent), { headers: auth, signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).then((j) => j.status ?? j.metadata?.status, () => "unread")
  const len = (o) => Array.isArray(o) ? o.length : `unread (${o.unread})`
  console.log(`# trigger-at-crash: ${agent}'s oplog: ${len(atResume)} entries at the resume, ${len(now)} now; its status ${JSON.stringify(status)}`)
  if (!Array.isArray(now)) return
  const fnOf = (e) => String(e.entry?.functionName ?? e.entry?.function_name ?? "")
  const snap = now.filter((e) => /snapshot/i.test(e.entry?.type ?? "")).at(-1)
  const cut = now.filter((e) => e.entry?.type === "Interrupted").at(-1)
  const from = snap?.oplogIndex ?? Math.max(1, (cut?.oplogIndex ?? now.at(-1).oplogIndex) - 60)
  console.log(`# trigger-at-crash: its last snapshot ${snap ? snap.oplogIndex : "none"}; its last interruption ${cut ? cut.oplogIndex : "none"}; entries from ${from}:`)
  for (const e of now.filter((x) => x.oplogIndex >= from)) {
    const x = e.entry ?? {}
    const rest = JSON.stringify(x.request ?? x.response ?? x.invocation ?? x.payload ?? "").slice(0, 120)
    console.log(`# trigger-at-crash:   ${e.oplogIndex} ${x.type ?? "?"} ${fnOf(e) || "-"}${x.startIndex !== undefined ? ` (completes ${x.startIndex})` : ""} ${x.timestamp ?? ""} ${rest}`)
  }
  try {
    const dir = new URL("../golem-temp/", import.meta.url)
    const { mkdirSync, writeFileSync } = await import("node:fs")
    mkdirSync(dir, { recursive: true })
    writeFileSync(new URL(`trigger-at-crash-${run}.json`, dir), JSON.stringify({ agent, status, atResume, now }))
    console.log(`# trigger-at-crash: both oplogs written to golem-temp/trigger-at-crash-${run}.json`)
  } catch (err) { console.log(`# trigger-at-crash: the oplogs not written: ${String(err?.message ?? err)}`) }
}
await check("trigger-at-crash", async () => {
  await plan("b", 2, 500, 4000)
  const b = workerOwn()
  await until("it did not start", 20000, async () => { const es = log("b"); b.learn(es[0]?.agent); return es.length > 0 }, b)
  const [first] = log("b")
  const at = Date.now()
  const hit = await fetch(`${workerPath(first.agent)}/interrupt`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) })
  if (hit.status !== 200) throw new Error(`its interrupt answered ${hit.status}: ${(await hit.text()).slice(0, 200)}`)
  await until(`the interrupt did not land inside run b's invocation (tk-${run}-b-2) of ${first.agent}`, 5000, () => interruptedSince(first.agent, at - 50, `tk-${run}-b-2`), b)
    .catch((e) => { throw new Error(`${e.message}${lastRun?.refusal ? `: ${lastRun.refusal}` : ""}`) })
  // (the worker's oplog as the resume finds it, for the failure's account below: ticket 32's landing, a resumed
  // worker whose replay never finished, Golem's cursor waiting on a durable call's completion, 2026-12-23)
  const atResume = await oplogOf(first.agent).catch((e) => ({ unread: String(e?.message ?? e) }))
  const back = await fetch(`${workerPath(first.agent)}/resume`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) })
  if (back.status !== 200) throw new Error(`its resume answered ${back.status}: ${(await back.text()).slice(0, 200)}`)
  await until("it did not end after its worker was interrupted and resumed", 30000, async () => log("b").some((e) => e.done), b)
    .catch(async (e) => { await saidStuck(first.agent, atResume); throw e })
  // (once, as trigger-at-kept's: nothing kept or queued that could run it again, then its runs counted; no sleep)
  await until(`its run (tk-${run}-b-2) in ${first.agent} had not finished`, 25000, async () => { const r = runOfMark(await oplogOf(first.agent), `tk-${run}-b-2`, undefined, first.agent); return r.finished === true || /invocations of .* name/.test(r.refusal ?? "") }, b)
  const left = onceOf(await oplogOf(first.agent), timedPending(), { key: `tk-${run}-b-2`, noteAgent: first.agent })
  if (left.length > 0) throw new Error(`not once: ${left.join("; ")}`)
  const es = log("b")
  const done = es.filter((e) => e.done)
  if (done.length !== 1 || es.some((e) => e.n !== 2 || e.key !== `tk-${run}-b-2` || e.agent !== first.agent)) throw new Error(`a crashed run did not end once with its key: ${JSON.stringify(es)}`)
})
process.exit(failed ? 1 : 0)

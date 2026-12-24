// timer-ring (test.sh, the shared part, after `timer`): an actor's own timer fires, and its ticks end with it.
//
// TR-1 timer-rings: `alarmrun.ring` (500 ms, a fresh agent) answers "rang" within RING_BOUND, and the invocations its
//   agent took for that one ring are what one ring needs (`overRing`): its invoke once; each wake-up delivered at most
//   twice, its pair (the scheduled `deliver` and its waker's backstop, the second firing nothing), never more, which
//   would be a wire delivered again; at most one wake-up for its timer and one for each of the writer's looks at its
//   waiter while the call runs and until the waiter has closed (LEASE_EVERY more). Before, one count lumped them, a
//   look counted once though each is a pair: c3's ring of 959 ms, 4 wake-ups each delivered as its pair, was over
//   it. The model runs offline (`--mutants`: tick-tripled, tick-loop, invoke-twice; test.sh's setup part). Server
//   mutant `tick-loop` (receipt-retention-mutants.mjs: a `~tick` that finds no timer left arms another wake-up all
//   the same): too many wake-ups. (Its earlier half, a deployment that cannot be
//   read, went with the register, decision 509.)
//   node scripts/timer-ring.mjs <run> <the main component's id>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { need } from "./env.mjs"
import { execFile } from "node:child_process"
import { items } from "./oplog-items.mjs"

const run = Number(process.argv[2])
const component = process.argv[3]
// (read where a server is, not by the offline model, `--mutants`)
const api = process.argv.includes("--mutants") ? "" : need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
/** The provider's numbers (src/shem-golem.ts): the writer's watch's pace and its lease reads; and a wake-up's
 *  lateness through Golem's scheduler, measured up to 4.1 s (README, Timers). */
const ROUTER_SWEEP = 500, LEASE_EVERY = 3, WAKE_LATE = 4_100
const MILLIS = 500
/** A ring answers within its time, a wake-up's lateness twice (the waker's and the scheduled one), and 10 s for the
 *  CLI's call and the agent's creation. */
const RING_BOUND = MILLIS + 2 * WAKE_LATE + 10_000
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const agentOf = (r) => `ShemAlarmrun(${JSON.stringify(`arg:{"run":${r}}`)})`
/** A ring through the waiter, by the CLI, bounded: its output and how long it took. */
const ring = (r, bound) => new Promise((resolve) => {
  const t0 = Date.now()
  execFile("golem", ["agent", "invoke", "-L", `ShemCall("${run}-ring-${r}")`, "invoke", "alarmrun", `arg:{"run":${r}}`, "ring", JSON.stringify({ millis: MILLIS })],
    { encoding: "utf8", timeout: bound }, (e, out, err) => resolve({ text: String(out || err || e?.message), ms: Date.now() - t0, killed: e?.killed === true }))
})
/** The agent's oplog entries, through the REST API, each page from the one before's `next` (a page is cut by size as
 *  well as count). */
const oplog = async (name) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}/oplog?from=${from}&count=100`,
      { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    if (r.status !== 200) throw new Error(`the oplog of ${name}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    all.push(...items(j.entries).map((e) => e.entry ?? e))
    if (!j.next || (j.entries ?? []).length === 0) return all
    from = j.next.nextOplogIndex
  }
}
/** An invocation's wire: its kind (`t`) and, for a wake-up, its time (`at`), read from its input with its escapes
 *  dropped; `init` for one that carries no wire (the agent's `initialize` and its creator's `touch`). */
export const wireOf = (entry) => {
  const s = JSON.stringify(entry).replace(/\\+/g, "")
  const t = /"t":"([^"]+)"/.exec(s)?.[1]
  return t === undefined ? { t: "init" } : { t, ...(t === "~tick" ? { at: Number(/"at":(\d+)/.exec(s)?.[1]) } : {}) }
}
/** What one ring's invocations may be (`ms` the ring's time): its invoke once; each wake-up at most twice, its pair (the
 *  scheduled `deliver` and its waker's, the second firing nothing), never more, which would be a wire delivered again;
 *  and at most one wake-up for the ring's timer and one for each of the writer's looks at its waiter while the call
 *  runs and until the waiter has closed (LEASE_EVERY more). What is over: none, or why. */
export const overRing = (wires, ms) => {
  const invokes = wires.filter((w) => w.t === "invoke").length
  if (invokes !== 1) return `${invokes} invokes for one ring`
  const ticks = new Map()
  for (const w of wires) if (w.t === "~tick") ticks.set(w.at, (ticks.get(w.at) ?? 0) + 1)
  const again = [...ticks].filter(([, n]) => n > 2)
  if (again.length > 0) return `a wake-up delivered more than its pair: ${again.map(([at, n]) => `${at} ${n} times`).join(", ")}`
  const wakes = 1 + Math.ceil(ms / ROUTER_SWEEP) + LEASE_EVERY
  if (ticks.size > wakes) return `${ticks.size} wake-ups for one ring of ${ms} ms, more than the ${wakes} its timer and the writer's looks need (a ~tick loop?)`
  const other = wires.filter((w) => !["invoke", "~tick", "init"].includes(w.t))
  if (other.length > 2) return `${other.length} other wires for one ring: ${other.map((w) => w.t).join(", ")}`
  return undefined
}
if (process.argv.includes("--mutants")) {
  // (the model of a ring's oplog, offline: c3's ring of 959 ms, then each way it can be over)
  const pair = (at) => [{ t: "~tick", at }, { t: "~tick", at }]
  const ok = [{ t: "init" }, { t: "init" }, { t: "invoke" }, ...pair(1), ...pair(2), ...pair(3), ...pair(4)]
  // (each over case names the reason it must be refused for, and counts only by it; ring-ok is the control: if it is
  // refused, no verdict counts. Self-test: tick-tripled's wires judged by the invokes reason, which they keep)
  const cases = { "ring-ok": [ok, undefined], "tick-tripled": [[...ok, { t: "~tick", at: 2 }], "a wake-up delivered more than its pair"],
    "tick-loop": [[...ok, ...[5, 6, 7].flatMap(pair)], "a ~tick loop?"], "invoke-twice": [[...ok, { t: "invoke" }], "invokes for one ring"],
    "self-test-wrong-reason": [[...ok, { t: "~tick", at: 2 }], "invokes for one ring"] }
  const control = overRing(ok, 959)
  if (control !== undefined) { failed = true; console.log(`not ok - timer-ring-model ring-ok: HARNESS ERROR, the control refused (${control}); no verdict counts`) }
  else for (const [name, [w, reason]] of Object.entries(cases)) {
    let why
    try { why = overRing(w, 959) } catch (e) { failed = true; console.log(`not ok - timer-ring-model ${name}: HARNESS ERROR, ${String(e?.message ?? e)}`); continue }
    if (reason === undefined) console.log(`ok - timer-ring-model ${name}`)
    else if (name.startsWith("self-test-")) {
      if (why === undefined || !why.includes(reason)) console.log(`ok - timer-ring-model ${name}: not refused for "${reason}" (${why ?? "accepted"}), as it must be`)
      else { failed = true; console.log(`not ok - timer-ring-model ${name}: counted refused for "${reason}": ${why}`) }
    } else if (why !== undefined && why.includes(reason)) console.log(`ok - timer-ring-model ${name}: ${why}`)
    else { failed = true; console.log(`not ok - timer-ring-model ${name}: not refused for "${reason}": ${why ?? "accepted"}`) }
  }
  process.exit(failed ? 1 : 0)
}
await check("timer-rings", async () => {
  const r = await ring(run, RING_BOUND)
  if (!r.text.includes("rang")) throw new Error(`no "rang" in ${r.ms} ms (bound ${RING_BOUND} ms${r.killed ? ", cut off" : ""}): ${r.text.slice(-300)}`)
  // (the writer's looks end once the waiter has closed: a lease read at most LEASE_EVERY looks later)
  await new Promise((ok) => setTimeout(ok, (LEASE_EVERY + 2) * ROUTER_SWEEP))
  const wires = (await oplog(agentOf(run))).filter((e) => e.type === "AgentInvocationStarted").map(wireOf)
  const why = overRing(wires, r.ms)
  if (why !== undefined) throw new Error(`${why}: ${wires.map((w) => w.t + (w.at ? `@${w.at}` : "")).join(", ")}`)
  console.log(`# timer-rings: ${wires.length} invocations for one ring of ${r.ms} ms: ${wires.map((w) => w.t).join(", ")}`)
})

process.exit(failed ? 1 : 0)

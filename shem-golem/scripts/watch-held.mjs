// A caller still there is not taken for gone when Golem holds its call's inbox (README, Disconnects): Golem held one
// inbox 16.1 s on a snapshot's status checkpoint, with every invocation of it queued behind. A call's writer watches
// its reader (Invariant Q): every `ROUTER_SWEEP` it reads the reader's agent, and every `LEASE_EVERY` looks it reads
// the lease from the call's inbox (`lease`), judged when it runs, so a look queued behind a hold runs after it. Here six
// router calls to existing actors (`alarmrun.ring`, 40 s each, each actor made by a first call) are under way, polling
// their inboxes, each a slot of a pool inbox (decision 591: `ShemInbox("pool-3-<i>")`, each call's handle and slot
// read from its actor's oplog, the wire's reply-to); four times, each of the pool inboxes they are in is held 5 s (its traced `hold`, triggered), so the writer's looks at the lease and the router's polls
// queue behind it. Each call must be answered: a caller between two polls (a poll every `POLL_MAX`, 250 ms) when the
// hold began has not polled for 5 s when a look queued before its next poll runs, which is no lapse of its 10 s lease
// (`CALLER_LEASE`). Since the watch backs off (src/watch-pace.ts), its lease reads are few (its third look, about
// 3.5 s in, then each look once the gaps pass `WATCH_PACE / 2`), and a poll every 250 ms left a lease look queued in
// a hold before the router's next poll to chance: run 1512eab5 made the case in no inbox. So each call's router waits
// UNPOLLED before its first poll (`x-shem-test-unpolled`, traced): the first hold, from 2.5 s, then covers the third
// look's lease read with no poll queued before it; the caller then has not polled for at most UNPOLLED + HOLD, under
// its 10 s lease. The case is made only if, in some call's inbox, a `lease` was queued after a hold began and before
// any poll queued after it for that call (read from the pool inbox's oplog, each entry naming its slot's call). The
// `lease-by-poll-gap` mutant (`lapsed` in src/shem-golem.ts judging a lease lapsed once its caller's last poll is
// `4 * POLL_MAX` old, not `CALLER_LEASE`, as the pool inboxes' sweep once judged a caller between polls) fences such a
// call: its writer interrupts it, and it is answered interrupted. (Before, with the pool inboxes, the same case held
// all 16 pool inboxes through a reaper's `hold`, and the sweep was the look queued behind it.)
//   node scripts/watch-held.mjs <run> [<base URL>] [-- <golem args>...]
// Reads SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN, as helpers-gone.mjs does.
import { sayWhileQuiet } from "./said-progress.mjs"
import { need } from "./env.mjs"
import { execFile, execFileSync } from "node:child_process"
import { items, methodOf } from "./oplog-items.mjs"
// (said every 30 s it prints nothing else, said-progress.mjs)
sayWhileQuiet("watch-held")

const dash = process.argv.indexOf("--")
const [run, base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`] = process.argv.slice(2, dash < 0 ? undefined : dash)
const golemArgs = dash < 0 ? ["-L"] : process.argv.slice(dash + 1)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const HOLD = 5000, WAIT = 40_000, CALLS = 6, CYCLES = 4, UNPOLLED = 4500
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const keys = Array.from({ length: CALLS }, (_, i) => `arg:{"run":${Number(run) * 10 + i}}`)
const ring = (key, millis, headers = {}) => fetch(`${base}/alarmrun/${encodeURIComponent(key)}/ring`, { method: "POST", headers, body: JSON.stringify({ millis }), signal: AbortSignal.timeout(90_000) })
for (const key of keys) await (await ring(key, 1)).text()
const got = execFileSync("golem", ["component", "get", ...golemArgs, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const component = JSON.parse(got.slice(got.indexOf("{"))).componentId
const t0 = Date.now()
const calls = keys.map((key) => ring(key, WAIT, { "x-shem-test-unpolled": String(UNPOLLED) }).then(async (r) => ({ key, status: r.status, text: await r.text(), ms: Date.now() - t0 }),
  (e) => ({ key, status: 0, text: String(e), ms: Date.now() - t0 })))
// (an agent's entries since t0, read back from its last page; Golem leaves out an entry's body over a size, giving only
// its type and time: such an entry is kept with those)
const oplog = async (name) => {
  const path = `${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, headers = { authorization: `Bearer ${token}` }
  const meta = await fetch(path, { headers })
  if (meta.status !== 200) throw new Error(`${name}'s metadata: ${meta.status} ${(await meta.text()).slice(0, 200)}`)
  const last = Number((await meta.json()).lastOplogIndex ?? 0)
  const all = []
  for (let from = Math.max(1, last - 99); ; from = Math.max(1, from - 100)) {
    const page = await fetch(`${path}/oplog?count=100&from=${from}`, { headers })
    if (page.status !== 200) throw new Error(`${name}'s oplog: ${page.status} ${(await page.text()).slice(0, 200)}`)
    const j = await page.json()
    const es = items(j.entries)
    all.unshift(...es.filter((e) => !all.some((x) => x.oplogIndex === e.oplogIndex)))
    if (from === 1 || es.length === 0 || Date.parse(es[0].entry.timestamp) < t0) return all.filter((e) => Date.parse(e.entry.timestamp) >= t0)
  }
}
// (a string that is JSON, an enveloped call's body, decision 566, read into too)
const strings = (v) => v === null || typeof v !== "object" ? (typeof v === "string" ? [v, ...(/^[{[]/.test(v) ? (() => { try { return strings(JSON.parse(v)) } catch { return [] } })() : [])] : []) : Object.values(v).flatMap(strings)
// (each call's handle, from its `ring` wire in its actor's oplog: the actor's agent, `ShemAlarmrun(<key>)`)
const handles = new Map(), pools = new Map(), readFailed = new Map()
for (const by = Date.now() + 20_000; handles.size < CALLS && Date.now() < by; await sleep(250))
  for (const key of keys.filter((k) => !handles.has(k))) {
    const text = (await oplog(`ShemAlarmrun(${JSON.stringify(key)})`).catch((e) => { readFailed.set(key, String(e?.message ?? e)); return [] })).flatMap((e) => strings(e.entry.invocation ?? "")).join(" ")
    const h = [...text.matchAll(/\\?"handle\\?":\\?"(http-[^"\\]+)/g)].map((m) => m[1]).pop()
    const at = h === undefined ? undefined : new RegExp(`(pool-3-\\d+)~[^~]+~\\d+~\\d+~${h}`).exec(text)?.[1]
    if (h !== undefined && at !== undefined && /\\?"method\\?":\\?"ring/.test(text)) { handles.set(key, h); pools.set(h, `ShemInbox(${JSON.stringify(at)})`) }
  }
const wrong = []
if (handles.size < CALLS) wrong.push(`the handles of ${CALLS - handles.size} calls not found in their actors' oplogs within 20 s${readFailed.size > 0 ? ` (failed reads: ${[...readFailed].map(([k, e]) => `${k}: ${e}`).join("; ")})` : ""}`)
// (each pool inbox once: a hold holds every slot of it)
const inboxes = [...new Set(pools.values())]
const notHeld = []
for (let cycle = 0; cycle < CYCLES && inboxes.length > 0; cycle++) {
  // (the first once the calls are polling: the routers are made and the actors' invocations sent within 2 s)
  await sleep(cycle === 0 ? Math.max(0, 2500 - (Date.now() - t0)) : HOLD + 1500)
  // (without the CLI's live stream, and bounded: Golem 1.6.1 once never answered a hold's trigger, and the CLI's stream,
  // reconnecting every 10 ms to an agent it could not find, sent 366,348 requests in 15 minutes, until the server was
  // stopped: README, Test)
  await Promise.all(inboxes.map((inbox) => new Promise((resolve) =>
    execFile("golem", ["agent", "invoke", ...golemArgs, "--no-stream", "--trigger", inbox, "hold", String(HOLD)], { encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" },
      (e, out, err) => { if (e) notHeld.push(`${inbox}: ${e.killed ? "no answer in 60 s: " : ""}${String(err || e).slice(0, 300)}`); resolve() }))))
}
// (the case, read while the calls are still under way)
await sleep(HOLD + 500)
const name = methodOf
let made = 0
for (const inbox of inboxes) {
  const es = await oplog(inbox).catch((e) => { wrong.push(`${inbox}'s oplog not read: ${String(e?.message ?? e)}`); return [] })
  const holds = es.filter((e) => ["PendingAgentInvocation", "AgentInvocationStarted"].includes(e.entry.type) && name(e) === "hold")
  // (per call in it: the first look at the lease or poll for that call, its slot naming the handle)
  for (const call of [...pools].filter(([, a]) => a === inbox).map(([h]) => h))
    for (const h of holds) {
      const first = es.find((e) => e.oplogIndex > h.oplogIndex && e.entry.type === "PendingAgentInvocation" && ["lease", "poll"].includes(name(e)) && JSON.stringify(e.entry).includes(call))
      if (first !== undefined && name(first) === "lease") made++
    }
}
const answers = await Promise.all(calls)
wrong.push(...answers.filter((a) => a.status !== 200 || !a.text.includes("rang")).map((a) => `${a.key}${handles.has(a.key) ? ` (${handles.get(a.key)})` : ""}: ${a.status} ${a.text.slice(0, 160)} after ${a.ms} ms`))
if (notHeld.length > 0) wrong.push(`not held: ${notHeld.join("; ")}`)
if (made === 0 && wrong.length === 0) wrong.push("the case was not made: in no call's inbox was a look at the lease queued after a hold began and before any poll queued after it")
console.log(wrong.length === 0
  ? `ok - watch-held-inbox: ${CALLS} calls under way while their own inboxes were held ${HOLD} ms ${CYCLES} times, each answered (${answers.map((a) => `${a.ms} ms`).join(", ")}); ${made} times a look at the lease was queued before a caller's next poll`
  : `not ok - watch-held-inbox: ${wrong.join("; ")}`)
process.exit(wrong.length === 0 ? 0 : 1)

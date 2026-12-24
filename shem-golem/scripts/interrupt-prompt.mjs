// interrupt-prompt (test.sh): a caller that goes away has its invocation interrupted as soon as Golem lets the router
// know. Golem tells a router agent that waits for a non-streamed answer nothing of its caller's leaving until its HTTP
// session's cleanup timeout (2 s by default), when it interrupts the router agent and logs that (`interrupt_worker`, the
// router agent named in its span: README, Disconnects). The call's writer, the actor, watches its reader (Invariant Q):
// from its own timers (`~watch`), every `ROUTER_SWEEP` (500 ms), it reads the router's agent (Golem's
// `get_agent_metadata`, a host call in the actor's oplog that names the router), and the look that finds it ended
// interrupts the invocation in the same turn (the end wire the actor sends itself) and is its last look at that router.
// Five `hangs.hang` requests, each caller gone after 1.5 s: each invocation's end, its actor's last look at its router
// (the hangs actor's oplog), must come within PROMPT of Golem's logged interrupt of its router (read from Golem's server
// log: SHEM_GOLEM_SERVER_LOG, or the file the process listening on the REST API's port writes its output to), and
// after it. The last call's router waits UNPOLLED between sending the invocation and its first poll
// (`x-shem-test-unpolled`, traced only), so Golem ends it there: the writer watches its reader from the invocation's
// start, not from a poll (before its call was watched from a poll made before the send, that invocation never ended,
// deploy-check-1797189110404; evidence/watch/interrupt-prompt.txt). PROMPT is a bound for a server running nothing
// else: the look that ends a call is a turn of the actor's, brought by its waker (scripts/timer-prompt.mjs's bound),
// and its read a host call. Since the watch backs off (src/watch-pace.ts, the coordinator's ruling, 2026-12-17), a
// router Golem interrupts, which ends without a word, is found within the gap in force at its interrupt, counted from
// its call's start: each end must come within that gap plus PROMPT (the crash path's bound is the cap, `WATCH_CAP`; a
// reader that leaves tells its writer at once, scripts/watch-events.mjs). (The `no-writer-watch` mutant, which
// left the calls open, is gone: decision 509 no longer promises this interruption; ticket 101 changes this check.)
// the watch's count of looks is checked by watch-events.mjs's watch-backoff (mutant `no-backoff`). Before, the pool inboxes' watchers swept their callers: without their look at the routers
// the end came with the sweep, 3 s after the last poll, 3,311 ms to 3,403 ms after Golem's interrupt
// (evidence/watch/interrupt-prompt.txt); with it, 15 ms to 143 ms on four servers each running test.sh alone on one
// busy machine, and 2,836 ms to 4,789 ms beside watch-held's holds of every pool inbox (a parallel layout's trial,
// 2026-12-14). Run by test.sh:
// Each call is said with its own bound, the one it was compared against (`<took> ms of <bound> ms`), and the worst margin;
// a read-back makes the two one (`--said-check`, its mutant `allowance-said`).
//   node scripts/interrupt-prompt.mjs <run> | --said-check
import { need } from "./env.mjs"
import { gapAt } from "../src/watch-pace.ts"
import { execFileSync } from "node:child_process"
import { closeSync, openSync, readSync, statSync } from "node:fs"
import { items } from "./oplog-items.mjs"

const PROMPT = 1000, DROPPED = 1500, CALLS = 6, UNPOLLED = 6000
/** Each judged call (`{ took, bound }`) as said: `<took> ms of <bound> ms`. */
export const sayJudged = (judged) => judged.map((j) => `${j.took} ms of ${j.bound} ms`)
/** Whether what is said (`said`) is what was compared (`judged`): each pair read back from its text is the call's own. */
export const saidAgrees = (judged, said) => said.length === judged.length && said.every((t, i) => {
  const m = /^(\d+) ms of (\d+) ms$/.exec(t)
  return m !== null && Number(m[1]) === judged[i].took && Number(m[2]) === judged[i].bound
})
// (`--said-check`, test.sh's setup part, no server: the read-back holds for what sayJudged says, and refuses mutant
// `allowance-said` (each call said against PROMPT alone, as before, not its bound))
if (process.argv[2] === "--said-check") {
  const judged = [{ took: 15, bound: 1500 }, { took: 1981, bound: 3000 }]
  if (!saidAgrees(judged, sayJudged(judged))) { console.log("not ok - interrupt-prompt-said: the bounds said are not read back as compared"); process.exit(1) }
  const allowanceSaid = judged.map((j) => `${j.took} ms of ${PROMPT} ms`)
  if (saidAgrees(judged, allowanceSaid)) { console.log("not ok - interrupt-prompt-said mutant allowance-said: not caught"); process.exit(1) }
  console.log("ok - interrupt-prompt-said: each call's bound said is the one compared against; mutant allowance-said caught")
  process.exit(0)
}
const run = Number(process.argv[2]) + 70
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const path = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem/hangs/${encodeURIComponent(`arg:{"run":${run}}`)}`
const agent = `ShemHangs(${JSON.stringify(`arg:{"run":${run}}`)})`
const fail = (why) => { console.log(`not ok - interrupt-prompt: ${why}`); process.exit(1) }
const logPath = (() => {
  if (process.env.SHEM_GOLEM_SERVER_LOG) return process.env.SHEM_GOLEM_SERVER_LOG
  const pid = execFileSync("lsof", ["-nP", `-iTCP:${new URL(api).port || "80"}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n")[0]
  return /^n(\/.+)$/m.exec(execFileSync("lsof", ["-nP", "-a", "-p", pid, "-d", "1", "-Fn"], { encoding: "utf8" }))?.[1]
})()
if (logPath === undefined) fail("Golem's server log not found")
const logFrom = statSync(logPath).size
const comp = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()

await fetch(`${path}/open`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
for (let k = 0; k < CALLS; k++) {
  const c = new AbortController()
  setTimeout(() => c.abort(), DROPPED)
  // (each caller leaves at DROPPED, its abort the expected end; an answer before it, or another failure, is said)
  const early = await (async () => {
    try {
      const r = await fetch(`${path}/hang`, { method: "POST", signal: c.signal, headers: k === CALLS - 1 ? { "x-shem-test-unpolled": String(UNPOLLED) } : {} })
      return `${r.status} ${(await r.text()).slice(0, 200)}`
    } catch (e) { return e?.name === "AbortError" ? undefined : `failed: ${String(e?.message ?? e)}` }
  })()
  if (early !== undefined) fail(`hang call ${k} ended before its caller left: ${early}`)
  await new Promise((r) => setTimeout(r, 500))
}
let open = -1
for (let i = 0; i < 15 && open !== 0; i++) {
  await new Promise((r) => setTimeout(r, 1000))
  open = await fetch(`${path}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number, () => -1)
}
if (open !== 0) fail(`${open} still open 15 s after the last caller went`)

// the hangs actor's oplog: each hang call's handle and router agent (its wire's invocation context names the agent
// that sent it), and the actor's reads of each router's agent (`get_agent_metadata`, its request naming the router)
// (a string that is JSON, an enveloped call's body, decision 566, read into too)
const strings = (x, out = []) => { if (typeof x === "string") { out.push(x); if (/^[{[]/.test(x)) try { strings(JSON.parse(x), out) } catch {} } else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out); return out }
const entries = []
for (let from = 1; ;) {
  const j = await (await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })).json()
  entries.push(...items(j.entries).map((e) => ({ i: e.oplogIndex, type: (e.entry ?? e).type ?? e.entryType, t: Date.parse((e.entry ?? e).timestamp), fn: (e.entry ?? {}).functionName ?? "", input: strings((e.entry ?? {}).invocation ?? "").join(" "), all: JSON.stringify(e.entry ?? {}) })))
  if (!j.next || (j.entries ?? []).length === 0) break
  from = j.next.nextOplogIndex
}
const calls = new Map()
for (const e of entries) {
  const handle = /\\?"handle\\?":\\?"([^"\\]+)/.exec(e.input)?.[1], router = /ShemHttp\(\)\[([0-9a-f-]+)\]/.exec(e.input)
  if (handle !== undefined && /\\?"method\\?":\\?"hang/.test(e.input) && !calls.has(handle)) calls.set(handle, { router: router?.[0], uuid: router?.[1], begin: e.t })
}
// (each call's end, from the actor's oplog alone, as scripts/deploy-check.mjs's deploy-disconnect-prompt judges it: the
// first look at its router whose answer (the look's `End`) says it ended, Idle, Interrupted, Failed or Exited or no
// agent, followed in the same turn by a host call naming the call's handle; its time that answer's. No order is judged
// across the oplog and Golem's server log: window8's look came 2 ms before the logged interrupt's end, inside it)
const ROUTER_ENDED = new Set(["Idle", "Interrupted", "Failed", "Exited"]), STATUS = ["Running", "Idle", "Suspended", "Interrupted", "Retrying", "Failed", "Exited"]
for (const [h, c] of calls) {
  if (c.uuid === undefined) continue
  for (const look of entries.filter((x) => x.type === "Start" && /get_agent_metadata/.test(x.fn) && x.all.includes(c.uuid))) {
    const end = entries.find((x) => x.i > look.i && x.type === "End")
    if (end === undefined) continue
    const m = /"kind":"enum","value":\{"case":(\d+)\}/.exec(end.all), status = m === null ? undefined : STATUS[Number(m[1])]
    if (status !== undefined && !ROUTER_ENDED.has(status)) continue
    const finished = entries.find((x) => x.i > end.i && x.type === "AgentInvocationFinished")?.i ?? Infinity
    c.end = end.t
    if (entries.find((x) => x.i > end.i && x.i < finished && x.type === "Start" && x.all.includes(h)) === undefined) c.unordered = `${h}: the look that found its router ${status ?? "gone"} (oplog ${look.i}) is not followed in its turn by the call's end`
    break
  }
}

// Golem's interrupts of router agents, from its server log since this check began
await new Promise((r) => setTimeout(r, 1000))
const fd = openSync(logPath, "r"), buffer = Buffer.alloc(statSync(logPath).size - logFrom)
readSync(fd, buffer, 0, buffer.length, logFrom)
closeSync(fd)
const lines = buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n"), interrupts = new Map()
for (let k = 0; k < lines.length; k++) {
  // (the interrupt's start, its logged end less its `duration_ms`: the router may be found ended from then on, and a look
  // within the call, before its end is logged, is one that found it ended, run 626993b8's look 3 ms before the line)
  const m = /^\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.(\d+)Z)\s.*Call to executor succeeded, duration_ms: (\d+).*op: "interrupt_worker"/.exec(lines[k])
  if (!m) continue
  let name
  for (let j = k + 1; j < lines.length && lines[j].trim() !== "" && !/^\s*\d{4}-\d\d-\d\dT/.test(lines[j]); j++) name ??= /name: "((?:[^"\\]|\\.)*)" \}\)/.exec(lines[j])?.[1]
  if (name !== undefined) interrupts.set(name, [...(interrupts.get(name) ?? []), Date.parse(m[1]) + Number(m[2].slice(3, 6).padEnd(3, "0")) / 1000 - Number(m[3])])
}
const wrong = [], judged = []
for (const [h, c] of calls) {
  if (c.end === undefined) { wrong.push(`${h}: no look of its actor's at its router ${c.router}`); continue }
  const at = c.router === undefined ? undefined : interrupts.get(c.router)
  if (at === undefined || at.length !== 1) { wrong.push(`${h}: ${at?.length ?? "no"} interrupts of its router ${c.router} in Golem's server log`); continue }
  if (c.unordered !== undefined) { wrong.push(c.unordered); continue }
  // (a router Golem interrupts ends without a word: only the watch's look finds it, and the watch backs off (its gaps
  // `ROUTER_SWEEP` doubled to `WATCH_CAP`, src/watch-pace.ts, from the call's start, which starts them again): its
  // end within the gap in force then, plus PROMPT; a reader that leaves tells its writer at once, watch-events.mjs.
  // Each call's bound is computed once, here, and is both the one compared against and the one said)
  const j = { h, took: Math.max(0, Math.round(c.end - at[0])), bound: gapAt(at[0] - c.begin, 500) + PROMPT }
  judged.push(j)
  if (j.took > j.bound) wrong.push(`${h}: its end ${j.took} ms after Golem interrupted its router, past its bound ${j.bound} ms (the gap then plus ${PROMPT}) (${c.router} interrupted at ${new Date(at[0]).toISOString()}, its actor's last look at it at ${new Date(c.end).toISOString()})`)
}
if (calls.size !== CALLS) wrong.push(`${calls.size} hang calls in the actor's oplog, not ${CALLS}`)
const said = sayJudged(judged)
// (what is said is what was compared: read back from the text, each pair is the call's own `took` and `bound`)
if (!saidAgrees(judged, said)) fail(`the bounds said (${said.join(", ")}) are not the ones compared against`)
if (wrong.length > 0) fail(`${wrong.join("; ")} (each call's bound: the watch's gap at its interrupt plus ${PROMPT} ms, for a server running nothing else)`)
const worst = judged.reduce((w, j) => (j.bound - j.took < w.bound - w.took ? j : w))
console.log(`ok - interrupt-prompt: ${CALLS} callers gone (the last one's router ended before its first poll), each invocation's end (its actor's last look at its router) after Golem's logged interrupt of its router, of its bound (the watch's gap then plus ${PROMPT} ms): ${said.join(", ")}; worst margin ${worst.bound - worst.took} ms (${worst.took} of ${worst.bound})`)

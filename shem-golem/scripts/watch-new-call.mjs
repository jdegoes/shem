// watch-new-call (test.sh's latency part, beside interrupt-prompt): a new call an actor watches starts its watch's
// gaps again, a look already armed further off pulled forward (decision 681, src/watch-pace.ts: "A new call watched
// starts the gaps again"). An actor's watch is one timer for all its calls (`armWatch` in src/shem-golem.ts), its gap
// doubled each look from `ROUTER_SWEEP` (500 ms) to `WATCH_CAP` (8 s). Before decision 681 a new call reset the gap
// but left the look already armed where it was, so on an actor already watching a long call a new call's router was
// first looked at up to 8 s later, and a router Golem interrupted early in the new call was found that late.
// The case: a `hangs.hang` call whose caller stays (the long call), until its actor's looks at its router are
// `WATCH_CAP` apart (`LONG_GAP` at least); just after such a look, a second `hang` call (the new call), whose caller
// leaves at once (`DROPPED`), so that Golem interrupts its router after its cleanup timeout (2 s, README,
// Disconnects). Judged from the actor's oplog and Golem's server log, as interrupt-prompt judges:
// - its first look at the new call's router within `ROUTER_SWEEP` plus PROMPT of the new call's wire (the look
//   pulled forward), and
// - the new call's end, the look that found its router ended, within the gap in force at Golem's interrupt (`gapAt`
//   from the new call's start) plus PROMPT.
// The premise is said and checked: the long call's last look before the new call came `LONG_GAP` or more after the
// one before it, and the new call was sent within `SEND_AFTER` of that look, so the look armed then was about 8 s off.
// Mutant `watch-not-pulled` (receipt-retention-mutants.mjs: the armed look left where it was, as before): the first
// look at the new router comes about 8 s after its wire. PROMPT is a bound for a server running nothing else, as
// interrupt-prompt's.
//   node scripts/watch-new-call.mjs <run>
import { need } from "./env.mjs"
import { gapAt } from "../src/watch-pace.ts"
import { execFileSync } from "node:child_process"
import { closeSync, openSync, readSync, statSync } from "node:fs"
import { items } from "./oplog-items.mjs"

const PROMPT = 1000, ROUTER_SWEEP = 500, LONG_GAP = 7_000, SEND_AFTER = 1_000, DROPPED = 300, LONG_WAIT = 60_000
const run = Number(process.argv[2]) + 71
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const path = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem/hangs/${encodeURIComponent(`arg:{"run":${run}}`)}`
const agent = `ShemHangs(${JSON.stringify(`arg:{"run":${run}}`)})`
const fail = (why) => { console.log(`not ok - watch-new-call: ${why}`); process.exit(1) }
const logPath = (() => {
  if (process.env.SHEM_GOLEM_SERVER_LOG) return process.env.SHEM_GOLEM_SERVER_LOG
  const pid = execFileSync("lsof", ["-nP", `-iTCP:${new URL(api).port || "80"}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n")[0]
  return /^n(\/.+)$/m.exec(execFileSync("lsof", ["-nP", "-a", "-p", pid, "-d", "1", "-Fn"], { encoding: "utf8" }))?.[1]
})()
if (logPath === undefined) fail("Golem's server log not found")
const logFrom = statSync(logPath).size
const comp = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()

// the hangs actor's oplog, read on from where it was read to (each entry once): its hang calls (handle, router, the
// wire's time) and its looks at each router (`get_agent_metadata` naming it), as interrupt-prompt reads them
const strings = (x, out = []) => { if (typeof x === "string") { out.push(x); if (/^[{[]/.test(x)) try { strings(JSON.parse(x), out) } catch {} } else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out); return out }
const entries = []
let from = 1
const readOn = async () => {
  for (;;) {
    const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) return
    const j = await r.json()
    entries.push(...items(j.entries).map((e) => ({ i: e.oplogIndex, type: (e.entry ?? e).type ?? e.entryType, t: Date.parse((e.entry ?? e).timestamp), fn: (e.entry ?? {}).functionName ?? "", input: strings((e.entry ?? {}).invocation ?? "").join(" "), all: JSON.stringify(e.entry ?? e) })))
    if (!j.next || (j.entries ?? []).length === 0) return
    from = j.next.nextOplogIndex
  }
}
const callsSeen = () => {
  const calls = new Map()
  for (const e of entries) {
    const handle = /\\?"handle\\?":\\?"([^"\\]+)/.exec(e.input)?.[1], router = /ShemHttp\(\)\[([0-9a-f-]+)\]/.exec(e.input)
    if (handle !== undefined && /\\?"method\\?":\\?"hang/.test(e.input) && !calls.has(handle)) calls.set(handle, { router: router?.[0], uuid: router?.[1], begin: e.t })
  }
  return calls
}
const looksAt = (uuid) => entries.filter((x) => x.type === "Start" && /get_agent_metadata/.test(x.fn) && x.all.includes(uuid))
const iso = (t) => new Date(t).toISOString()

await fetch(`${path}/open`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
// the long call: its caller stays until the end of the check
const longCaller = new AbortController()
const longAnswered = fetch(`${path}/hang`, { method: "POST", signal: longCaller.signal }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 200)}`, (e) => e?.name === "AbortError" ? undefined : `failed: ${String(e?.message ?? e)}`)
let long, premise
try {
  // (its looks, read as they come, until two are `LONG_GAP` apart; the new call sent at once after the second)
  for (const by = Date.now() + LONG_WAIT; premise === undefined; await new Promise((r) => setTimeout(r, 100))) {
    if (Date.now() > by) fail(`the long call's looks never came ${LONG_GAP} ms apart within ${LONG_WAIT / 1000} s (looks at ${long === undefined ? "none" : looksAt(long.uuid).map((l) => iso(l.t)).join(", ")})`)
    const early = await Promise.race([longAnswered, new Promise((r) => setTimeout(() => r(undefined), 0))])
    if (early !== undefined) fail(`the long call ended before the check ended it: ${early}`)
    await readOn()
    long ??= [...callsSeen().values()][0]
    if (long?.uuid === undefined) continue
    const ls = looksAt(long.uuid)
    if (ls.length >= 2 && ls.at(-1).t - ls.at(-2).t >= LONG_GAP) premise = { last: ls.at(-1).t, gap: ls.at(-1).t - ls.at(-2).t }
  }
  // the new call: its caller gone after DROPPED, so Golem interrupts its router after its cleanup timeout
  const sent = Date.now()
  if (sent - premise.last > SEND_AFTER) fail(`the case was not made: the new call was sent ${sent - premise.last} ms after the long call's look, past ${SEND_AFTER} ms`)
  const c = new AbortController()
  setTimeout(() => c.abort(), DROPPED)
  const early = await fetch(`${path}/hang`, { method: "POST", signal: c.signal }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 200)}`, (e) => e?.name === "AbortError" ? undefined : `failed: ${String(e?.message ?? e)}`)
  if (early !== undefined) fail(`the new call ended before its caller left: ${early}`)
  // (its end: the look that found its router ended, within 20 s, past the 8 s a look armed before it may wait)
  let fresh, end
  for (const by = Date.now() + 20_000; end === undefined && Date.now() < by; await new Promise((r) => setTimeout(r, 250))) {
    await readOn()
    fresh ??= [...callsSeen().entries()].find(([h]) => h !== [...callsSeen().keys()][0])
    if (fresh?.[1].uuid === undefined) continue
    const ROUTER_ENDED = new Set(["Idle", "Interrupted", "Failed", "Exited"]), STATUS = ["Running", "Idle", "Suspended", "Interrupted", "Retrying", "Failed", "Exited"]
    for (const look of looksAt(fresh[1].uuid)) {
      const e = entries.find((x) => x.i > look.i && x.type === "End")
      if (e === undefined) continue
      const m = /"kind":"enum","value":\{"case":(\d+)\}/.exec(e.all), status = m === null ? undefined : STATUS[Number(m[1])]
      if (status !== undefined && !ROUTER_ENDED.has(status)) continue
      end = e.t
      break
    }
  }
  if (fresh === undefined) fail("the new call's wire is not in the actor's oplog")
  const [h, call] = fresh
  const looks = looksAt(call.uuid)
  if (looks.length === 0) fail(`${h}: no look of its actor's at its router ${call.router} within 20 s`)
  if (end === undefined) fail(`${h}: no look found its router ${call.router} ended within 20 s (looks at ${looks.map((l) => `+${l.t - call.begin} ms`).join(", ")})`)
  // Golem's interrupt of the new call's router, from its server log since this check began (interrupt-prompt's read)
  await new Promise((r) => setTimeout(r, 1000))
  const fd = openSync(logPath, "r"), buffer = Buffer.alloc(statSync(logPath).size - logFrom)
  readSync(fd, buffer, 0, buffer.length, logFrom)
  closeSync(fd)
  const lines = buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n")
  let interrupted
  for (let k = 0; k < lines.length; k++) {
    const m = /^\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.(\d+)Z)\s.*Call to executor succeeded, duration_ms: (\d+).*op: "interrupt_worker"/.exec(lines[k])
    if (!m) continue
    let name
    for (let j = k + 1; j < lines.length && lines[j].trim() !== "" && !/^\s*\d{4}-\d\d-\d\dT/.test(lines[j]); j++) name ??= /name: "((?:[^"\\]|\\.)*)" \}\)/.exec(lines[j])?.[1]
    if (name === call.router) interrupted = Date.parse(m[1]) + Number(m[2].slice(3, 6).padEnd(3, "0")) / 1000 - Number(m[3])
  }
  if (interrupted === undefined) fail(`${h}: no interrupt of its router ${call.router} in Golem's server log`)
  const firstLook = looks[0].t - call.begin, firstBound = ROUTER_SWEEP + PROMPT
  const took = Math.max(0, Math.round(end - interrupted)), bound = gapAt(interrupted - call.begin, ROUTER_SWEEP) + PROMPT
  const said = `the long call's look ${premise.gap} ms after the one before, the new call sent ${sent - premise.last} ms after it; the new call's first look at its router ${firstLook} ms after its wire (bound ${firstBound} ms), its end ${took} ms after Golem's interrupt of its router (bound ${bound} ms, the gap then plus ${PROMPT} ms)`
  const wrong = []
  if (firstLook > firstBound) wrong.push(`the new call's first look at its router came ${firstLook} ms after its wire, past ${firstBound} ms: the look armed for the long call was not pulled forward`)
  if (took > bound) wrong.push(`the new call's end came ${took} ms after Golem's interrupt of its router, past ${bound} ms`)
  if (wrong.length > 0) fail(`${wrong.join("; ")} (${said}; looks at +${looks.map((l) => l.t - call.begin).join(" ms, +")} ms from its wire)`)
  console.log(`ok - watch-new-call: ${said}`)
} finally {
  longCaller.abort()
}
process.exit(0)

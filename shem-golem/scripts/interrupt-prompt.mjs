// interrupt-prompt (test.sh): a caller that goes away has its invocation interrupted as soon as Golem lets the router
// know. Golem tells a router agent that waits for a non-streamed answer nothing of its caller's leaving until its HTTP
// session's cleanup timeout (2 s by default), when it interrupts the router agent and logs that (`interrupt_worker`, the
// router agent named in its span: README, Disconnects). Five `hangs.hang` requests, each caller gone after 1.5 s: each
// invocation's end wire (the actor's oplog) must come within PROMPT of Golem's logged interrupt of its router (read
// from Golem's server log: SHEM_GOLEM_SERVER_LOG, or the file the process listening on the REST API's port writes its
// output to). Without the watch's look at the routers, the end came with the pool inbox's sweep, 3 s after the last poll:
// 3,311 ms to 3,403 ms after Golem's interrupt (evidence/watch/interrupt-prompt.txt). The last call's router waits
// UNPOLLED between sending the invocation and its first poll (`x-shem-test-unpolled`, traced only), so Golem ends it
// there: before its call was watched from a poll made before the send, that invocation never ended (deploy-check-
// 1797189110404; evidence/watch/interrupt-prompt.txt). PROMPT is a bound for a server running nothing else: the sweep
// that ends a call is an invocation of its pool inbox, queued behind whatever that inbox runs. Run beside watch-held on
// one server (a parallel layout's trial, 2026-12-14), each of whose reaper `hold`s keeps every pool inbox 5 s, end wires
// came 2,836 ms to 4,789 ms after Golem's interrupt (in Golem's log, the latest's watcher waited on a `sweep` its inbox ran
// only once the hold ended), and a call whose inbox was held past its caller's 1.5 s never reached the actor (5 calls, not
// 6); on four servers each running test.sh alone on the same busy machine, 15 ms to 143 ms. Run by test.sh:
//   node scripts/interrupt-prompt.mjs <run>
import { execFileSync } from "node:child_process"
import { closeSync, openSync, readSync, statSync } from "node:fs"

const PROMPT = 1000, DROPPED = 1500, CALLS = 6, UNPOLLED = 6000
const run = Number(process.argv[2]) + 70
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const path = `${(process.env.SHEM_GOLEM_HTTP ?? "http://shem.localhost:9006").replace(/\/+$/, "")}/shem/hangs/${encodeURIComponent(`arg:{"run":${run}}`)}`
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
  await fetch(`${path}/hang`, { method: "POST", signal: c.signal, headers: k === CALLS - 1 ? { "x-shem-test-unpolled": String(UNPOLLED) } : {} }).then((r) => r.text()).catch(() => undefined)
  await new Promise((r) => setTimeout(r, 500))
}
let open = -1
for (let i = 0; i < 15 && open !== 0; i++) {
  await new Promise((r) => setTimeout(r, 1000))
  open = await fetch(`${path}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number, () => -1)
}
if (open !== 0) fail(`${open} still open 15 s after the last caller went`)

// the hangs actor's wires: each hang call's handle and router agent (its invocation context names the agent that sent
// it), and its end wire
const strings = (x, out = []) => { if (typeof x === "string") out.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out); return out }
const entries = []
for (let from = 1; ;) {
  const j = await (await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })).json()
  entries.push(...(j.entries ?? []).map((e) => ({ t: Date.parse((e.entry ?? e).timestamp), input: strings((e.entry ?? {}).invocation ?? "").join(" ") })))
  if (!j.next || (j.entries ?? []).length === 0) break
  from = j.next.nextOplogIndex
}
const calls = new Map()
for (const e of entries) {
  const handle = /\\?"handle\\?":\\?"([^"\\]+)/.exec(e.input)?.[1], router = /ShemHttp\(\)\[[0-9a-f-]+\]/.exec(e.input)?.[0]
  if (handle !== undefined && /\\?"method\\?":\\?"hang/.test(e.input) && !calls.has(handle)) calls.set(handle, { router })
}
for (const [h, c] of calls) c.end = entries.find((x) => x.input.includes(h) && /\\?"t\\?":\\?"end\\?"/.test(x.input))?.t

// Golem's interrupts of router agents, from its server log since this check began
await new Promise((r) => setTimeout(r, 1000))
const fd = openSync(logPath, "r"), buffer = Buffer.alloc(statSync(logPath).size - logFrom)
readSync(fd, buffer, 0, buffer.length, logFrom)
closeSync(fd)
const lines = buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n"), interrupts = new Map()
for (let k = 0; k < lines.length; k++) {
  const m = /^\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.(\d+)Z)\s.*Call to executor succeeded.*op: "interrupt_worker"/.exec(lines[k])
  if (!m) continue
  let name
  for (let j = k + 1; j < lines.length && lines[j].trim() !== "" && !/^\s*\d{4}-\d\d-\d\dT/.test(lines[j]); j++) name ??= /name: "((?:[^"\\]|\\.)*)" \}\)/.exec(lines[j])?.[1]
  if (name !== undefined) interrupts.set(name, [...(interrupts.get(name) ?? []), Date.parse(m[1]) + Number(m[2].slice(3, 6).padEnd(3, "0")) / 1000])
}
const wrong = [], shares = []
for (const [h, c] of calls) {
  if (c.end === undefined) { wrong.push(`${h}: no end wire`); continue }
  const at = c.router === undefined ? undefined : interrupts.get(c.router)
  if (at === undefined || at.length !== 1) { wrong.push(`${h}: ${at?.length ?? "no"} interrupts of its router ${c.router} in Golem's server log`); continue }
  shares.push(c.end - at[0])
  if (c.end - at[0] > PROMPT) wrong.push(`${h}: its end wire ${Math.round(c.end - at[0])} ms after Golem interrupted its router (${c.router} interrupted at ${new Date(at[0]).toISOString()}, the end wire at ${new Date(c.end).toISOString()})`)
}
if (calls.size !== CALLS) wrong.push(`${calls.size} hang calls in the actor's oplog, not ${CALLS}`)
if (wrong.length > 0) fail(`${wrong.join("; ")} (bound ${PROMPT} ms, for a server running nothing else)`)
console.log(`ok - interrupt-prompt: ${CALLS} callers gone (the last one's router ended before its first poll), each invocation's end wire ${Math.round(Math.min(...shares))} ms to ${Math.round(Math.max(...shares))} ms after Golem's logged interrupt of its router (bound ${PROMPT} ms)`)

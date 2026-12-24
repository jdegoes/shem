// A call's inbox, for the checks that read it by the CLI (decision 591): a slot of a pool inbox, `ShemInbox("pool-3-<i>")`,
// chosen by the call handle's SHA-256 and probed through all of them, as src/shem-golem.ts's `poolInboxOf` does. The
// inbox's test methods `held` and `timeUp`, given the call's handle, act on the slot that call holds now.
// And a function call's pooled worker (decision 598): `ShemFunction("w-3-<j>-<i>")`, claimed through slot i of its claim
// agent `ShemInbox("wpool-3-<j>")`, whose typed test method `workers` answers its slots; and whether a run of a worker
// ended its invocation, from the worker's oplog.
//   import { heldAt, heldIn, poolOrder, POOL_INBOXES, slotOf, workerSlot, runEnded, runsOf, runsIn } from "./pool-slots.mjs"
import { createHash } from "node:crypto"
import { need } from "./env.mjs"

/** The host's default inbox count (`pool.inboxes`, `POOL_DEFAULTS`); the checks' components keep the default. */
export const POOL_INBOXES = 16
/** The pool inboxes a call's slot is in, in the order its reader probes them: its own first. */
export const poolOrder = (handle, inboxes = POOL_INBOXES, type = "ShemInbox") => {
  const h = parseInt(createHash("sha256").update(handle).digest("hex").slice(0, 8), 16)
  return Array.from({ length: inboxes }, (_, k) => `${type}("pool-3-${(h + k) % inboxes}")`)
}
/** Whether any pool inbox still holds a slot for the call, asked of all of them by the CLI (`args`: the CLI's flags
 *  before the agent, `-L` by default): the agent that does, or none. A read that fails throws. */
export const heldIn = async (handle, { args = ["-L"], inboxes = POOL_INBOXES, type = "ShemInbox" } = {}) => {
  const seen = await Promise.all(poolOrder(handle, inboxes, type).map(async (a) => [a, await heldAt(a, handle, args)]))
  return seen.find(([, h]) => h !== null)?.[0]
}
/** One pool inbox's `held` for the call: what its slot for it says, or null where it holds none. A read that fails
 *  throws. */
export const heldAt = async (agent, handle, args = ["-L"]) => {
  const { execFile } = await import("node:child_process")
  // (the CLI reaches the server named by the environment, never a default one)
  need("GOLEM_BUILTIN_LOCAL_URL")
  return new Promise((resolve, reject) => execFile("golem", ["agent", "invoke", ...args, "--format", "json", agent, "held", JSON.stringify(handle)], { encoding: "utf8", timeout: 60_000 }, (e, out, err) => {
    const line = out?.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    if (e || line === undefined) return reject(new Error(`${agent} held ${handle}: ${String(err || e?.message || out).replace(/\s+/g, " ").slice(-200)}`))
    resolve(JSON.parse(JSON.parse(line).resultJson.value.value))
  }))
}
/** A pooled worker's claim agent and slot index (decision 598), from its id, `ShemFunction("w-3-<j>-<i>")`, or after
 *  its slot's `r`th retirement `ShemFunction("w-3-<j>-<i>-r<r>")` (ticket 32; a component id before a `/` dropped).
 *  Throws for any other id. */
export const slotOf = (worker) => {
  const m = /^ShemFunction\("w-3-(\d+)-(\d+)(?:-r(\d+))?"\)$/.exec(worker.replace(/^[^/]*\//, ""))
  if (m === null) throw new Error(`${worker} is not a pooled worker`)
  return { agent: `ShemInbox("wpool-3-${m[1]}")`, i: Number(m[2]), j: Number(m[1]), r: Number(m[3] ?? 0) }
}
/** The pooled worker of slot `i` of claim agent `j` in its `r`th retirement, as src/shem-golem.ts's `workerIdOf`. */
export const workerOf = (j, i, r = 0) => `ShemFunction("w-3-${j}-${i}${r > 0 ? `-r${r}` : ""}")`
/** A pooled worker's slot as its claim agent says it now (`workers`): `{ gen, winc?, call? }`, `call` its held call
 *  (`handle`, `name`, `began`, ...), or undefined if the slot was never used. A read that fails throws. */
export const workerSlot = async (worker, args = ["-L"]) => {
  const { execFile } = await import("node:child_process")
  need("GOLEM_BUILTIN_LOCAL_URL")
  const { agent, i } = slotOf(worker)
  return new Promise((resolve, reject) => execFile("golem", ["agent", "invoke", ...args, "--format", "json", agent, "workers"], { encoding: "utf8", timeout: 60_000 }, (e, out, err) => {
    const line = out?.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    if (e || line === undefined) return reject(new Error(`${agent} workers: ${String(err || e?.message || out).replace(/\s+/g, " ").slice(-200)}`))
    resolve(JSON.parse(JSON.parse(line).resultJson.value.value).workers[String(i)])
  }))
}
/** The runs in a worker's oplog as `golem agent oplog` prints it (`text`) whose invocation names `mark` (a handle, a
 *  run tag), in order: whether each has ended (an `INVOKE COMPLETED` after it before any other invocation). Pure. */
export const runsIn = (text, mark) => {
  const entries = String(text).split(/\n#\d+:/).map((e) => e.replace(/^\s*owner:[^\n]*\n/, "").trimStart())
  const out = []
  entries.forEach((e, k) => {
    if (!(e.startsWith("INVOKE run") && e.includes(mark))) return
    let ended = false
    for (const x of entries.slice(k + 1)) { if (x.startsWith("INVOKE COMPLETED")) { ended = true; break } if (/^INVOKE (?!COMPLETED)/.test(x)) break }
    out.push({ ended })
  })
  return out
}
/** Whether the main component's agent `id` is there, by one REST read of its metadata (`agentGone` decides "not
 *  there"); any other answer throws, naming it. */
const workerThere = async (id) => {
  const { agentGone } = await import("../src/oplog-page.ts")
  const { execFileSync } = await import("node:child_process")
  const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
  const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 })
  const component = JSON.parse(out.slice(out.indexOf("{"))).componentId
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }, signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  if (r.status === 200) return true
  if (agentGone(r.status, text)) return false
  throw new Error(`${id}'s metadata: ${r.status} ${text.slice(0, 200)}`)
}
/** `runsIn` of a worker's oplog read now by the CLI. A read that fails throws.
 *  `beforeTrigger`: the read made before anything was sent to the worker. A pooled worker comes into being with its
 *  first run (decision 598), so a worker a late header names may not exist yet: Golem's answer that it is not there
 *  (`agentGone`, one REST read of its metadata) is then no runs, `[]`. Only then: after a trigger the worker must
 *  exist, and a read of one that does not throws, naming it (window8's router-first-call-stall and router-unconfirmed,
 *  2026-12-21: the read before the trigger threw for a worker first made 16 min later). */
export const runsOf = async (worker, mark, args = ["-L"], { beforeTrigger = false } = {}) => {
  const { execFile } = await import("node:child_process")
  need("GOLEM_BUILTIN_LOCAL_URL")
  const id = worker.replace(/^[^/]*\//, "")
  if (beforeTrigger && !(await workerThere(id))) return []
  const text = await new Promise((resolve, reject) => execFile("golem", ["agent", "oplog", ...args, id], { encoding: "utf8", timeout: 120_000, maxBuffer: 512 * 1024 * 1024 }, (e, out, err) =>
    e ? reject(new Error(`${id} oplog: ${String(err || e.message).replace(/\s+/g, " ").slice(-200)}`)) : resolve(out)))
  return runsIn(text, mark)
}
/** Whether the worker's invocation of `run` whose wire holds `mark` (a string unique to the call, its argument's run
 *  tag, say) has ended, from the worker's oplog: an `INVOKE COMPLETED` after it, before any other invocation. Undefined
 *  if no such run is in the oplog. A read that fails throws. */
export const runEnded = async (worker, mark, args = ["-L"]) => {
  const { execFile } = await import("node:child_process")
  need("GOLEM_BUILTIN_LOCAL_URL")
  const id = worker.replace(/^[^/]*\//, "")
  const text = await new Promise((resolve, reject) => execFile("golem", ["agent", "oplog", ...args, id], { encoding: "utf8", timeout: 120_000, maxBuffer: 512 * 1024 * 1024 }, (e, out, err) =>
    e ? reject(new Error(`${id} oplog: ${String(err || e.message).replace(/\s+/g, " ").slice(-200)}`)) : resolve(out)))
  const entries = text.split(/\n#\d+:/).map((e) => e.replace(/^\s*owner:[^\n]*\n/, "").trimStart())
  const k = entries.findIndex((e) => e.startsWith("INVOKE run") && e.includes(mark))
  if (k < 0) return undefined
  for (const e of entries.slice(k + 1)) { if (e.startsWith("INVOKE COMPLETED")) return true; if (/^INVOKE (?!COMPLETED)/.test(e)) return false }
  return false
}

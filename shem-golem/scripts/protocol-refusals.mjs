// Calls of another Shem protocol with no one waiting for them (decision 570, the coordinator's ruling): each kind of
// such call, made at the previous protocol (`PROTOCOL - 1`) straight to a current agent through the CLI, is refused by
// name (both protocols, "no origin to tell"), at warning level in the agent's own log where it has one, is
// not read (its body, nonsense for the method, is never decoded: the refusal is the protocol's, not the body's), and
// leaves the agent serving.
//   node scripts/protocol-refusals.mjs <run> <main component id>
// Checks, one a kind:
//   refused-tell: an actor's `deliver` (a tell, a helper's wire, a waker's wake-up: every wire to an actor);
//   refused-closing: an inbox's `letGo` and a function call's input slot's `inRelease` (closing calls; each on a pool
//   inbox's name, the slot in the body never read, decision 591);
//   refused-waker: a waker's `wake` (an ephemeral helper: its answer only);
//   refused-serves: the actor answers its next call through the router.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { envelope, PROTOCOL } from "./envelope.mjs"
import { items } from "./oplog-items.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const [runText, main] = process.argv.slice(2)
const run = Number(runText)
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const OLD = PROTOCOL - 1
const NONSENSE = { nonsense: true }
const key = `arg:{"run":${run + 5}}`
const alarm = `ShemAlarmrun("arg:{\\"run\\":${run + 5}}")`
const ring = () => fetch(`${base}/alarmrun/${encodeURIComponent(key)}/ring`, { method: "POST", body: JSON.stringify({ millis: 10 }), signal: ownSignal(90_000, routeOwn(`${base}/alarmrun/${encodeURIComponent(key)}/ring`)) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
/** An awaited CLI call of `method` at the previous protocol: its text (an enveloped method answers a result). */
const oldCall = (agent, method) => {
  const r = spawnSync("golem", ["agent", "invoke", "-L", "--no-stream", agent, method, ...envelope(NONSENSE, OLD)], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", timeout: 90_000 })
  return `${r.stdout ?? ""}${r.stderr ?? ""}`
}
const named = (text, what) => {
  assert.match(text, new RegExp(`speaks Shem's Golem protocol ${PROTOCOL}, and was called at protocol ${OLD}`), `${what}: not refused by both protocols: ${text.slice(-400)}`)
  assert.match(text, /no origin to tell/, `${what}: not said to have no origin to tell: ${text.slice(-400)}`)
  assert.doesNotMatch(text, /does not decode/, `${what}: its body was read: ${text.slice(-400)}`)
}
/** An agent's metadata, or undefined. */
const meta = async (name) => {
  const r = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
  return r.status === 200 ? r.json() : undefined
}
/** Whether an agent's oplog has a log line with `text`: every page read, each from the one before's `next` (a page is
 *  cut by size as well as count, so one shorter than `count` is not the last; full run 2 read an actor's first page
 *  only and missed its refusal). */
// (`from`: an index taken before the call, `endOf`: a pool inbox is shared by every call, and an earlier run's refusal
// in its oplog would pass for this one's)
const logged = async (name, text, start = 1) => {
  for (let from = start; ;) {
    const r = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}/oplog?from=${from}&count=200`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    assert.equal(r.status, 200, `${name}'s oplog from ${from}: ${r.status}`)
    const j = await r.json()
    if (items(j.entries).some((e) => JSON.stringify(e.entry).includes(text))) return true
    if (!j.next || (j.entries ?? []).length === 0) return false
    from = j.next.nextOplogIndex
  }
}
/** The index after an agent's last oplog entry (1 for an agent not yet made): where a call made now begins. */
const endOf = async (name) => {
  let end = 1
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}/oplog?from=${from}&count=200`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    if (r.status === 404) return end
    assert.equal(r.status, 200, `${name}'s oplog from ${from}: ${r.status}`)
    const j = await r.json()
    for (const e of items(j.entries)) end = Math.max(end, Number(e.oplogIndex) + 1)
    if (!j.next || (j.entries ?? []).length === 0) return end
    from = j.next.nextOplogIndex
  }
}
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
await check("refused-tell", async () => {
  assert.equal(await ring(), '200 "rang"', "the actor did not answer first")
  const from = await endOf(alarm)
  named(oldCall(alarm, "deliver"), "an actor's deliver")
  assert.ok(await logged(alarm, "no origin to tell", from), `${alarm}'s log from ${from} does not name the refusal`)
  const m = await meta(alarm)
  assert.ok(m !== undefined && m.status !== "Failed", `the refusal failed the actor: ${JSON.stringify(m ?? null).slice(0, 200)}`)
})
await check("refused-closing", async () => {
  for (const [agent, method] of [[`ShemInbox("pool-3-${run % 16}")`, "letGo"], [`ShemInbox("pool-3-${(run + 1) % 16}")`, "inRelease"]]) {
    const from = await endOf(agent)
    named(oldCall(agent, method), `${agent}.${method}`)
    assert.ok(await logged(agent, "no origin to tell", from), `${agent}'s log from ${from} (the index before this call) does not name the refusal`)
    const m = await meta(agent)
    assert.ok(m === undefined || m.status !== "Failed", `the refusal failed ${agent}: ${m?.status}`)
  }
})
// (a waker is keyed by the wake-up it serves, `ShemWaker(wake: string)`: any key makes one)
await check("refused-waker", async () => named(oldCall(`ShemWaker("pr-${run}")`, "wake"), "a waker's wake"))
await check("refused-serves", async () => {
  const r = await ring()
  assert.equal(r, '200 "rang"', `after the refusals the actor answered ${r.slice(0, 300)}`)
})
process.exit(failed ? 1 : 0)

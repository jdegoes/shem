// Agents made by an earlier revision of the Golem provider (scripts/old-revision/shem-golem.ts, from before tickets 20
// and 26): Golem keeps an agent on the revision it was made with, so such an agent kept completing a router request's
// promise (and hung for good once the request's caller had gone, ticket 26) and left a receipt interrupted by its
// attach without an end (ticket 20). The router now moves an actor's agent to the current revision before addressing
// it. test.sh runs `create` with the old revision deployed, then deploys the current one and runs `check`.
//   node scripts/old-agents.mjs create <run>   makes the agents (one hung, as before the fix), notes them in golem-temp
//   node scripts/old-agents.mjs check <run> <main component id> <other component id>   checks them on the current revision
// Prints `ok - <name>` or `not ok - <name>: ...` for each check; exits non-zero on any failure.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Http, Invocation, ShemProvider } from "shem"

const [mode, runText, main, otherComponent] = process.argv.slice(2)
const run = Number(runText)
const base = "http://localhost:9006/shem"
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const notes = new URL(`../golem-temp/old-agents-${run}.json`, import.meta.url)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HrCounter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, hang: { result: Schema.Number }, open: { result: Schema.Number } }
})
const go = (effect) => Effect.runPromise(Effect.provide(effect, ShemProvider.remote({ actors: [HrCounter] }).pipe(Layer.provideMerge(Http.provider(base)))))
const ring = (r, millis, ms) => fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${r}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis }), signal: AbortSignal.timeout(ms) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
/** A call left by its caller at 0.7 s that ends at 2 s, with no caller (what hung an agent of the old revision). */
const leave = async (r) => { await ring(r, 2000, 700); await sleep(3500) }
/** A Golem agent's metadata, through the REST API. */
const agent = async (component, name) => {
  const c = await (await fetch(`${api}/v1/components/${component}`, { headers: { authorization: `Bearer ${token}` } })).json()
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } })
  return { current: c.revision, ...(r.status === 200 ? await r.json() : {}) }
}
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}

if (mode === "create") {
  // (a) an agent hung on the old revision: a call left by its caller, then ended
  await ring(run + 1, 100, 30000)
  await leave(run + 1)
  const stuck = await ring(run + 1, 100, 5000)
  if (stuck.startsWith("200")) throw new Error(`the old revision did not hang: ${stuck}`)
  // (b) an idle agent of the old revision, to leave a call to later (ticket 26 on an agent made before it)
  await ring(run + 2, 100, 30000)
  // (c) a receipt submitted to an agent of the old revision (its keeper's address has no `record`, ticket 20)
  const made = await go(Effect.gen(function* () {
    const c = yield* Actor.create(HrCounter)({ start: 0 })
    const r = yield* c.hang.submit()
    return { id: Actor.idOf(c), receipt: r }
  }))
  // (d) another component's actor type, made on the old revision
  const other = await fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }) }).then((x) => x.text())
  assert.ok(other.includes('"result"'), other)
  writeFileSync(notes, JSON.stringify(made))
  console.log(`made old agents for ${run}`)
  process.exit(0)
}

const made = JSON.parse(readFileSync(notes, "utf8"))
await check("old-agent-hung-recovers", async () => {
  const started = Date.now()
  const got = await ring(run + 1, 100, 90000)
  assert.equal(got, '200 "rang"', `the agent hung on the old revision answered ${got} after ${Date.now() - started} ms`)
  const a = await agent(main, `ShemAlarmrun("arg:{\\"run\\":${run + 1}}")`)
  assert.equal(a.componentRevision, a.current, `still on revision ${a.componentRevision}`)
})
await check("old-agent-caller-gone-then-end", async () => {
  const before = await agent(main, `ShemAlarmrun("arg:{\\"run\\":${run + 2}}")`)
  assert.ok(before.componentRevision < before.current, `the agent was not made on an earlier revision: ${before.componentRevision}`)
  await ring(run + 2, 100, 90000)
  await leave(run + 2)
  const started = Date.now()
  const got = await ring(run + 2, 100, 30000)
  assert.equal(got, '200 "rang"', `a later call answered ${got} after ${Date.now() - started} ms`)
  assert.ok(Date.now() - started < 10000, `a later call took ${Date.now() - started} ms`)
})
await check("old-receipt-reattach-interrupted", () => go(Effect.gen(function* () {
  const c = Actor.fromId(HrCounter)(made.id)
  const r = made.receipt
  const first = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(HrCounter)(r), (call) => call), "2 seconds"))
  assert.ok(Exit.isFailure(first) && !Exit.hasInterrupts(first), "the first attach timed out")
  let open = -1
  for (let i = 0; i < 20 && open !== 0; i++) { yield* Effect.promise(() => sleep(1000)); open = yield* c.open() }
  assert.equal(open, 0, "the invocation was not interrupted")
  for (const n of [1, 2]) {
    const started = Date.now()
    const again = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(HrCounter)(r), (call) => call), "30 seconds"))
    assert.ok(Exit.isFailure(again) && Exit.hasInterrupts(again), `attach ${n} after the interruption did not end interrupted (${Date.now() - started} ms): ${again}`)
    assert.ok(Date.now() - started < 10000, `attach ${n} took ${Date.now() - started} ms`)
  }
})))
await check("old-agent-other-component", async () => {
  const name = `ShemOtick("arg:{\\"run\\":\\"old${run}\\"}")`
  const before = await agent(otherComponent, name)
  assert.ok(before.componentRevision < before.current, `the agent was not made on an earlier revision: ${before.componentRevision}`)
  const got = await fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }), signal: AbortSignal.timeout(90000) }).then((x) => x.text())
  assert.ok(got.includes('"result"'), got)
  const after = await agent(otherComponent, name)
  assert.equal(after.componentRevision, after.current, `still on revision ${after.componentRevision}`)
})
process.exit(failed ? 1 : 0)

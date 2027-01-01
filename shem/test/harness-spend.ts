// A harness actor's spend (ticket 513): `GET /<harness>/<key>` (what `shem inspect` prints) carries `spend`, what the
// prompts it is running have spent against its limit, read from its snapshot as stored, with no turn run: `unit`
// `steps` (the model steps `maxSteps` bounds), `limit` its `maxSteps`, and each running prompt's handle (as `serving`
// lists it) with the steps it has taken. Only a loop harness has it; an actor of another type has none. The process's
// `Budget` is not attributed to an actor and is not shown. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { Deferred, Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Fn, Harness, Http, Model, ShemProvider } from "../src/shem/index.js"
import type { Inspected } from "../src/shem/internal/inspect.js"
import { textOf } from "../src/shem/cli/inspect.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("harness-spend")

const ok = (name: string) => console.log(`ok - ${name}`)

// (a tool the model calls at each step but its last, so each step is one more model call)
const Tick = Fn.define("tick", { result: Schema.Number })
const tick = Fn.implement(Tick)(() => Effect.succeed(1))
/** A prompt's text names the step it is held at (`hold 3`): that step's model call waits on the prompt's latch, and
 *  says it has been reached; every earlier step calls `tick`; the held step answers once let go. */
const held = new Map<string, { readonly reached: Deferred.Deferred<void>; readonly go: Deferred.Deferred<void> }>()
const holdAt = (text: string) => { const h = { reached: Deferred.makeUnsafe<void>(), go: Deferred.makeUnsafe<void>() }; held.set(text, h); return h }
const model = Model.scripted((a) => {
  const first = a.messages[0]
  const text = first !== undefined && first.role === "user" ? first.text : ""
  const at = Number(/hold (\d+)/.exec(text)?.[1] ?? 1)
  const step = a.messages.filter((m) => m.role === "tool").length + 1
  if (step < at) return { text: `step ${step}`, calls: [{ id: `t${step}`, name: "tick", params: {} }] }
  const h = held.get(text)
  if (h === undefined) return { text: "done" }
  return Effect.andThen(Deferred.succeed(h.reached, undefined), Effect.as(Deferred.await(h.go), { text: "done" }))
})

const Counter = Actor.define("counter", { methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
const Tight = Harness.named("tight")

const main = async () => {
  const scope = Effect.runSync(Scope.make())
  const env = Layer.mergeAll(
    ShemProvider.host(Harness.loop({ tools: [Tick] })),
    ShemProvider.host(Harness.loop({ as: Tight, tools: [Tick], maxSteps: 4 })),
    ShemProvider.host(counter)
  ).pipe(Layer.provide(Layer.mergeAll(model, tick)), Layer.provideMerge(ShemProvider.memory))
  const ctx = await Effect.runPromise(Layer.buildWithScope(env, scope))
  const handle = await Effect.runPromise(Effect.provide(Http.handler(Harness.Harness, Tight, Counter, { inspection: Http.bearer({ token: "t513" }) }) as Effect.Effect<Http.Handler, never, any>, ctx) as never) as Http.Handler
  const auth = { authorization: "Bearer t513" }
  const post = async (path: string, body?: unknown) => {
    const r = await handle(new Request(`http://x${path}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: auth }))
    return { status: r.status, body: JSON.parse(await r.text()) as any }
  }
  const inspect = async (path: string) => {
    const r = await handle(new Request(`http://x${path}`, { headers: auth }))
    assert.equal(r.status, 200)
    return JSON.parse(await r.text()) as Inspected
  }
  const create = async (type: string) => encodeURIComponent((await post(`/${type}`, { instructions: "Answer.", workspace: null })).body.key as string)
  const submit = async (type: string, key: string, text: string) => (await post(`/${type}/${key}/prompt/receipts`, { text })).body.handle as string
  const wait = (d: Deferred.Deferred<void>) => Effect.runPromise(Deferred.await(d))
  /** A receipt's answer: the text of its last line's result. */
  const answer = async (path: string) => {
    const lines = (await (await handle(new Request(`http://x${path}`, { method: "POST", headers: auth }))).text()).trim().split("\n")
    return (JSON.parse(lines[lines.length - 1]!) as { result: { text: string } }).result.text
  }

  // ---------------------------------------------------------------- SPEND1 a harness with nothing running
  const h = await create("harness")
  const idle = await inspect(`/harness/${h}`)
  assert.deepEqual(idle.spend, { unit: "steps", limit: 16, prompts: [] })
  const c = (await post("/counter")).body.key as string
  assert.equal((await inspect(`/counter/${encodeURIComponent(c)}`)).spend, undefined, "a counter has no spend")
  assert.ok(!("spend" in (await inspect(`/counter/${encodeURIComponent(c)}`))), "the key is left out")
  ok("SPEND1 inspect shows a loop harness's spend, its unit (model steps) and limit (maxSteps, 16 by default) and no prompt while none runs; an actor of another type has no spend key")

  // ---------------------------------------------------------------- SPEND2 running prompts, each its own steps
  const one = holdAt("first, hold 3"), two = holdAt("second, hold 1")
  const h1 = await submit("harness", h, "first, hold 3")
  await wait(one.reached)
  const h2 = await submit("harness", h, "second, hold 1")
  await wait(two.reached)
  const running = await inspect(`/harness/${h}`)
  assert.deepEqual(new Set(running.serving.map((s) => s.handle)), new Set([h1, h2]))
  assert.deepEqual([...running.spend!.prompts].sort((a, b) => a.handle.localeCompare(b.handle)), [{ handle: h1, steps: 3 }, { handle: h2, steps: 1 }].sort((a, b) => a.handle.localeCompare(b.handle)))
  assert.equal(running.spend!.limit, 16)
  // (reading it runs no turn)
  for (let i = 0; i < 3; i++) await inspect(`/harness/${h}`)
  assert.equal((await inspect(`/harness/${h}`)).turn, running.turn, "no turn run by reading")
  // (one ends: it is no longer listed)
  await Effect.runPromise(Deferred.succeed(two.go, undefined))
  assert.equal(await answer(`/harness/${h}/prompt/receipts/${h2}`), "done")
  assert.deepEqual((await inspect(`/harness/${h}`)).spend!.prompts, [{ handle: h1, steps: 3 }])
  await Effect.runPromise(Deferred.succeed(one.go, undefined))
  assert.equal(await answer(`/harness/${h}/prompt/receipts/${h1}`), "done")
  assert.deepEqual((await inspect(`/harness/${h}`)).spend!.prompts, [])
  ok("SPEND2 each running prompt is listed by its serving handle with the model steps it has taken (3 and 1, held there); reading runs no turn; a prompt that ends leaves the list")

  // ---------------------------------------------------------------- SPEND3 a harness's own limit, at it
  const t = await create("tight")
  const at = holdAt("tight, hold 4")
  const ht = await submit("tight", t, "tight, hold 4")
  await wait(at.reached)
  const atLimit = await inspect(`/tight/${t}`)
  assert.deepEqual(atLimit.spend, { unit: "steps", limit: 4, prompts: [{ handle: ht, steps: 4 }] })
  await Effect.runPromise(Deferred.succeed(at.go, undefined))
  assert.equal(await answer(`/tight/${t}/prompt/receipts/${ht}`), "done")
  ok("SPEND3 a harness made with maxSteps 4 shows limit 4, and a prompt at its last step, 4 of 4, which then ends")

  // ---------------------------------------------------------------- SPEND4 shem inspect's text prints it
  assert.deepEqual(textOf(atLimit).filter((l) => l.startsWith("spend")), [`spend    4 of 4 steps  ${ht}`])
  assert.deepEqual(textOf(idle).filter((l) => l.startsWith("spend")), ["spend    no prompt running, 16 steps each"])
  assert.deepEqual(textOf(await inspect(`/counter/${encodeURIComponent(c)}`)).filter((l) => l.startsWith("spend")), [], "no spend line for a counter")
  ok("SPEND4 shem inspect prints a spend line for a harness: each running prompt's steps of its limit and its handle, or none running and the limit; none for another actor")
  await Effect.runPromise(Scope.close(scope, Exit.void))
}

await main()
process.exit(0)

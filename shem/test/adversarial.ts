/**
 * Adversarial regressions: each check is a bug an adversarial read found
 * (it failed before its fix; decision 183). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { existsSync, mkdirSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Idempotency, Invocation, Model, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"
import { Sandbox } from "../src/shem/Workspace.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "3 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV1
// `Call.one`: at most one child. A second `call` on an occupied slot
// replaces the node without interrupting the first request, which then
// runs for ever (and its end is delivered to the second node).
const log: Array<string> = []
const Hang = Fn.define("hang", { argument: { tag: Schema.String } })
const hang = Fn.implement(Hang)(({ tag }) => Effect.andThen(Effect.sync(() => { log.push(`started ${tag}`) }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log.push(`interrupted ${tag}`) }))))
const Twice = Actor.define("twice", { methods: { run: { result: Schema.Number } } })
const twice = Actor.implement(Twice)({
  methods: {
    run: Method.implement(Twice.methods.run)({
      calls: { h: Call.one(Hang), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.h({ tag: "a" }), request.h({ tag: "b" }), request.t({ millis: 20 })],
        response: { t: ({ succeed }) => [succeed(1)] }
      }
    })
  }
})
const adv1 = check("ADV1 a second call on a Call.one slot leaves no request running once the invocation ends", Effect.gen(function* () {
  const c = Actor.client(Twice)()
  assert.equal(yield* c.run(), 1)
  yield* Effect.sleep("50 millis")
  // every request the slot started was answered or interrupted: none is left running
  const started = log.filter((l) => l.startsWith("started ")).map((l) => l.slice(8))
  const stopped = log.filter((l) => l.startsWith("interrupted ")).map((l) => l.slice(12))
  assert.deepEqual(started.filter((t) => !stopped.includes(t)), [], `still running: ${JSON.stringify(log)}`)
}).pipe(Effect.provide(ShemProvider.host(twice).pipe(Layer.provideMerge(hang), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV2
// The loop harness clears steering once no prompt is open, in `ended`;
// `interrupt` interrupts prompts, which runs no `ended`, so steering an interrupted
// prompt already took is given again to the next prompt.
const Slow = Fn.define("slow", { description: "Slow work", result: Schema.String })
const slow = Fn.implement(Slow)(() => Effect.as(Effect.sleep(40), "done"))
const secondStep: Array<ReadonlyArray<Model.Entry>> = []
const firstOfTwo: Array<ReadonlyArray<Model.Entry>> = []
const model = Model.scripted((a) => {
  const prompt = a.messages.find((m) => m.role === "user" && !m.text.startsWith("[steering]"))
  const text = prompt && prompt.role === "user" ? prompt.text : ""
  if (text === "one") {
    if (!a.messages.some((m) => m.role === "tool")) return { text: "", calls: [{ id: "s1", name: "slow", params: {} }] }
    secondStep.push(a.messages)
    return Effect.never                                  // the second step hangs: it is interrupted
  }
  firstOfTwo.push(a.messages)
  return { text: "fine" }
})
const adv2 = check("ADV2 steering an interrupted prompt took is not given again to the next prompt", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const one = yield* Effect.forkChild(Effect.exit(Ch.runForEach(h.prompt({ text: "one" }),
    (e: Harness.Event) => e.type === "tool" ? h.steer.trigger({ text: "be brief" }) : Effect.void)))
  for (let i = 0; i < 100 && secondStep.length === 0; i++) yield* Effect.sleep("10 millis")
  assert.ok(secondStep[0]?.some((m) => m.role === "user" && m.text === "[steering] be brief"), "the first prompt's second step took the steering")
  yield* h.interrupt()
  assert.ok(Exit.hasInterrupts(yield* Fiber.join(one)))
  yield* Ch.runDrain(h.prompt({ text: "two" }))
  const steering = firstOfTwo[0]!.filter((m) => m.role === "user" && m.text.startsWith("[steering]"))
  assert.deepEqual(steering, [], `the next prompt's first step: ${JSON.stringify(firstOfTwo[0])}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [Slow] })).pipe(
  Layer.provide(Layer.mergeAll(model, slow)), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV3
// WorkspaceLocal confines paths and links to the workspace; a dangling link
// passes the check (its target does not exist, so its parent is checked) and
// the write follows it out of the workspace.
const root = tempDir(join(tmpdir(), "shem-adv-root-")), outside = tempDir(join(tmpdir(), "shem-adv-out-"))
const adv3 = check("ADV3 WorkspaceLocal: writing through a dangling link does not leave the workspace", Effect.gen(function* () {
  const dir = join(resolve(root), Idempotency.derive("w1"))   // the adapter's directory for workspace "w1"
  mkdirSync(dir, { recursive: true })
  symlinkSync(join(outside, "escaped.txt"), join(dir, "link"))   // as a checked-out repository may hold
  const write = Fn.client(Sandbox.write)
  yield* Effect.exit(write({ workspace: "w1", path: "link", content: "escaped" }))
  assert.equal(existsSync(join(outside, "escaped.txt")), false, `a file was written outside the workspace: ${join(outside, "escaped.txt")}`)
}).pipe(Effect.provide(WorkspaceLocal.layer(root))))

// ---------------------------------------------------------------- ADV4
// A receipt re-attaches "from any process"; two attachments of one receipt
// in one process: the memory provider keeps one listener per handle, so the
// first attachment never hears the end (on Cluster, both do).
const Job = Actor.define("job", { methods: { slow: { result: Schema.Number } } })
const job = Actor.implement(Job)({
  methods: {
    slow: Method.implement(Job.methods.slow)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.t({ millis: 50 })], response: { t: ({ succeed }) => [succeed(7)] } }
    })
  }
})
const adv4 = check("ADV4 two attachments of one receipt both receive its end", Effect.gen(function* () {
  const c = Actor.client(Job)()
  const receipt = yield* c.slow.submit()
  const attached = () => Effect.forkChild(Effect.exit(Effect.timeout(Effect.flatten(Invocation.attach(Job)(receipt)), "500 millis")))
  const first = yield* attached(), second = yield* attached()
  const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)]
  assert.ok(Exit.isSuccess(b) && b.value === 7, `second: ${String(b)}`)
  assert.ok(Exit.isSuccess(a) && a.value === 7, `first: ${Exit.isFailure(a) ? String(a.cause) : String(a.value)}`)
}).pipe(Effect.provide(ShemProvider.host(job).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.memoryStore)))))

// ---------------------------------------------------------------- ADV5
// An actor's creation inside an actor completes in the creator's turn, but
// the created actor's `init` waits in the in-memory queue. A process that
// dies after the creator's snapshot is saved, and before the created actor's
// is, leaves the creator holding the id of an actor that will never exist:
// recovery resends requests, not creations.
const Box = Actor.define("box", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const box = Actor.implement(Box)({
  state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
const Maker = Actor.define("maker", { methods: { make: { result: Schema.Number } } })
const maker = Actor.implement(Maker)({
  methods: {
    make: Method.implement(Maker.methods.make)({
      calls: { c: Call.one(Actor.create(Box)), n: Call.one(Box.methods.next) },
      on: {
        start: ({ request }) => [request.c({ start: 41 })],
        response: {
          c: ({ response, request }) => Exit.isSuccess(response) ? [request.n(undefined, response.value)] : [],
          n: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)]
        }
      }
    })
  }
})
const adv5 = check("ADV5 a creation survives a process that dies right after the creator's turn is saved", Effect.gen(function* () {
  const saved = new Map<string, string>()
  let clients: string | undefined
  let dead = false
  /** The store as the disk sees it: the process dies right after saving the creator's turn
   *  that holds the created actor's id (nothing later reaches the disk). */
  const dying = Layer.succeed(ShemProvider.Store, {
    save: (id: string, snap: string) => Effect.sync(() => { if (dead) return; saved.set(id, snap); if (id.startsWith("maker/") && snap.includes('"key":"create:')) dead = true }),
    load: (id: string) => saved.get(id),
    ids: () => [...saved.keys()],
    saveClients: (json: string) => Effect.sync(() => { if (!dead) clients = json }),
    loadClients: () => clients
  })
  const disk = Layer.succeed(ShemProvider.Store, {
    save: (id: string, snap: string) => Effect.sync(() => { saved.set(id, snap) }), load: (id: string) => saved.get(id), ids: () => [...saved.keys()],
    saveClients: (json: string) => Effect.sync(() => { clients = json }), loadClients: () => clients
  })
  const boot = (store: Layer.Layer<ShemProvider.Store>) =>
    // (typed loosely: only what runs is under test here)
    ShemProvider.host(maker, box).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
  // process 1: submit; the process "dies" (nothing more reaches the disk)
  const receipt = yield* Effect.gen(function* () {
    const r = yield* Actor.client(Maker)().make.submit()
    yield* Effect.sleep("20 millis")
    return r
  }).pipe(Effect.provide(boot(dying)))
  assert.ok(dead, "the creator's turn was never saved")
  // process 2, over what reached the disk
  const result = yield* Effect.flatten(Invocation.attach(Maker)(receipt)).pipe(Effect.provide(boot(disk)))
  assert.equal(result, 42, "the creator's request to the actor it created was interrupted: that actor does not exist")
}))

// ---------------------------------------------------------------- ADV6
// Every invocation has an idempotency key, the caller's or a fresh one (spec
// §12); a function called at POST /fn/<name> without an Idempotency-Key
// header runs with none.
const KeyOf = Fn.define("keyOf", { result: Schema.NullOr(Schema.String) })
const keyOf = Fn.implement(KeyOf)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => k ?? null))
const adv6 = check("ADV6 a function called over HTTP without an Idempotency-Key still has a key", Effect.gen(function* () {
  const handle = yield* Http.handler(KeyOf)
  const r = yield* Effect.promise(() => handle(new Request("http://shem/fn/keyOf", { method: "POST" })))
  assert.equal(r.status, 200)
  const key = (yield* Effect.promise(() => r.json())) as string | null
  assert.notEqual(key, null, "the implementation ran without an idempotency key")
}).pipe(Effect.provide(Layer.mergeAll(keyOf, ShemProvider.memory))))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
  yield* adv4
  yield* adv5
  yield* adv6
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

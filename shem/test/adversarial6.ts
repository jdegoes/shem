/**
 * Adversarial regressions, pass 6: each check is a bug an adversarial read
 * found (it failed before its fix; decision 188). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV6-1
// Entering a request mode puts a placeholder in its slot (decision 187); its
// request's `Opened` takes the placeholder if it has no handle yet. The
// placeholder does not say which Enter it holds the place of. Re-entering
// the SAME mode (new argument) before the first Enter's request opened
// replaces the placeholder with an identical one: the first (superseded)
// request then opens into it and becomes the mode, and the request of the
// Enter made last is orphaned. Here `go` enters `a` with "a1", queued behind
// request `c`, whose start emits; the actor then enters `a` again with "a2".
const log1: Array<string> = []
const Hang1 = Fn.define("hang61", { argument: { tag: Schema.String } })
const hang1 = Fn.implement(Hang1)(({ tag }) => Effect.andThen(Effect.sync(() => { log1.push(`started ${tag}`) }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log1.push(`interrupted ${tag}`) }))))
const Machine1 = Actor.define("machine61", { methods: { go: {} } })
const machine1 = Actor.implement(Machine1)({
  children: {
    c: Child.one(Child.request(Hang1, { emit: Schema.String, on: { start: ({ emit }) => [emit("ready")] } })),
    m: Child.modes({ a: Hang1 })
  },
  on: { yielded: { c: ({ enter }) => [enter("m", "a", { tag: "a2" })] } },
  methods: { go: ({ client, enter }) => [client(Hang1)({ tag: "c" }), enter("m", "a", { tag: "a1" })] }
})
const adv61 = check("ADV6-1 re-entering a request mode before its request opened runs the latest Enter's request", Effect.gen(function* () {
  const c = yield* Actor.client(Machine1)()
  yield* c.go()
  yield* Effect.sleep("30 millis")
  const running = log1.filter((l) => l.startsWith("started ")).map((l) => l.slice(8)).filter((t) => !log1.includes(`interrupted ${t}`))
  assert.deepEqual(running.sort(), ["a2", "c"], `requests running: ${JSON.stringify(running)}; log: ${JSON.stringify(log1)}`)
}).pipe(Effect.provide(ShemProvider.host(machine1).pipe(Layer.provideMerge(hang1), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV6-2
// `succeedFor(h, v)` ends "another invocation I serve" (README, Ops). The
// engine handles it only when the node issuing it is the invocation node's
// parent (`childByHandle(path, …)` in engine.ts `structural`), and End is not
// among the outputs `effects` turns into wires: from any deeper node (a mode,
// here, holding the waiting caller's handle, kept in state with
// `Fn.incomingSchema` as the README says) it is dropped without a defect,
// and the caller waits for ever. (`emitFor` on the same handle works from any
// node: effects send it.)
const Approver2 = Actor.define("approver62", { methods: {
  approve: { result: Schema.Boolean },
  decide: {}, which: { result: Schema.String } } })
const HandleArg2 = Schema.Struct({ h: Fn.incomingSchema(Approver2.methods.approve) })
const approver2 = Actor.implement(Approver2)({
  children: { m: Child.modes({ deciding: Child.mode({ argument: HandleArg2, state: HandleArg2, init: (a: { h: unknown }) => a,
    on: { start: ({ state, succeedFor }: any) => [succeedFor(state.h, true)] } } as never) }) },
  methods: {
    approve: Child.invocation(Approver2.methods.approve, {}),
    decide: (({ serving, enter }: any) => Object.values(serving.approve).map((h) => enter("m", "deciding", { h }))) as never,
    which: (({ children, succeed }: any) => [succeed(children.m?.mode ?? "none")]) as never
  }
} as never)
const adv62 = check("ADV6-2 succeedFor from a mode ends the invocation the actor serves", Effect.gen(function* () {
  const c = yield* Actor.client(Approver2)()
  const fiber = yield* Effect.forkChild(c.approve())
  yield* Effect.sleep("20 millis")
  yield* c.decide()
  const exit = yield* Effect.exit(Effect.timeout(Fiber.join(fiber), "500 millis"))
  const mode = yield* (c as any).which()
  assert.ok(Exit.isSuccess(exit) && exit.value === true, `the mode is ${mode}; approve answered ${String(exit)}`)
}).pipe(Effect.provide(ShemProvider.host(approver2 as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV6-3
// The same for `interrupt(h)`, "one I made" (Ops): decision 110 lets a node
// use what its ancestors hold, and `send(h, …)` on an ancestor's request
// works from any node, but `interrupt` of a request the actor (an ancestor)
// made, issued from a mode, is dropped: the request runs on.
const log3: Array<string> = []
const Hang3 = Fn.define("hang63", {})
const hang3 = Fn.implement(Hang3)(() => Effect.andThen(Effect.sync(() => { log3.push("started") }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log3.push("interrupted") }))))
const Stopper3 = Actor.define("stopper63", { methods: { go: {}, stop: {} } })
const HArg3 = Schema.Struct({ h: Fn.outgoingSchema(Hang3) })
const stopper3 = Actor.implement(Stopper3)({
  children: {
    c: Child.one(Hang3),
    m: Child.modes({ stopping: Child.mode({ argument: HArg3, state: HArg3, init: (a: unknown) => a,
      on: { start: ({ state, interrupt }: any) => [interrupt(state.h)] } } as never) })
  },
  methods: {
    go: (({ client }: any) => [client(Hang3)()]) as never,
    stop: (({ children, enter }: any) => children.c ? [enter("m", "stopping", { h: children.c })] : []) as never
  }
} as never)
const adv63 = check("ADV6-3 interrupt from a mode stops a request the actor made", Effect.gen(function* () {
  const c = yield* Actor.client(Stopper3)()
  yield* (c as any).go()
  yield* Effect.sleep("20 millis")
  yield* (c as any).stop()
  yield* Effect.sleep("20 millis")
  assert.deepEqual(log3, ["started", "interrupted"], `log: ${JSON.stringify(log3)}`)
}).pipe(Effect.provide(ShemProvider.host(stopper3 as never).pipe(Layer.provideMerge(hang3), Layer.provideMerge(ShemProvider.memory)))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv61
  yield* adv62
  yield* adv63
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

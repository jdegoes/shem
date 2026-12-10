/**
 * Adversarial regressions, pass 7: each check is a bug an adversarial read
 * found (it failed before its fix; decision 189). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV7-1
// A request node interrupting its own callee (`interrupt(callee)`) ends, as
// interrupted, and its parent hears `done` (engine `structural`, "an
// invocation interrupting its own caller"). Decision 188's `holderOf` now
// searches the parent's children first and finds the node itself, so it is
// removed as if its parent had removed it: the parent never hears `done`.
const log1: Array<string> = []
const Hang1 = Fn.define("hang71", {})
const hang1 = Fn.implement(Hang1)(() => Effect.andThen(Effect.sync(() => { log1.push("started") }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log1.push("interrupted") }))))
const Parent1 = Actor.define("parent71", { methods: { go: {}, seen: { result: Schema.String } } })
const parent1 = Actor.implement(Parent1)({
  state: Schema.String, calls: { c: Call.one(Call.handled(Hang1, { on: { start: ({ callee, interrupt }: any) => [interrupt(callee)] } } as never)) },
  on: { start: () => ({ state: "nothing" }), response: { c: ({ response }: any) => ({ state: Exit.hasInterrupts(response) ? "interrupted" : `done ${JSON.stringify(response)}` }) } },
  methods: {
    go: (({ request }: any) => [request.c()]) as never,
    seen: (({ state, succeed }: any) => [succeed(state)]) as never
  }
} as never)
const adv71 = check("ADV7-1 a request interrupting its own callee is done, and its parent hears it", Effect.gen(function* () {
  const c = Actor.client(Parent1)()
  yield* (c as any).go()
  yield* Effect.sleep("30 millis")
  const seen = yield* (c as any).seen()
  assert.equal(seen, "interrupted", `the parent saw: ${seen}; log: ${JSON.stringify(log1)}`)
}).pipe(Effect.provide(ShemProvider.host(parent1 as never).pipe(Layer.provideMerge(hang1), Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV7-2
// The same for a linked child: one that interrupts its own callee ends, and
// a linked child's end ends its parent ("lives and dies with its parent").
// With `holderOf` the linked child is removed silently: the invocation runs
// on without its linked child, and its caller waits for ever.
const Hang2 = Fn.define("hang72", {})
const hang2 = Fn.implement(Hang2)(() => Effect.never)
const Svc2 = Actor.define("svc72", { methods: { work: { result: Schema.Number } } })
const svc2 = Actor.implement(Svc2)({
  methods: {
    work: Method.implement(Svc2.methods.work)({
      calls: { h: Call.linked(Call.handled(Hang2, { on: { start: ({ callee, interrupt }: any) => [interrupt(callee)] } } as never)) },
      startWith: { h: () => undefined }
    } as never)
  }
} as never)
const adv72 = check("ADV7-2 a linked child interrupting its own callee ends its parent", Effect.gen(function* () {
  const c = Actor.client(Svc2)()
  const exit = yield* Effect.exit(Effect.timeout(c.work(), "500 millis"))
  assert.ok(Exit.isFailure(exit) && !String(exit.cause).includes("Timeout"), `work answered ${String(exit)}`)
}).pipe(Effect.provide(ShemProvider.host(svc2 as never).pipe(Layer.provideMerge(hang2), Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV7-3
// An invocation child ending its own caller with `interrupt(caller)` (as
// Workspace.ts's `op` does) should be heard by the actor's `ended`.
const Svc3 = Actor.define("svc73", { methods: { work: {}, seen: { result: Schema.String } } })
const svc3 = Actor.implement(Svc3)({
  state: Schema.String, methods: {
    work: Method.implement(Svc3.methods.work)({ on: { start: ({ caller, interrupt }: any) => [interrupt(caller)] } } as never),
    seen: (({ state, succeed }: any) => [succeed(state)]) as never
  },
  on: { start: () => ({ state: "nothing" }), ended: { work: ({ outcome }: any) => ({ state: Exit.hasInterrupts(outcome) ? "interrupted" : "other" }) } }
} as never)
const adv73 = check("ADV7-3 an invocation interrupting its own caller is heard by ended, as interrupted", Effect.gen(function* () {
  const c = Actor.client(Svc3)()
  const exit = yield* Effect.exit(Effect.timeout((c as any).work(), "500 millis"))
  const seen = yield* (c as any).seen()
  assert.equal(seen, "interrupted", `work answered ${String(exit)}; ended saw ${seen}`)
}).pipe(Effect.provide(ShemProvider.host(svc3 as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv71
  yield* adv72
  yield* adv73
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

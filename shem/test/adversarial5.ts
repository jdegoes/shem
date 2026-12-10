/**
 * Adversarial regressions, pass 5: each check is a bug an adversarial read
 * found (it failed before its fix; decision 187). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import { Actor, Budget, Fn, ShemProvider, Call } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV5-1
// `Child.modes`: one mode at a time, the last entered (decisions 185, 186).
// Decision 186 orphans a request mode that opens while another mode is in
// its slot, on the reasoning that the other was entered since. That holds
// for a data mode (created when entered) but not for another request mode:
// request modes are created only when they open, in the order their
// requests were queued. Here `a` is entered first, but its request is
// queued behind request `c`, whose `start` emits; the actor then enters `b`
// (also a request mode), queued behind `a`. `a` opens into an empty slot
// and becomes the mode; `b`, entered last, opens next to `a` and is orphaned.
const log1: Array<string> = []
const Hang1 = Fn.define("hang51", { argument: { tag: Schema.String } })
const hang1 = Fn.implement(Hang1)(({ tag }) => Effect.andThen(Effect.sync(() => { log1.push(`started ${tag}`) }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log1.push(`interrupted ${tag}`) }))))
const Machine1 = Actor.define("machine51", { methods: { go: {}, which: { result: Schema.String } } })
const machine1 = Actor.implement(Machine1)({
  calls: { c: Call.one(Call.handled(Hang1, { emit: Schema.String, on: { start: ({ emit }) => [emit("ready")] } })) },
  modes: { a: Hang1, b: Hang1 },
  on: { emitted: { c: ({ enter }) => [enter("b", { tag: "b" })] } },
  methods: {
    // c is opened first; its start emits, and the actor enters b (after a)
    go: ({ request, enter }) => [request.c({ tag: "c" }), enter("a", { tag: "a" })],
    which: ({ calls, mode, succeed }) => [succeed(mode?.mode ?? "none")]
  }
})
const adv51 = check("ADV5-1 of two request modes, the one entered last is the mode", Effect.gen(function* () {
  const c = Actor.client(Machine1)()
  yield* c.go()
  yield* Effect.sleep("30 millis")
  const mode = yield* c.which()
  const running = log1.filter((l) => l.startsWith("started ")).map((l) => l.slice(8)).filter((t) => !log1.includes(`interrupted ${t}`))
  assert.equal(mode, "b", `the active mode is ${mode}; requests running: ${JSON.stringify(running)}`)
  assert.deepEqual(running.sort(), ["b", "c"], `requests running: ${JSON.stringify(running)}`)
}).pipe(Effect.provide(ShemProvider.host(machine1).pipe(Layer.provideMerge(hang1), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV5-2
// A turn whose new state does not encode is a crash (decision 186); a crashed
// start lets the actor begin without it, its invocations still reaching it
// (host.ts `crashed`, `Began`). An actor with a linked child starts in the
// child's `Opened` turn instead, and a crash there is handled as an orphaned
// opening: the root never starts. Its one-turn methods then run no handler:
// `get` ends interrupted ("did not end its invocation") and `bump` (no
// result) answers success without changing anything.
// Since decision 373 an actor's first state is worked out from its `on.start` when it is created, so a first state
// that does not encode refuses the creation (decision 212); the check is that a linked child changes nothing: refused
// alike, with it or without it.
const Hang2 = Fn.define("hang52", {})
const hang2 = Fn.implement(Hang2)(() => Effect.never)
const methods2 = {
  get: ({ state, succeed }: { state: number; succeed: (n: number) => unknown }) => [succeed(state)],
  bump: ({ state }: { state: number }) => ({ state: state + 10 })
}
const Plain2 = Actor.define("plain52", { methods: { get: { result: Schema.Number }, bump: {} } })
const plain2 = Actor.implement(Plain2)({
  state: Schema.Int, on: { start: () => ({ state: 1.5 }) },      // 1.5 is not an Int: the start crashes
  methods: methods2 as never
})
const Linked2 = Actor.define("linked52", { methods: { get: { result: Schema.Number }, bump: {} } })
const linked2 = Actor.implement(Linked2)({
  state: Schema.Int, calls: { h: Call.linked(Hang2) },
  startWith: { h: () => undefined },
  on: { start: () => ({ state: 1.5 }) },      // the same crash, with a linked child
  methods: methods2 as never
})
const adv52 = check("ADV5-2 an actor whose first state does not encode is refused alike with a linked child and without one", Effect.gen(function* () {
  const p = Actor.client(Plain2)()
  const pBumped = yield* Effect.exit(p.bump())
  const pGot = yield* Effect.exit(p.get())
  assert.ok(Exit.isFailure(pBumped) && Exit.isFailure(pGot), `without a linked child: bump answered ${String(pBumped)}, then get answered ${String(pGot)}`)
  const l = Actor.client(Linked2)()
  const bumped = yield* Effect.exit(l.bump())
  const got = yield* Effect.exit(l.get())
  assert.ok(Exit.isFailure(bumped) && Exit.isFailure(got), `with a linked child: bump answered ${String(bumped)}, then get answered ${String(got)}`)
}).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(plain2), ShemProvider.host(linked2)).pipe(Layer.provideMerge(hang2), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV5-3
// `Budget.memory` fails open: `spend` refuses only `amount > left`, which is
// false for NaN, so spending NaN (a token count read from a usage report
// that lacks it) succeeds and sets what is left to NaN, after which every
// spend succeeds: the budget is gone. A negative amount likewise raises
// what is left. (Golem's budget turns both into a defect: BigInt(NaN)
// throws, and a negative quota token is refused.)
const adv53 = check("ADV5-3 a memory budget stays a limit after a spend of NaN or a negative amount", Effect.gen(function* () {
  const budget = yield* Budget.Budget
  const nan = yield* Effect.exit(budget.spend("calls", Number.NaN))
  const after = yield* Effect.exit(budget.spend("calls", 1_000_000))
  assert.ok(Exit.isFailure(after), `after spending NaN (${String(nan)}), a spend of 1000000 of a limit of 10 answered ${String(after)}; left: ${String(yield* budget.remaining("calls"))}`)
  const neg = yield* Effect.exit(budget.spend("tokens", -100))
  const left = yield* budget.remaining("tokens")
  assert.ok(Option.getOrElse(left, () => 0) <= 10, `after spending -100 (${String(neg)}) of a limit of 10, ${String(left)} is left`)
}).pipe(Effect.provide(Budget.memory({ calls: 10, tokens: 10 }))))

// ---------------------------------------------------------------- ADV5-4
// (From the type pass.) A state whose values include undefined, started by an
// init returning undefined, was stored as null (`init?.(x) ?? null`), which
// the state Schema does not admit: the first turn crashed.
const Maybe = Actor.define("maybe5", { methods: { get: { result: Schema.String } } })
const maybe = Actor.implement(Maybe)({
  state: Schema.UndefinedOr(Schema.Number), methods: { get: ({ state, succeed }) => [succeed(state === undefined ? "undefined" : String(state))] },
  on: { start: () => ({ state: undefined }) }
})
const adv54 = check("ADV5-4 a start's undefined is the state, not null", Effect.gen(function* () {
  const exit = yield* Effect.exit(Actor.client(Maybe)().get())
  assert.ok(Exit.isSuccess(exit) && exit.value === "undefined", `get: ${String(exit)}`)
}).pipe(Effect.provide(ShemProvider.host(maybe).pipe(Layer.provideMerge(ShemProvider.memory)))))

Effect.runPromise(Effect.gen(function* () {
  yield* adv51
  yield* adv52
  yield* adv53
  yield* adv54
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

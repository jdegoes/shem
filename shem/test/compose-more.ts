// Composition operators (decisions 331 and 340): Fn.race, Fn.zip, Fn.map,
// Fn.mapInput, Fn.taggedUnion, Fn.cases and Fn.provide, over clients. As in
// compose.ts, laws are
// checked by comparing outcomes and which parts ran, over inputs that cover
// each part's success, error and interruption. Which part of a race or a zip
// ends first is set by latches (ticket 299): each held part, once started,
// waits for the test to let it end, and the test lets the next go only once
// the one before has ended. No clock decides an order.
import assert from "node:assert/strict"
import { Cause, Context, Deferred, Effect, Fiber, Layer, Schema } from "effect"
import { pipe } from "effect/Function"
import { Fn, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const log: Array<string> = []
const reset = () => { log.length = 0 }
/** A held part's latches: its implementation has started; the test lets it end; its implementation has ended
 *  (interrupted included); the fiber its call runs in, in the composite (`seen`). */
type Held = {
  readonly started: Deferred.Deferred<void>; readonly go: Deferred.Deferred<void>
  readonly ended: Deferred.Deferred<void>; readonly in: Deferred.Deferred<Fiber.Fiber<unknown, unknown>>
}
/** The parts of the call being driven (`drive`); a part not held ends at once. */
let held: Record<string, Held> = {}
/** A part's run: once let go (at once when not held), succeed or fail; records how it ended, interrupted included. */
const after = <A, E>(name: string, end: Effect.Effect<A, E>) => Effect.suspend(() => {
  const h = held[name]
  const ended = (how: string) => Effect.sync(() => { log.push(`${name} ${how}`) }).pipe(
    Effect.andThen(h === undefined ? Effect.void : Deferred.succeed(h.ended, undefined)))
  const run = h === undefined ? end
    : Deferred.succeed(h.started, undefined).pipe(Effect.andThen(Deferred.await(h.go)), Effect.andThen(end))
  return run.pipe(Effect.tap(() => ended("ok")), Effect.tapError(() => ended("failed")),
    Effect.onInterrupt(() => ended("interrupted")))
})

const Item = { item: Schema.String }
// Two suppliers' prices; which answers first, the test decides (`drive`).
const Near = Fn.define("near", { argument: Item, result: Schema.Number, error: Schema.Literal("near: none") })
const near = Fn.implement(Near)(({ item }) =>
  item === "tea" ? after("near", Effect.succeed(3))
  : item === "milk" ? after("near", Effect.succeed(2))
  : item === "bread" ? after("near", Effect.fail("near: none" as const))
  : after("near", Effect.fail("near: none" as const)))
const Far = Fn.define("far", { argument: Item, result: Schema.Number, error: Schema.Literal("far: none") })
const far = Fn.implement(Far)(({ item }) =>
  item === "tea" ? after("far", Effect.succeed(4))
  : item === "milk" ? after("far", Effect.succeed(5))
  : item === "bread" ? after("far", Effect.succeed(6))
  : after("far", Effect.fail("far: none" as const)))
// A stock count, for zip, and a third part for associativity.
const Stock = Fn.define("stock", { argument: Item, result: Schema.Number, error: Schema.Literal("stock: unknown") })
const stock = Fn.implement(Stock)(({ item }) =>
  item === "caviar" ? after("stock", Effect.fail("stock: unknown" as const)) : after("stock", Effect.succeed(item.length)))
const Label = Fn.define("label", { argument: Item, result: Schema.String })
const label = Fn.implement(Label)(({ item }) => after("label", Effect.succeed(item.toUpperCase())))
const Parse = Fn.define("parse", { argument: { text: Schema.String }, result: Schema.Struct(Item), error: Schema.Literal("unparseable") })
const parse = Fn.implement(Parse)(({ text }) => text === "" ? Effect.fail("unparseable" as const) : Effect.succeed({ item: text }))

// Clients.
const n = Fn.client(Near), f = Fn.client(Far), st = Fn.client(Stock), lb = Fn.client(Label), p = Fn.client(Parse)

/**
 * A part as a composite sees it: the client, the fiber its call runs in kept (`in`). An implementation's end reaches
 * its caller through the provider, and the composite's own step on it (race noting a failure) may run later still:
 * the end of an implementation, or of the client's call, is not yet the end of that step, and a part let go then can
 * overtake it (ticket 299). The fiber ends only once the composite's step on the part has run: the test lets the next
 * part go only then.
 */
const seen = <C extends typeof n | typeof f | typeof st>(name: string, c: C): C => {
  const call = c as unknown as (a: { readonly item: string }) => Effect.Effect<unknown, unknown, never>
  return Object.assign((a: { readonly item: string }) => Effect.suspend(() => {
    const h = held[name]
    return h === undefined ? call(a) : Effect.withFiber((fiber) => Deferred.succeed(h.in, fiber).pipe(Effect.andThen(call(a))))
  }), { schemas: c.schemas }) as unknown as C
}
const nh = seen("near", n), fh = seen("far", f), sth = seen("stock", st)

// Composites: clients too, anonymous; their held parts as they see them.
const fastest = Fn.race(nh, fh)
const rev = Fn.race(fh, nh)
const both = Fn.zip(nh, sth)
const zl = Fn.zip(Fn.zip(nh, sth), lb)
const zr = Fn.zip(nh, Fn.zip(sth, lb))
const shown = Fn.map(n, Schema.String, (x) => `$${x}`)
const same = Fn.map(n, Schema.Number, (x) => x)
const twice = pipe(n, Fn.map(Schema.Number, (x: number) => x * 2))
const ts = Fn.map(twice, Schema.String, (x) => `$${x}`)
const tso = Fn.map(n, Schema.String, (x) => `$${x * 2}`)
const byName = Fn.mapInput(n, Schema.String, (item) => ({ item }))
const tr = Fn.mapInput(byName, Schema.String, (s) => s.trim())
const tro = Fn.mapInput(n, Schema.String, (s) => ({ item: s.trim() }))
const tools = Fn.taggedUnion({ near: n, label: lb, parse: p })

/** A call's outcome, comparable: its result, its error, or "interrupted". */
const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.matchCause(call, {
  onSuccess: (result) => ({ result }) as const,
  onFailure: (cause) => Cause.hasInterrupts(cause) && !Cause.hasFails(cause) ? "interrupted" as const : ({ error: Cause.squash(cause) }) as const
})
const flat = (o: unknown): unknown => typeof o === "object" && o !== null && "result" in o ? { result: (o as { result: unknown[] }).result.flat() } : o

/**
 * A call's outcome, its parts `names` held: once all have started, each of `order` is let end in turn, the next only
 * once the one before has ended in its implementation and in the composite (the fiber its call ran in there has
 * ended, `seen`); then the call's outcome, and every part's end at both sides, are awaited. A part not in `order` is
 * never let go: it ends only when the operator interrupts it.
 */
const drive = <A, E, R>(call: Effect.Effect<A, E, R>, names: ReadonlyArray<string>, order: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const hs: Record<string, Held> = Object.fromEntries(names.map((name) => [name, {
      started: Deferred.makeUnsafe<void>(), go: Deferred.makeUnsafe<void>(),
      ended: Deferred.makeUnsafe<void>(), in: Deferred.makeUnsafe<Fiber.Fiber<unknown, unknown>>()
    }]))
    held = hs
    const ends = (h: Held) => Deferred.await(h.ended).pipe(Effect.andThen(Deferred.await(h.in)), Effect.flatMap(Fiber.await))
    const fiber = yield* Effect.forkChild(outcome(call))
    for (const name of names) yield* Deferred.await(hs[name].started)
    for (const name of order) { yield* Deferred.succeed(hs[name].go, undefined); yield* ends(hs[name]) }
    const o = yield* Fiber.join(fiber)
    for (const name of names) yield* ends(hs[name])
    held = {}
    return o
  })
// Which of near and far ends first in a race, and whether the other is let end at all, by item.
const raceOrder: Record<string, ReadonlyArray<string>> = {
  tea: ["near"], // near succeeds; far is never let go
  milk: ["far"], // far succeeds; near is never let go
  bread: ["near", "far"], // near fails, then far succeeds
  caviar: ["far", "near"] // far fails, then near fails
}
const raced = (call: typeof fastest, item: string, order = raceOrder[item]) => drive(call({ item }), ["near", "far"], order)
// The same in a zip of near and stock: on caviar stock fails first and near is never let go.
const zipOrder = (item: string) => item === "caviar" ? ["stock"] : ["near", "stock"]

const program = Effect.gen(function* () {
  // C1. race: the first success answers and the other is interrupted.
  reset()
  assert.deepEqual(yield* raced(fastest, "tea"), { result: 3 }, "C1 tea: near ends first and answers")
  assert.deepEqual(log, ["near ok", "far interrupted"])
  reset()
  assert.deepEqual(yield* raced(fastest, "milk"), { result: 5 }, "C1 milk: far ends first and answers")
  assert.deepEqual(log, ["far ok", "near interrupted"])
  ok("C1 race: the first success answers; the other is interrupted")

  // C2. race: a failure does not end it while the other may succeed; both failing gives the last failure.
  reset()
  assert.deepEqual(yield* raced(fastest, "bread"), { result: 6 }, "C2 bread: near fails first, far answers")
  assert.deepEqual(log, ["near failed", "far ok"])
  assert.deepEqual(yield* raced(fastest, "caviar"), { error: "near: none" }, "C2 caviar: near fails last, its error")
  ok("C2 race: an early failure waits for the other; both failing, the last failure is the error")

  // C3. race's outcome does not depend on the order of its parts: the same order of ending, either way round.
  for (const item of ["tea", "milk", "bread", "caviar"]) {
    const revOrder = raceOrder[item]
    assert.deepEqual(yield* raced(fastest, item), yield* raced(rev, item, revOrder), `C3 ${item}: race(near, far) is race(far, near)`)
  }
  ok("C3 race: the same outcome whichever part comes first")

  // C4. zip: both results; the first failure ends it and interrupts the other.
  reset()
  assert.deepEqual(yield* drive(both({ item: "tea" }), ["near", "stock"], zipOrder("tea")), { result: [3, 3] }, "C4 tea: both results")
  assert.deepEqual([...log].sort(), ["near ok", "stock ok"])
  reset()
  assert.deepEqual(yield* drive(both({ item: "caviar" }), ["near", "stock"], zipOrder("caviar")), { error: "stock: unknown" }, "C4 caviar: stock fails first, its error")
  assert.deepEqual(log, ["stock failed", "near interrupted"])
  ok("C4 zip: both results, in parallel; the first failure is the error")

  // C5. zip is associative up to the tuple's shape (label, not held, ends at once: it decides no outcome).
  for (const item of ["tea", "milk", "caviar"]) {
    const zrOrder = zipOrder(item)
    const l = flat(yield* drive(zl({ item }), ["near", "stock"], zipOrder(item))), r = yield* drive(zr({ item }), ["near", "stock"], zrOrder)
    const rf = typeof r === "object" && "result" in r ? { result: [r.result[0], ...r.result[1]] } : r
    assert.deepEqual(l, rf, `C5 ${item}: zip(zip(near, stock), label) is zip(near, zip(stock, label))`)
  }
  ok("C5 zip is associative up to the tuple's shape")

  // C6. map: a pure function on the result; errors pass; identity and composition laws.
  assert.equal(yield* shown({ item: "tea" }), "$3")
  assert.deepEqual(yield* outcome(shown({ item: "caviar" })), { error: "near: none" })
  for (const item of ["tea", "caviar"]) assert.deepEqual(yield* outcome(same({ item })), yield* outcome(n({ item })))
  for (const item of ["tea", "caviar"]) assert.deepEqual(yield* outcome(ts({ item })), yield* outcome(tso({ item })))
  ok("C6 map: maps the result; the identity changes nothing; two maps are one")

  // C7. mapInput: a pure function on the argument; the same laws, in reverse order.
  assert.equal(yield* byName("tea"), 3)
  for (const s of [" tea ", "caviar"]) assert.deepEqual(yield* outcome(tr(s)), yield* outcome(tro(s)))
  ok("C7 mapInput: maps the argument; two mapInputs are one")

  // C8. taggedUnion routes by tag, as calling the case; cases gives the parts back.
  assert.deepEqual(yield* outcome(tools({ _tag: "near", argument: { item: "tea" } })), yield* outcome(n({ item: "tea" })))
  assert.deepEqual(yield* outcome(tools({ _tag: "label", argument: { item: "tea" } })), yield* outcome(lb({ item: "tea" })))
  assert.deepEqual(yield* outcome(tools({ _tag: "parse", argument: { text: "" } })), yield* outcome(p({ text: "" })))
  const cs = Fn.cases(tools)
  assert.equal(cs.near, n); assert.equal(cs.label, lb); assert.equal(cs.parse, p)
  assert.equal(tools.schemas.argument.ast._tag, "Union")
  ok("C8 taggedUnion: a tag routes to its case; cases gives the parts back")

  // C9. Operators refuse at run time what types cannot see.
  assert.throws(() => (Fn.map as any)(Near, Schema.String, String), /a definition is not a client/)
  const Upto = Fn.define("upto", { argument: { to: Schema.Number }, emits: Schema.Number })
  assert.throws(() => (Fn.race as any)(Fn.client(Upto), Fn.client(Upto)), /streams/)
  assert.throws(() => (Fn.cases as any)(fastest), /not a tagged union/)
  ok("C9 a definition, a streaming part, and cases of another composite are refused")

  // C10. provide: the calls run in the context given, wherever they are made.
  const ctx = yield* Effect.context<Fn.AvailableOf<Fn.SignatureOf<typeof Near>>>()
  const bound = Fn.provide(n, ctx)
  assert.deepEqual(yield* Effect.provide(outcome(bound({ item: "tea" })), ShemProvider.memory), { result: 3 })
  ok("C10 provide: a client's calls run in the context given")
})

const env = Layer.mergeAll(near, far, stock, label, parse).pipe(Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// C11 (type-only): parts that do not fit are compile errors, and composites are typed from their parts.
type Requirement<D> = Fn.AvailableOf<Fn.SignatureOf<D>>
export const typeOnly = () => {
  // @ts-expect-error race needs the same result: near gives a number, label a string
  Fn.race(n, lb)
  // @ts-expect-error zip needs the same argument
  Fn.zip(n, p)
  // @ts-expect-error map's function takes the part's result (a number)
  Fn.map(n, Schema.String, (s: string) => s)
  // @ts-expect-error mapInput's function must give the part's argument
  Fn.mapInput(n, Schema.String, (s) => s)
  const call = tools({ _tag: "label", argument: { item: "x" } })
  const typed: Effect.Effect<number | string | { readonly item: string }, "near: none" | "unparseable", Requirement<typeof Near> | Requirement<typeof Label> | Requirement<typeof Parse>> = call
  // @ts-expect-error a tag that is no case
  tools({ _tag: "nope", argument: { item: "x" } })
  const pair: Effect.Effect<readonly [number, number], "near: none" | "stock: unknown", Requirement<typeof Near> | Requirement<typeof Stock>> = both({ item: "tea" })
  // composites nest inline and through pipe
  const nested: Effect.Effect<readonly [readonly [number, number], string], "near: none" | "stock: unknown", unknown> = Fn.zip(Fn.zip(n, st), lb)({ item: "tea" })
  const piped: Effect.Effect<number, "near: none" | "far: none", unknown> = pipe(n, Fn.race(f))({ item: "tea" })
  // @ts-expect-error inline parts are checked too: zip's result (a pair) is no item for label
  Fn.andThen(Fn.zip(n, st), lb)
  // provide removes what the context holds from the calls' requirements
  const provided: Effect.Effect<number, "near: none", never> = Fn.provide(n, Context.empty() as Context.Context<Requirement<typeof Near>>)({ item: "tea" })
  return [typed, pair, nested, piped, provided]
}
export { fastest, both, shown, byName, tools }

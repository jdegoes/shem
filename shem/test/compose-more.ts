// Composition operators (decisions 331 and 340): Fn.race, Fn.zip, Fn.map,
// Fn.mapInput, Fn.taggedUnion, Fn.cases and Fn.provide, over clients. As in
// compose.ts, laws are
// checked by comparing outcomes and which parts ran, over inputs that cover
// each part's success, error and interruption. Timings are spaced widely
// (tens of milliseconds) so which part finishes first is not in doubt.
import assert from "node:assert/strict"
import { Cause, Context, Effect, Layer, Schema } from "effect"
import { pipe } from "effect/Function"
import { Fn, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const log: Array<string> = []
const reset = () => { log.length = 0 }
/** A part's run: after `ms`, succeed or fail; records how it ended, interrupted included. */
const after = <A, E>(name: string, ms: number, end: Effect.Effect<A, E>) =>
  Effect.sleep(ms).pipe(Effect.andThen(end),
    Effect.tap(() => Effect.sync(() => log.push(`${name} ok`))),
    Effect.tapError(() => Effect.sync(() => log.push(`${name} failed`))),
    Effect.onInterrupt(() => Effect.sync(() => log.push(`${name} interrupted`))))

const Item = { item: Schema.String }
// Two suppliers' prices, at different speeds.
const Near = Fn.define("near", { argument: Item, result: Schema.Number, error: Schema.Literal("near: none") })
const near = Fn.implement(Near)(({ item }) =>
  item === "tea" ? after("near", 10, Effect.succeed(3))
  : item === "milk" ? after("near", 60, Effect.succeed(2))
  : item === "bread" ? after("near", 5, Effect.fail("near: none" as const))
  : after("near", 40, Effect.fail("near: none" as const)))
const Far = Fn.define("far", { argument: Item, result: Schema.Number, error: Schema.Literal("far: none") })
const far = Fn.implement(Far)(({ item }) =>
  item === "tea" ? after("far", 60, Effect.succeed(4))
  : item === "milk" ? after("far", 10, Effect.succeed(5))
  : item === "bread" ? after("far", 30, Effect.succeed(6))
  : after("far", 30, Effect.fail("far: none" as const)))
// A stock count, for zip, and a third part for associativity.
const Stock = Fn.define("stock", { argument: Item, result: Schema.Number, error: Schema.Literal("stock: unknown") })
const stock = Fn.implement(Stock)(({ item }) =>
  item === "caviar" ? after("stock", 5, Effect.fail("stock: unknown" as const)) : after("stock", 20, Effect.succeed(item.length)))
const Label = Fn.define("label", { argument: Item, result: Schema.String })
const label = Fn.implement(Label)(({ item }) => after("label", 1, Effect.succeed(item.toUpperCase())))
const Parse = Fn.define("parse", { argument: { text: Schema.String }, result: Schema.Struct(Item), error: Schema.Literal("unparseable") })
const parse = Fn.implement(Parse)(({ text }) => text === "" ? Effect.fail("unparseable" as const) : Effect.succeed({ item: text }))

// Clients.
const n = Fn.client(Near), f = Fn.client(Far), st = Fn.client(Stock), lb = Fn.client(Label), p = Fn.client(Parse)

// Composites: clients too, anonymous.
const fastest = Fn.race(n, f)
const rev = Fn.race(f, n)
const both = Fn.zip(n, st)
const zl = Fn.zip(Fn.zip(n, st), lb)
const zr = Fn.zip(n, Fn.zip(st, lb))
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

const program = Effect.gen(function* () {
  // C1. race: the first success answers and the other is interrupted.
  reset()
  assert.equal(yield* fastest({ item: "tea" }), 3)
  yield* Effect.sleep(5)
  assert.deepEqual(log, ["near ok", "far interrupted"])
  reset()
  assert.equal(yield* fastest({ item: "milk" }), 5)
  ok("C1 race: the first success answers; the other is interrupted")

  // C2. race: a failure does not end it while the other may succeed; both failing gives the last failure.
  reset()
  assert.equal(yield* fastest({ item: "bread" }), 6)
  assert.deepEqual(log, ["near failed", "far ok"])
  assert.deepEqual(yield* outcome(fastest({ item: "caviar" })), { error: "near: none" }) // far fails at 30, near at 40
  ok("C2 race: an early failure waits for the other; both failing, the last failure is the error")

  // C3. race's outcome does not depend on the order of its parts.
  for (const item of ["tea", "milk", "bread", "caviar"])
    assert.deepEqual(yield* outcome(fastest({ item })), yield* outcome(rev({ item })), item)
  ok("C3 race: the same outcome whichever part comes first")

  // C4. zip: both results; the first failure ends it and interrupts the other.
  reset()
  assert.deepEqual(yield* both({ item: "tea" }), [3, 3])
  assert.deepEqual([...log].sort(), ["near ok", "stock ok"])
  reset()
  assert.deepEqual(yield* outcome(both({ item: "caviar" })), { error: "stock: unknown" }) // stock fails at 5, near at 40
  yield* Effect.sleep(5)
  assert.deepEqual(log, ["stock failed", "near interrupted"])
  ok("C4 zip: both results, in parallel; the first failure is the error")

  // C5. zip is associative up to the tuple's shape.
  for (const item of ["tea", "milk", "caviar"]) {
    const l = flat(yield* outcome(zl({ item }))), r = yield* outcome(zr({ item }))
    const rf = typeof r === "object" && "result" in r ? { result: [r.result[0], ...r.result[1]] } : r
    assert.deepEqual(l, rf, item)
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
  const Upto = Fn.define("upto", { argument: { to: Schema.Number }, yields: Schema.Number })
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

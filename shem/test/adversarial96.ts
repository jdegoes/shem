/**
 * Adversarial regressions, pass 96: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider } from "../src/shem/index.js"
import { fromJson, toJson } from "../src/shem/internal/json.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const A = Schema.Struct({ a: Schema.optional(Schema.String) })
const B = Schema.Struct({ b: Schema.String })
/** A value through JSON and back, as the wire, the store and HTTP carry it. */
const trip = (s: Schema.Top, v: unknown): unknown => fromJson(s, JSON.parse(JSON.stringify(toJson(s, v))))

// ---------------------------------------------------------------- ADV96-1
// Decision 278 tries a union's struct members first exactly (`exactFirst`, internal/json.ts:232), but only the
// struct members `structsOf` (json.ts:207) finds: those at the union's own top, plain `Objects`. A struct member one
// level down is missed, and the union is carried as Effect's default carries it (the first member that fits, its
// unknown keys dropped): here `{ b: "x" }` is written as `{}` and read back as `{}`, while memory's direct call
// receives `{ b: "x" }`. The level may be a nested union (`Union([Union([A, C]), B])`), a suspended member
// (`Union([A, suspend(() => B)])`) or a struct with a rest (`StructWithRest(B, [Record])`, which has an index
// signature, so `structsOf` skips it).
const nested = Schema.Union([Schema.Union([A, Schema.Struct({ k: Schema.Literal("z") })]), B])
const suspended = Schema.Union([A, Schema.suspend((): Schema.Codec<{ readonly b: string }> => B)])
const rest = Schema.Union([A, Schema.StructWithRest(B, [Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]))])])
const adv1 = Effect.sync(() => {
  const got = [trip(nested, { b: "x" }), trip(suspended, { b: "x" }), trip(rest, { b: "x", n: 1 })]
  assert.deepEqual(got, [{ b: "x" }, { b: "x" }, { b: "x", n: 1 }], `read back as ${JSON.stringify(got)}`)
})

// ADV96-2: the same over HTTP, end to end: a function whose argument is the nested union receives `{}` through
// Http.provider in front of Http.handler, where memory's direct call receives `{ b: "x" }`.
const F = Fn.define("adv96nested", { argument: nested, result: Schema.String })
const adv2 = Effect.gen(function* () {
  const f = (Fn.implement as any)(F)((v: unknown) => Effect.succeed(JSON.stringify(v)))
  const env = (f as Layer.Layer<any>).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<any>
  const direct = yield* Effect.gen(function* () { return yield* (Fn.client(F as never) as any)({ b: "x" }) as Effect.Effect<string> }).pipe(Effect.provide(env))
  const handle = yield* Effect.provide(Http.handler(F as never) as Effect.Effect<(r: Request) => Promise<Response>>, yield* Layer.build(env))
  const client = ShemProvider.remote({ functions: [F] } as never).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })))
  const viaHttp = yield* Effect.gen(function* () { return yield* (Fn.client(F as never) as any)({ b: "x" }) as Effect.Effect<string> }).pipe(Effect.provide(client as never)) as Effect.Effect<string>
  assert.equal(direct, JSON.stringify({ b: "x" }), "the control: memory's direct call receives the value")
  assert.equal(viaHttp, direct, `over HTTP the function received ${viaHttp}, memory's direct call ${direct}`)
}).pipe(Effect.scoped) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV96-3
// `Schema.Class` members: a class's AST is a Declaration with an encoding (to its fields' struct), so `structsOf`
// (json.ts:207, `encoding === undefined`) never counts it, and `overlapping` is false. Encoding picks CB by
// `instanceof`, writing `{ b: "x" }`; decoding tries CA's encoded struct first, which takes `{ b: "x" }`, dropping
// `b`: a CB instance arrives as an empty CA, the wrong class.
class CA extends Schema.Class<CA>("CA96")({ a: Schema.optional(Schema.String) }) {}
class CB extends Schema.Class<CB>("CB96")({ b: Schema.String }) {}
const adv3 = Effect.sync(() => {
  const back = trip(Schema.Union([CA, CB]), new CB({ b: "x" }))
  assert.ok(back instanceof CB, `a CB instance read back as ${(back as object)?.constructor?.name} ${JSON.stringify(back)}`)
  assert.equal((back as CB).b, "x")
})

// ---------------------------------------------------------------- ADV96-4
// A record member: `structsOf` skips Objects with an index signature ("a record's keys are its own"), so a union of
// one struct and a record is not `overlapping`. Effect's union takes the struct first, which takes any object, its
// keys dropped: `Union([Struct({ a: optional(String) }), Record(String, Number)])` carries `{ n: 1 }` as `{}`.
const adv4 = Effect.sync(() => {
  const U = Schema.Union([A, Schema.Record(Schema.String, Schema.Number)])
  assert.deepEqual(trip(U, { n: 1 }), { n: 1 }, `read back as ${JSON.stringify(trip(U, { n: 1 }))}`)
})

// ---------------------------------------------------------------- ADV96-5
// ADV96-1 names actors too: an argument id is the constructor argument's JSON (`toJson`), so with a nested union as
// `make`, the distinct arguments `{ b: "x" }` and `{}` are one actor (both keys `arg:{}`), and the `{ b: "x" }`
// actor's `on.start` receives `{}`.
const K = Actor.define("adv96key", { make: nested, methods: { who: { result: Schema.String }, bump: { result: Schema.Number } } })
const k = Actor.implement(K)({
  state: Schema.Struct({ who: Schema.String, n: Schema.Number }), methods: {
    who: ({ state, succeed }: any) => [succeed(state.who)],
    bump: ({ state, succeed }: any) => ({ state: { ...state, n: state.n + 1 }, do: [succeed(state.n + 1)] })
  },
  on: { start: ({ argument }: any) => ({ state: { who: JSON.stringify(argument), n: 0 } }) }
} as never)
const adv5 = Effect.gen(function* () {
  const x = (Actor.client(K) as any)({ b: "x" })
  const e = (Actor.client(K) as any)({})
  const who = yield* x.who() as Effect.Effect<string>
  const [nx, ne] = [yield* x.bump() as Effect.Effect<number>, yield* e.bump() as Effect.Effect<number>]
  assert.deepEqual({ who, nx, ne }, { who: JSON.stringify({ b: "x" }), nx: 1, ne: 1 }, `the { b: "x" } actor's init received ${who}, and the two ids share one actor (bumps ${nx}, ${ne})`)
}).pipe(Effect.provide(ShemProvider.host(k as never).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<any>)) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV96-6
// An encoded AST (a class, a struct with renamed keys) was never rewritten (`rewrite` stopped at `encoding !==
// undefined`), so a union of structs in a class's field kept Effect's default, as did `needs` and `checkJson`: the
// field's `{ b: "x" }` arrived as `{}`. And a member whose encoding renames keys was tried with its type side not
// exact: `Union([Struct({ x }).pipe(encodeKeys({ x: "y" })), Struct({ x, z })])` carried `{ x, z }` as `{ x }`.
class Holder extends Schema.Class<Holder>("Holder96")({ u: Schema.Union([A, B]) }) {}
const adv6 = Effect.sync(() => {
  // (from JSON: Effect's own constructor reads the field through the union, as `{}`)
  const back = fromJson(Holder, { u: { b: "x" } }) as Holder
  assert.ok(back instanceof Holder)
  assert.deepEqual(back.u, { b: "x" }, `the class's field read back as ${JSON.stringify(back.u)}`)
  assert.deepEqual(toJson(Holder, back), { u: { b: "x" } })
  const Renamed = Schema.Union([Schema.Struct({ x: Schema.String }).pipe(Schema.encodeKeys({ x: "y" })), Schema.Struct({ x: Schema.String, z: Schema.String })])
  assert.deepEqual(trip(Renamed, { x: "1", z: "2" }), { x: "1", z: "2" })
  assert.deepEqual(trip(Renamed, { x: "1" }), { x: "1" })
})

// ---------------------------------------------------------------- ADV96-7
// What exact-first cannot tell apart is refused when defined: a plain struct and a class of the same fields have the
// same JSON, so a class instance would arrive as a plain object (or the reverse). A literal key separates them.
class Same extends Schema.Class<Same>("Same96")({ b: Schema.String }) {}
const adv7 = Effect.sync(() => {
  assert.throws(() => Fn.define("adv96same", { argument: Schema.Union([B, Same]), result: Schema.String }), /Same96/)
  assert.throws(() => Fn.define("adv96same2", { argument: Schema.Union([Schema.Union([Same, Schema.Number]), B]), result: Schema.String }), /Same96/)
  class TA extends Schema.TaggedClass<TA>()("TA96", { b: Schema.String }) {}
  Fn.define("adv96tagged", { argument: Schema.Union([B, TA]), result: Schema.String })
  const back = trip(Schema.Union([B, TA]), new TA({ b: "x" }))
  assert.ok(back instanceof TA, "a tagged class beside a struct of its fields arrives as itself")
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV96-1 a union's struct member inside a nested union, a suspension, or with a rest is tried exactly ({ b } read back as {})", adv1)
  yield* check("ADV96-2 a function whose argument is a nested union of structs receives its value over HTTP as memory's direct call does", adv2)
  yield* check("ADV96-3 a union of Schema.Class members carries an instance of the later class as itself (it arrived as an empty earlier class)", adv3)
  yield* check("ADV96-4 a union of a struct and a record carries a record value exactly (it arrived as {})", adv4)
  yield* check("ADV96-5 distinct constructor arguments of a nested union of structs name distinct actors (both were arg:{})", adv5)
  yield* check("ADV96-6 a class's field of struct union, and a member whose encoding renames keys, cross JSON exactly", adv6)
  yield* check("ADV96-7 a union of a struct and a class with the same JSON is refused when defined; a tagged class is carried", adv7)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

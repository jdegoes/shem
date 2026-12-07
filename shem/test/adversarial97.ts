/**
 * Adversarial regressions, pass 97: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import { Fn, Http, ShemProvider } from "../src/shem/index.js"
import { fromJson, toJson } from "../src/shem/internal/json.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** A value through JSON and back, as the wire, the store and HTTP carry it. */
const trip = (s: Schema.Top, v: unknown): unknown => fromJson(s, JSON.parse(JSON.stringify(toJson(s, v))))

/** A function's answer for one argument through memory's direct call and through Http.provider in front of Http.handler. */
const directAndHttp = <A>(name: string, argument: Schema.Top, value: A, describe: (v: unknown) => string) => Effect.gen(function* () {
  const F = Fn.define(name, { argument, result: Schema.String } as never)
  const f = (Fn.implement as any)(F)((v: unknown) => Effect.succeed(describe(v)))
  const env = (f as Layer.Layer<any>).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<any>
  const call = (layer: Layer.Layer<any>) => Effect.gen(function* () { return yield* (yield* Fn.client(F as never) as any)(value) as Effect.Effect<string> }).pipe(Effect.provide(layer)) as Effect.Effect<string, unknown>
  const direct = yield* call(env)
  const handle = yield* Effect.provide(Http.handler(F as never) as Effect.Effect<(r: Request) => Promise<Response>>, yield* Layer.build(env))
  const client = ShemProvider.remote({ functions: [F] } as never).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as Layer.Layer<any>
  const viaHttp = yield* call(client)
  return { direct, viaHttp }
}).pipe(Effect.scoped)

// ---------------------------------------------------------------- ADV97-1
// Decision 279's `exactFirst` (internal/json.ts:289) builds each object member's exact form eagerly
// (`exact(o.form())`), and `objectMembers` (json.ts:232) reaches members through suspensions (json.ts:240). In a
// recursive Schema whose union has the recursive class (or struct) behind a suspension, `rewrite` of the class
// (json.ts:337, now descending into encoded ASTs) reaches the union, which forces the suspension and calls
// `rewrite` of the same class again before its memo is set (json.ts:340): unbounded recursion. A class tree that
// crossed JSON before decision 279 now throws "Maximum call stack size exceeded" on every JSON path.
class Leaf extends Schema.Class<Leaf>("Leaf97")({ leaf: Schema.Number }) {}
class Branch extends Schema.Class<Branch>("Branch97")({
  children: Schema.Array(Schema.Union([Leaf, Schema.suspend((): Schema.Codec<Branch, any> => Branch)]))
}) {}
const tree = new Branch({ children: [new Leaf({ leaf: 1 }), new Branch({ children: [] })] })
const adv1 = Effect.sync(() => {
  assert.deepEqual(toJson(Branch, tree), { children: [{ leaf: 1 }, { children: [] }] })
  const back = trip(Branch, tree) as Branch
  assert.ok(back instanceof Branch && back.children[0] instanceof Leaf && back.children[1] instanceof Branch)
})
// ADV97-2: the same with plain structs: a union whose struct member is behind a suspension that refers back to it.
const A = Schema.Struct({ a: Schema.optional(Schema.String) })
interface RS { readonly b: string; readonly r: ReadonlyArray<{ readonly a?: string | undefined } | RS> }
const R: Schema.Codec<{ readonly a?: string | undefined } | RS, any> = Schema.Union([A, Schema.suspend((): Schema.Codec<RS, any> => RSchema)])
const RSchema: Schema.Codec<RS, any> = Schema.Struct({ b: Schema.String, r: Schema.Array(R) })
const adv2 = Effect.sync(() => {
  const v = { b: "x", r: [{ a: "q" }, { b: "y", r: [] }] }
  assert.deepEqual(trip(R, v), v)
})
// ADV97-3: end to end, a function taking the class tree answers over HTTP as memory's direct call does.
const adv3 = Effect.gen(function* () {
  const { direct, viaHttp } = yield* directAndHttp("adv97tree", Branch, tree, (v) => String((v as Branch).children.length))
  assert.equal(direct, "2", "the control: memory's direct call")
  assert.equal(viaHttp, direct)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV97-4
// A struct member whose keys are all optional takes any non-null object when encoding (Effect's union takes the first
// member whose type accepts the value), so a `Date`, `Option`, `ReadonlyMap`, `Duration` (an instance of a
// declaration later in the union) is written as `{}` and read back as a plain empty object. `exactFirst` cannot
// help: it reorders only object members (json.ts:232), and a `Date` or `Map` has no own keys, so even the exact
// struct takes it. Memory's direct call receives the Date; over HTTP (and the store) it arrives as `{}`.
const Named = Schema.Struct({ name: Schema.optional(Schema.String) })
const describe = (v: unknown): string => v instanceof Date ? `Date ${v.toISOString()}` : Option.isOption(v) ? `Option ${JSON.stringify(v)}` : `${(v as object)?.constructor?.name} ${JSON.stringify(v)}`
const adv4 = Effect.sync(() => {
  const date = new Date(5)
  const back = trip(Schema.Union([Named, Schema.Date]), date)
  assert.ok(back instanceof Date, `a Date read back as ${describe(back)}`)
  const opt = trip(Schema.Union([Named, Schema.Option(Schema.Number)]), Option.some(1))
  assert.ok(Option.isOption(opt), `Option.some(1) read back as ${describe(opt)}`)
  const map = trip(Schema.Union([Named, Schema.ReadonlyMap(Schema.String, Schema.Number)]), new Map([["k", 1]]))
  assert.ok(map instanceof Map, `a Map read back as ${describe(map)}`)
})
const adv5 = Effect.gen(function* () {
  const { direct, viaHttp } = yield* directAndHttp("adv97when", Schema.Union([Named, Schema.Date]), new Date(5), describe)
  assert.equal(direct, "Date 1970-01-01T00:00:00.005Z", "the control: memory's direct call receives the Date")
  assert.equal(viaHttp, direct, `over HTTP the function received ${viaHttp}`)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV97-6
// (found by the schemas property, seed p97-beta) An optional key whose type is null or a suspended void
// (`optional(NullOr(suspend(() => Void)))`) is `omits` (json.ts:52: `hasAtLevel` sees the void through the
// suspension), so `omitting` (json.ts:61) reads its type side through `devoidLevel` (json.ts:69), which turns a
// void into undefined only at the union's own level, not through a suspension. The suspended `Schema.Void` takes
// null too, read as undefined, and `Option.filter(v !== undefined)` drops the key: `{ f0: null }` is written as `{}`.
// A plain `optional(NullOr(Void))` carries it.
const adv6 = Effect.sync(() => {
  const S1 = Schema.Struct({ f0: Schema.optional(Schema.NullOr(Schema.suspend(() => Schema.Void))), f1: Schema.Array(Schema.Boolean) })
  assert.deepEqual(trip(Schema.Struct({ f0: Schema.optional(Schema.NullOr(Schema.Void)), f1: Schema.Array(Schema.Boolean) }), { f0: null, f1: [] }), { f0: null, f1: [] }, "the control: a plain void")
  assert.deepEqual(toJson(S1, { f0: null, f1: [] }), { f0: null, f1: [] }, `written as ${JSON.stringify(toJson(S1, { f0: null, f1: [] }))}`)
  assert.deepEqual(trip(S1, { f0: null, f1: [] }), { f0: null, f1: [] })
})

// ---------------------------------------------------------------- ADV97-7
// (found by the schemas property's recursive cases) Exact-first (decisions 278, 279) was exact at a member's top only:
// in `Union([Struct({ x: Struct({ a? }) }), Struct({ x: TaggedClass })])` the first member's exact form takes
// `{ x: <instance> }` (its nested struct takes any object), writing the instance as `{ x: {} }`; and
// `Union([Struct({ x: Struct({ a? }) }), Struct({ x: Struct({ b }) })])` carried `{ x: { b } }` as `{ x: {} }`.
class TA7 extends Schema.TaggedClass<TA7>()("TA97", { k: Schema.optional(Schema.String) }) {}
const adv7 = Effect.sync(() => {
  const inner = Schema.Struct({ a: Schema.optional(Schema.String) })
  const back = trip(Schema.Union([Schema.Struct({ x: inner }), Schema.Struct({ x: TA7 })]), { x: new TA7({}) }) as { x: unknown }
  assert.ok(back.x instanceof TA7, `the nested instance read back as ${describe(back.x)}`)
  assert.deepEqual(trip(Schema.Union([Schema.Struct({ x: inner }), Schema.Struct({ x: Schema.Struct({ b: Schema.String }) })]), { x: { b: "1" } }), { x: { b: "1" } })
})

// ---------------------------------------------------------------- ADV97-8
// A class of optional keys beside a declaration whose JSON is an object: decoding, the class took an `Option`'s
// `{"_tag":"Some","value":0}` (dropping its keys), so `Option.some(0)` arrived as an empty instance; and a
// declaration before every object member keeps its place (a Duration first is read first).
class Opt8 extends Schema.Class<Opt8>("Opt97")({ k: Schema.optional(Schema.Literal("a")) }) {}
const adv8 = Effect.sync(() => {
  const opt = trip(Schema.Union([Schema.Union([Opt8, Schema.Option(Schema.Finite)]), Schema.Number]), Option.some(0))
  assert.ok(Option.isOption(opt), `Option.some(0) read back as ${describe(opt)}`)
  assert.ok(trip(Schema.Union([Opt8, Schema.Option(Schema.Finite)]), new Opt8({ k: "a" })) instanceof Opt8, "a class instance still goes to its class")
  assert.deepEqual(trip(Schema.Union([Named, Schema.Date]), { name: "n" }), { name: "n" }, "a plain object still goes to the struct")
})

// ---------------------------------------------------------------- ADV97-9
// What no order can tell apart is refused when defined, as decision 279 refuses two object members of one JSON
// object: a record of strings and numbers takes a Duration's `{"_tag":"Infinity"}` whole (it arrived as a record).
const adv9 = Effect.sync(() => {
  const rec = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]))
  assert.throws(() => Fn.define("adv97durrec", { argument: Schema.Union([rec, Schema.Duration]), result: Schema.String }), /Duration|same JSON object/)
  Fn.define("adv97durnum", { argument: Schema.Union([Schema.Record(Schema.String, Schema.Boolean), Schema.Duration]), result: Schema.String })
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV97-1 a recursive Schema.Class tree (a union of Leaf and a suspended Branch) crosses JSON (it overflowed the stack)", adv1)
  yield* check("ADV97-2 a union whose struct member is a suspension referring back to the union crosses JSON (it overflowed the stack)", adv2)
  yield* check("ADV97-3 a function taking a recursive class tree answers over HTTP as memory's direct call does", adv3)
  yield* check("ADV97-4 a Date, Option or Map beside a struct of optional keys crosses JSON as itself (it arrived as {})", adv4)
  yield* check("ADV97-5 a function taking Union([struct of optional keys, Date]) receives a Date over HTTP as memory's direct call does", adv5)
  yield* check("ADV97-6 an optional key of null or a suspended void carries null (it was written as the key left out)", adv6)
  yield* check("ADV97-7 a union whose members differ one level down carries a nested instance and nested keys exactly (they arrived as {})", adv7)
  yield* check("ADV97-8 a class of optional keys beside an Option leaves the Option's JSON to the Option; instances and plain objects keep their members", adv8)
  yield* check("ADV97-9 a record that takes a Duration's JSON beside a Duration is refused when defined", adv9)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

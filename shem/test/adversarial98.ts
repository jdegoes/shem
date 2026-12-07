/**
 * Adversarial regressions, pass 98: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import vm from "node:vm"
import { Data, Duration, Effect, Exit, Layer, Option, Schema } from "effect"
import { Fn, Http, ShemProvider } from "../src/shem/index.js"
import { fromJson, jsonCodec as jsonCodecOf, JsonRoundTripError, toJson } from "../src/shem/internal/json.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** A value through JSON and back, as the wire, the store and HTTP carry it. */
const trip = (s: Schema.Top, v: unknown): unknown => fromJson(s, JSON.parse(JSON.stringify(toJson(s, v))))
const describe = (v: unknown): string => v instanceof Date ? `Date ${v.toISOString()}` : Option.isOption(v) ? `Option ${JSON.stringify(v)}`
  : Duration.isDuration(v) ? `Duration ${Duration.format(v)}` : `${(v as object)?.constructor?.name} ${JSON.stringify(v)}`

/** A function's answer for one argument through memory's direct call and through Http.provider in front of Http.handler. */
const directAndHttp = <A>(name: string, argument: Schema.Top, value: A, describeArg: (v: unknown) => string) => Effect.gen(function* () {
  const F = Fn.define(name, { argument, result: Schema.String } as never)
  const f = (Fn.implement as any)(F)((v: unknown) => Effect.succeed(describeArg(v)))
  const env = (f as Layer.Layer<any>).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<any>
  const call = (layer: Layer.Layer<any>) => Effect.gen(function* () { return yield* (yield* Fn.client(F as never) as any)(value) as Effect.Effect<string> }).pipe(Effect.provide(layer)) as Effect.Effect<string, unknown>
  const direct = yield* call(env)
  const handle = yield* Effect.provide(Http.handler(F as never) as Effect.Effect<(r: Request) => Promise<Response>>, yield* Layer.build(env))
  const client = ShemProvider.remote({ functions: [F] } as never).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as Layer.Layer<any>
  const viaHttp = yield* call(client)
  return { direct, viaHttp }
}).pipe(Effect.scoped)

// ---------------------------------------------------------------- ADV98-1
// Decision 280's `plainFirst` (internal/json.ts:441) makes a union's struct and record members take plain objects
// only where a declaration (`Date`, `ReadonlyMap`) stands beside them, through `plainOnly` (json.ts:355). But
// `plainOnly` returns an encoded AST unchanged (json.ts:356: `if (a.encoding !== undefined) return a`), and a struct
// with renamed keys (`Schema.encodeKeys`) is an `Objects` AST with an encoding. Its exact form refuses the Date (it
// is plain-checked, json.ts:303), but the member itself, after the exact forms, still takes any object, so a `Date`
// or a `Map` is written as `{}` and arrives as an empty plain object (memory's direct call receives the Date).
const Renamed = Schema.Struct({ name: Schema.optional(Schema.String) }).pipe(Schema.encodeKeys({ name: "n" }))
const adv1 = Effect.sync(() => {
  const date = trip(Schema.Union([Renamed, Schema.Date]), new Date(5))
  assert.ok(date instanceof Date, `a Date read back as ${describe(date)}`)
  const map = trip(Schema.Union([Renamed, Schema.ReadonlyMap(Schema.String, Schema.Number)]), new Map([["x", 1]]))
  assert.ok(map instanceof Map, `a Map read back as ${describe(map)}`)
  assert.deepEqual(trip(Schema.Union([Renamed, Schema.Date]), { name: "q" }), { name: "q" }, "a plain object still goes to the struct")
  // (a struct carried as a JSON string is not an object member at all, json.ts:351, so the union is not even
  // plain-first; its type still takes any object)
  const inString = trip(Schema.Union([Schema.fromJsonString(Schema.Struct({ name: Schema.optional(Schema.String) })), Schema.Date]), new Date(5))
  assert.ok(inString instanceof Date, `a Date beside a struct in a JSON string read back as ${describe(inString)}`)
})
const adv2 = Effect.gen(function* () {
  const { direct, viaHttp } = yield* directAndHttp("adv98renamed", Schema.Union([Renamed, Schema.Date]), new Date(5), describe)
  assert.equal(direct, "Date 1970-01-01T00:00:00.005Z", "the control: memory's direct call")
  assert.equal(viaHttp, direct)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV98-3
// Decision 280 made a union's exact forms plain-only all the way down (`exactDeep`'s `objects` adds `plainCheck`
// whenever `plain`, json.ts:301), not only where a declaration stands beside a struct. So in a union of overlapping
// structs (no declaration in it), an object that is not a plain object (an Effect `Data.Class` instance, an instance of a
// plain class, an object from another realm) fails every exact form and falls to the members as they were, where
// the first struct of optional keys takes it and drops its keys: `{ b: "x" }` arrives as `{}`. Decisions 278 and
// 279 carried it (the code before decision 280 wrote `{"b":"x"}`), against "every value the code before carried
// encodes as before".
const Opt = Schema.Struct({ a: Schema.optional(Schema.String) })
const B = Schema.Struct({ b: Schema.String })
class Point { readonly b: string; constructor(b: string) { this.b = b } }
class DataB extends Data.Class<{ readonly b: string }> {}
const adv3 = Effect.sync(() => {
  const U = Schema.Union([Opt, B])
  assert.deepEqual(toJson(U, { b: "x" }), { b: "x" }, "the control: a plain object")
  assert.deepEqual(toJson(U, new DataB({ b: "x" })), { b: "x" }, "a Data.Class instance")
  assert.deepEqual(toJson(U, new Point("x")), { b: "x" }, "a class instance")
  assert.deepEqual(toJson(U, vm.runInNewContext(`({ b: "x" })`)), { b: "x" }, "an object from another realm")
})
const adv4 = Effect.gen(function* () {
  const { direct, viaHttp } = yield* directAndHttp("adv98data", Schema.Union([Opt, B]), new DataB({ b: "x" }), (v) => JSON.stringify(v))
  assert.equal(direct, `{"b":"x"}`, "the control: memory's direct call")
  assert.equal(viaHttp, direct)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV98-5
// Decision 280's `checkJson` refuses an object member that takes a declaration's JSON object whole, by testing one
// sample per object form (`jsonSamples`, json.ts:391: each required key its first enum value, or "x", 0, true).
// A member narrowed by a check or a literal that the one sample misses is let through though it takes other JSON
// objects of the declaration whole: then `plainFirst` puts the struct's exact form before the lifted declaration
// (json.ts:446), and `Option.some("hello")` (`{"_tag":"Some","value":"hello"}`) or `Duration.millis(5)`
// (`{"_tag":"Millis","value":5}`) arrives as a plain struct. Either is refused when defined, or each crosses as
// itself.
const refusedOrCarried = (name: string, member: Schema.Top, decl: Schema.Top, value: unknown, isDecl: (v: unknown) => boolean) => {
  const U = Schema.Union([member, decl] as never)
  let refused = false
  try { Fn.define(name, { argument: U, result: Schema.String } as never) } catch { refused = true }
  if (refused) return
  const back = trip(U, value)
  assert.ok(isDecl(back), `${name}: neither refused when defined nor carried (${describe(value)} read back as ${describe(back)})`)
}
const adv5 = Effect.sync(() => {
  refusedOrCarried("adv98some", Schema.Struct({ _tag: Schema.Literal("Some"), value: Schema.String.check(Schema.isMinLength(2)) }),
    Schema.Option(Schema.String), Option.some("hello"), Option.isOption)
  refusedOrCarried("adv98millis", Schema.Struct({ _tag: Schema.Literal("Millis"), value: Schema.Number.check(Schema.isGreaterThan(0)) }),
    Schema.Duration, Duration.millis(5), Duration.isDuration)
})

// ---------------------------------------------------------------- ADV98-6
// Found by the round-trip check below (ADV98-7), in the arrivals property: an optional key whose type is a union of
// null and void (`omits`) is carried by `omitting` (json.ts), whose type side read void as undefined only at the
// union's own level (`devoidLevel`). Below it, a void member (`Array(Union([Void, Number]))`) still took any value on
// the type side and wrote it as undefined: `{ r: [3] }` was written as `{"r":[null]}`, and a node's `Done` message for
// a tool result of `Union([NullOr(Void), Array(suspend(self))])` wrote `[[]]` as `[{"$undefined":true}]` (the
// snapshot restored `[null]`). Every version before carried it so.
const adv6 = Effect.sync(() => {
  const S1 = Schema.Struct({ r: Schema.optionalKey(Schema.Union([Schema.Null, Schema.Void, Schema.Array(Schema.Union([Schema.Void, Schema.Number]))])) })
  assert.deepEqual(trip(S1, { r: [3] }), { r: [3] })
  const xi = Schema.NullOr(Schema.Void)
  const xr: Schema.Top = Schema.Union([xi, Schema.Array(Schema.suspend((): Schema.Codec<unknown> => xr as never))])
  const Done = Schema.Struct({ ok: Schema.Boolean, result: Schema.optionalKey(xr) })
  assert.deepEqual(toJson(Done, { ok: true, result: [[]] }), { ok: true, result: [[]] })
  assert.deepEqual(trip(Done, { ok: true, result: [[[]], null] }), { ok: true, result: [[[]], null] })
})

// ---------------------------------------------------------------- ADV98-7
// The safety net: `toJson` (and the codec the tool and registry paths share, `jsonCodec`) reads the JSON it wrote
// back and compares it with the value, so a value a Schema cannot carry exactly is a defect naming where, never
// garbled. A Date from another realm is not a Date to Effect (`instanceof`), so a struct of optional keys beside
// `Schema.Date` took it as `{}`; now it is refused. A value with keys its Schema declares nowhere still loses them,
// as Effect's structs drop them everywhere; -0 still arrives as 0 (the guide's limits).
const adv7 = Effect.sync(() => {
  const U = Schema.Union([Schema.Struct({ a: Schema.optional(Schema.String) }), Schema.Date])
  const foreign = vm.runInNewContext("new Date(5)")
  assert.throws(() => toJson(U, foreign), (e: unknown) => e instanceof JsonRoundTripError && /cannot cross JSON exactly.*a Date would arrive as a plain object/.test(String(e)))
  assert.throws(() => Schema.encodeSync(jsonCodecOf(U))(foreign), /cannot cross JSON exactly/)
  assert.deepEqual(toJson(Schema.Union([Schema.Struct({ a: Schema.Number }), Schema.Date]), { a: 1, extra: 2 }), { a: 1 }, "an undeclared key is dropped, as Effect drops it")
  assert.equal(Object.is(trip(Schema.Union([Schema.Number, Schema.Date]), -0), 0), true, "-0 arrives as 0")
  assert.ok(trip(U, new Date(5)) instanceof Date, "the control: this realm's Date")
})

// ---------------------------------------------------------------- ADV98-8
// Found by the round-trip check in the schemas property: decision 279's refusal of two object members that may take
// one JSON object, one decoding otherwise (a class), read only the members' tops (json.ts, `checkJson`). Two
// recursive structs `{ rk, kids }`, one whose kids are structs with a rest of optional keys and one whose kids are a
// class, take the same JSON; the first's exact form reads an instance of the second's class back as a plain object.
// Such a union is refused when defined, as a class at the top is.
class Kid98 extends Schema.Class<Kid98>("Kid98")({ k: Schema.optionalKey(Schema.Literal("a")) }) {}
const adv8 = Effect.sync(() => {
  const rest = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite]))
  const Loose: Schema.Top = Schema.Struct({ rk: Schema.Finite, kids: Schema.Array(Schema.Union([Schema.StructWithRest(Schema.Struct({ k1: Schema.optionalKey(Schema.String) }), [rest]), Schema.suspend((): Schema.Codec<unknown> => Loose as never)])) })
  const Classy: Schema.Top = Schema.Struct({ rk: Schema.Finite, kids: Schema.Array(Schema.Union([Kid98, Schema.suspend((): Schema.Codec<unknown> => Classy as never)])) })
  const U = Schema.Union([Loose, Classy] as never)
  let refused = false
  try { Fn.define("adv98kids", { argument: U, result: Schema.String } as never) } catch { refused = true }
  if (refused) return
  let back: unknown
  try { back = trip(U, { rk: 1, kids: [new Kid98({})] }) } catch (e) { assert.fail(`neither refused when defined nor carried: ${String(e)}`) }
  assert.ok((back as { kids: ReadonlyArray<unknown> }).kids[0] instanceof Kid98, `neither refused when defined nor carried: the instance read back as ${describe((back as { kids: ReadonlyArray<unknown> }).kids[0])}`)
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV98-1 a Date or Map beside a struct with renamed keys crosses JSON as itself (it arrived as {})", adv1)
  yield* check("ADV98-2 a function taking Union([struct with renamed keys, Date]) receives a Date over HTTP as memory's direct call does", adv2)
  yield* check("ADV98-3 an object that is not plain (Data.Class, class instance, another realm's) keeps its keys in a union of overlapping structs (it was written as {})", adv3)
  yield* check("ADV98-4 a function taking a union of overlapping structs receives a Data.Class instance's keys over HTTP as memory's direct call does", adv4)
  yield* check("ADV98-5 a struct or record narrowed by a check that takes an Option's or Duration's JSON is refused when defined, or the value crosses as itself", adv5)
  yield* check("ADV98-6 an optional key of a union of null and void carries a void member's other values below it (3 was written as null)", adv6)
  yield* check("ADV98-7 toJson and jsonCodec refuse, as a defect naming where, a value whose JSON would read back as another value", adv7)
  yield* check("ADV98-8 two structs that may take one JSON object, one with a class inside, are refused when defined (an instance read back as a plain object)", adv8)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

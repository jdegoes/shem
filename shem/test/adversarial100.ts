/**
 * Adversarial regressions, pass 100: each check is a bug the structured-result
 * property (test/properties/structured.ts) or the json-grammar property found
 * (each fails before its fix).
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Harness, Model, ShemProvider } from "../src/shem/index.js"
import { toJson } from "../src/shem/internal/json.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** Whether the finish tool the model is given wraps its result as `{ value }` (its parameters an object of `value` only). */
const wrapped = (spec: Model.ToolSpec): boolean => {
  const p = Harness.fromRepresentation(spec.parameters) as Schema.Top
  const ast = p.ast as unknown as { _tag: string; propertySignatures?: ReadonlyArray<{ name: PropertyKey }> }
  return ast._tag === "Objects" && ast.propertySignatures?.length === 1 && ast.propertySignatures[0]!.name === "value"
}
/** `Harness.structured(schema)` over a loop harness whose model calls finish with `results(step)` (as the finish
 *  tool asks: wrapped where it wraps), at most three steps. */
const structuredWith = (schema: Schema.Top, results: (step: number) => unknown) => Effect.gen(function* () {
  let step = 0
  const model = Model.scripted((a) => {
    const spec = a.tools.find((t) => t.name === "finish")!
    const r = results(++step)
    return { text: "done", calls: [{ id: `f${step}`, name: "finish", params: wrapped(spec) ? { value: r } : r }] }
  })
  const env = ShemProvider.host(Harness.loop({ workspaceTools: false, maxSteps: 3 })).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))
  return yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Answer.", workspace: null })
    return yield* Effect.exit(Harness.structured(h, schema as never)("go") as Effect.Effect<{ data: unknown; reply: Harness.Reply }, unknown>)
  }).pipe(Effect.provide(env), Effect.scoped)
})

// ---------------------------------------------------------------- ADV100-1
// A loop harness checks a structured prompt's finish params through the Schema rebuilt from the result's
// representation (Harness.ts `onModel`: `fromRepresentation(s.result)`, then `fromJson`), and ends the prompt only
// when they decode ("when the model calls `finish` with arguments that decode"). A `Schema.fromJsonString(X)` part's
// representation is a String carrying X as its `content` (a JSON Schema `contentSchema`), which `fromRepresentation`
// rebuilds as any string: the harness takes `"not json"` as the result, ends the prompt, and `Harness.structured`
// then fails with a SchemaError ("Expected a valid JSON string"), where the model should have been told its result
// does not match and given another step. Here the model's second step sends a valid result.
const Payload = Schema.Struct({ payload: Schema.fromJsonString(Schema.Struct({ n: Schema.Number })) })
const adv1 = Effect.gen(function* () {
  const exit = yield* structuredWith(Payload, (step) => ({ payload: step === 1 ? "not json" : JSON.stringify({ n: 1 }) }))
  if (Exit.isFailure(exit)) return assert.fail(`structured failed: ${String(exit.cause).split("\n")[0]}`)
  assert.deepEqual(exit.value.data, { payload: { n: 1 } })
  assert.equal(exit.value.reply.steps, 2, "the first, invalid, result ended the prompt")
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV100-2
// The same check reads the model's JSON through the rebuilt Schema's JSON, and Shem's JSON of a Schema depends on
// more than its representation keeps (its type side: a class is rebuilt as a plain struct, a transformation as its
// encoded side), so the two disagree on how an undefined travels. For a union of a struct with an optional key and a
// tagged class with a nullable key, the caller's Schema writes `{ note: undefined }` as `{"note":null}` (as the
// finish tool's JSON Schema shows the model: `"a"` or null), while the rebuilt Schema wants `{"$undefined":true}`:
// the harness refuses the right result at every step, and the prompt fails with "step limit".
class Flag extends Schema.TaggedClass<Flag>()("Flag", { k1: Schema.optionalKey(Schema.NullOr(Schema.Literal("a"))) }) {}
const Noted = Schema.Union([Schema.Struct({ note: Schema.optional(Schema.Literal("a")) }), Flag])
const adv2 = Effect.gen(function* () {
  const json = JSON.parse(JSON.stringify(toJson(Noted, { note: undefined })))
  assert.deepEqual(json, { note: null }, "the caller's Schema writes the value so")
  const exit = yield* structuredWith(Noted, () => json)
  if (Exit.isFailure(exit)) return assert.fail(`structured failed: ${String(exit.cause).split("\n")[0]}`)
  assert.deepEqual(exit.value.data, { note: undefined })
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV100-3
// A result Schema that takes nothing (`Schema.Void`, `Schema.Undefined`): the finish tool's parameters are then the
// empty object (`Model.languageModel` gives a tool taking nothing `Tool.EmptyParams`, as every provider wants an
// object root), so the model sends `{}`; the harness reads `{}` as the result itself (`paramsOf` unwraps only a
// wrapped argument) and its check refuses it ("Expected null"): no call of finish can ever end the prompt.
const adv3 = Effect.gen(function* () {
  const exit = yield* structuredWith(Schema.Void, () => ({}))
  if (Exit.isFailure(exit)) return assert.fail(`structured failed: ${String(exit.cause).split("\n")[0]}`)
  assert.equal(exit.value.reply.steps, 1)
}) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV100-4
// `checkJson` refuses a declaration carried inside a JSON string (`Schema.fromJsonString(Date)`, decision 282):
// `fromJsonString` writes its part with `JSON.stringify` of the part's own encoding, not through Shem's JSON. A
// bigint (`Schema.BigInt`, `Schema.Literal(5n)`), a symbol or `Schema.Undefined` there has no JSON at all, and is let
// through (json.ts `declarationIn` looks only for declarations): the definition is accepted, and every value of it
// dies at encode with a bare SchemaError ("Expected a JSON-serializable value"), on every call over the wire. Found by
// the json-grammar property (seed p100b, 4000 runs). Such a part must be refused at `define`, as a Date there is.
const adv4 = Effect.gen(function* () {
  let Ledger: ReturnType<typeof defineLedger>
  try { Ledger = defineLedger() } catch { return }   // refused at define: fixed
  const impl = Actor.implement(Ledger)({ state: Schema.Number, methods: { put: ({ argument, succeed }) => [succeed(String(argument.entry.id))] },
  on: { start: () => ({ state: 0 }) } })
  const exit = yield* Effect.exit(Effect.gen(function* () {
    const c = Actor.client(Ledger)()
    return yield* c.put({ entry: { id: 5n } })
  }).pipe(Effect.provide(ShemProvider.host(impl).pipe(Layer.provideMerge(ShemProvider.memory))), Effect.scoped))
  if (Exit.isFailure(exit)) return assert.fail(`accepted at define, and the call died: ${String(exit.cause).split("\n")[0]}`)
  assert.equal(exit.value, "5")
}) as Effect.Effect<void, unknown, never>
const defineLedger = () => Actor.define("adv100ledger", { methods: { put: { argument: { entry: Schema.fromJsonString(Schema.Struct({ id: Schema.BigInt })) }, result: Schema.String } } })

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV100-1 a loop harness refuses a finish result whose fromJsonString part is not JSON, and the model's next valid result ends the prompt (Harness.structured failed with a SchemaError)", adv1)
  yield* check("ADV100-2 a loop harness accepts the caller's own JSON of a structured result (a union with a tagged class: refused at every step, ending at the step limit)", adv2)
  yield* check("ADV100-3 a structured result of Schema.Void ends when the model calls finish with the empty object its tool takes (refused at every step)", adv3)
  yield* check("ADV100-4 a bigint inside Schema.fromJsonString is refused at define, or carried (it was accepted, and every call died with a SchemaError)", adv4)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

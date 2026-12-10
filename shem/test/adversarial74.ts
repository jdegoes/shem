/**
 * Adversarial regressions, pass 74: each check is a bug an adversarial read
 * found (it failed before its fix; decision 257). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, ClaudeAgent, Harness, ShemProvider, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV74-1
// Decision 256: where a Schema's values include null and undefined, undefined is written `{"$undefined":true}`, and
// `define` refuses a part whose values could also be that object (`checkJson`: an unknown, a record, `Schema.Json`
// beside null and undefined), since it would read back as undefined. An actor's state (and an invocation's) goes
// through the same JSON (`engine.ts` `stateCodec` -> `toJson`) into every snapshot, but `Actor.implement` and
// `Child.callee` never run `checkJson`: the same Schema is taken as a state, and a record `{ $undefined: true }`
// kept in it reads back as `undefined` once the actor is restored (a restart on SQLite; every wire on Golem, which
// restores its host from the snapshot each time; an activation on Cluster; an eviction on Cloudflare).
const V = Schema.Union([Schema.Null, Schema.Undefined, Schema.Record(Schema.String, Schema.Boolean)])
const St = Actor.define("st74r", { methods: { set: { argument: Schema.Record(Schema.String, Schema.Boolean) }, get: { result: Schema.String } } })
const show = (v: unknown) => v === undefined ? "undefined" : JSON.stringify(v)
const adv1 = check("ADV74-1 an actor's state Schema that define would refuse as a part is refused, or its values survive a restore", Effect.gen(function* () {
  // as `define` refuses the Schema for a method's argument
  assert.throws(() => Actor.define("st74r-part", { methods: { m: { argument: V } } }))
  let st: any
  try {
    st = Actor.implement(St)({
      state: Schema.Struct({ v: V }), methods: { set: ({ argument }) => ({ state: { v: argument } }), get: ({ state, succeed }) => [succeed(show(state.v))] },
  on: { start: () => ({ state: { v: null } }) }
    })
  } catch { return }   // refused at implement, as define refuses it: fixed
  const file = join(mkdtempSync(join(tmpdir(), "shem-adv74-")), "s.db")
  const boot = ShemProvider.host(st).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(file)))
  const before = yield* Effect.gen(function* () {
    const c = Actor.client(St)()
    yield* c.set({ $undefined: true })
    return yield* c.get()
  }).pipe(Effect.provide(boot))
  const after = yield* Effect.gen(function* () { const c = Actor.client(St)(); return yield* c.get() }).pipe(Effect.provide(boot))
  assert.deepEqual({ before, after }, { before: '{"$undefined":true}', after: '{"$undefined":true}' })
}) as never)

// (and an invocation's state: Method.implement takes the Schema too)
const adv1b = check("ADV74-1b an invocation's state Schema that define would refuse as a part is refused at implement", Effect.sync(() => {
  const D = Actor.define("st74r-inv", { methods: { m: { argument: Schema.String } } })
  assert.throws(() => Actor.implement(D)({ methods: { m: Method.implement(D.methods.m)({ state: Schema.Struct({ v: V }), on: { start: () => ({ state: { v: null } }),} } as never) } }),
    "Method.implement took a state Schema define refuses as a part")
}))

// ---------------------------------------------------------------- ADV74-2
// (Found by the type pass.) `Harness.loop({ as })` and `ClaudeAgent.harness({ as })` took any definition shaped
// like a harness's (more methods, narrower results): the implementation has only the harness's methods, so a call
// of another crashed its turn. `as` is checked against the harness spec when the implementation is built.
const Plus74r = Actor.define("plus74r", {
  make: Harness.Harness.constructorSchema as typeof Harness.Harness.constructorSchema,
  methods: { ...Harness.Harness.methods, extra: { result: Schema.Number } }
} as never)
const adv2 = check("ADV74-2 a harness definition with other methods than the harness's is refused as `as`", Effect.sync(() => {
  assert.throws(() => Harness.loop({ as: Plus74r as never }))
  assert.throws(() => ClaudeAgent.harness({ as: Plus74r as never }))
  // the harness's own, renamed, is accepted
  Harness.loop({ as: Harness.named("plus74ok") })
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv1b
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

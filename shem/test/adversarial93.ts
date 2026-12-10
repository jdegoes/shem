/**
 * Adversarial regressions, pass 93: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import { Effect, Exit, Schema } from "effect"
import { Actor, Fn, TestRuntime, Call, Mode } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV93-1
// Decisions 257, 274 and 275 refuse, when a node is built, every Schema whose values a log or a store reads back
// garbled (`checkJson`: a union of null, undefined and a value whose JSON may be `{"$undefined":true}`): a definition's
// parts, a state, a `Child.modes` case, a `Core` decision. Three inline Schemas a node is given are still not checked,
// though what they carry is logged too: a `Mode.make`'s `result` and `emit`, and a request node's `emit`
// (`Call.handled`'s, `Core.caller`'s). The parent's `done` / `yielded` turn is a handler-API `HandlerRun` whose input is
// encoded through that child's Schema (implement.ts `messageSchema`, `decisions`), and TestRuntime replays it from
// that JSON: `{ v: { $undefined: true } }` reads back as `{ v: undefined }`, so the replay evolves another state than
// the run did (node.ts `make` takes `result` / `emit` as they are; implement.ts checks only `state`; core.ts
// `decisionChecked` only `state` and `decision`). Each must be refused when built, as the state and decision are.
const Bad = Schema.Union([Schema.Null, Schema.Undefined, Schema.Record(Schema.String, Schema.Unknown)])
const V = Schema.Struct({ v: Bad })
const show = (d: { v: unknown }) => d.v === undefined ? "undefined" : `kept ${JSON.stringify(d.v)}`
const Go = (name: string) => Actor.define(name, { methods: { go: { result: Schema.Number } } })
const replays = (where: RegExp, make: () => readonly [ReturnType<typeof Go>, unknown]) => Effect.sync(() => {
  let built: readonly [ReturnType<typeof Go>, unknown]
  try { built = make() } catch (e) {
    assert.match(String(e), where)
    return   // refused when built: fixed
  }
  const [def, impl] = built
  const rt = new TestRuntime().register(impl as never)
  const id = Actor.idFor(def)()
  rt.invoke(id, def.methods.go, undefined as never); rt.run()
  const state = rt.state(id), replay = rt.replay(id)
  assert.ok(isDeepStrictEqual(state, replay), `a value its Schema cannot carry across JSON was logged, and the replay differs: state ${JSON.stringify((state as { state?: unknown })?.state)}, replay ${JSON.stringify((replay as { state?: unknown })?.state)}`)
})

const modeResult = replays(/result/, () => {
  const A = Go("adv93moderesult")
  return [A, Actor.implement(A)({
    state: Schema.String, modes: { idle: Schema.Null, run: Mode.make({ result: V, on: { start: ({ succeed }: any) => [succeed({ v: { $undefined: true } })] } } as never) },
    methods: { go: ({ enter, succeed }: any) => [enter("run"), succeed(1)] },
    on: { start: () => ({ state: "none" }), response: { run: ({ response }: { response: Exit.Exit<{ v: unknown }, unknown> }) => ({ state: Exit.isSuccess(response) ? show(response.value) : "not ok" }) } }
  } as never)] as const
})
const modeEmit = replays(/emit/, () => {
  const A = Go("adv93modeemit")
  return [A, Actor.implement(A)({
    state: Schema.String, modes: { idle: Schema.Null, run: Mode.make({ emit: V, on: { start: ({ emit }: any) => [emit({ v: { $undefined: true } })] } } as never) },
    methods: { go: ({ enter, succeed }: any) => [enter("run"), succeed(1)] },
    on: { start: () => ({ state: "none" }), emitted: { run: ({ element }: any) => ({ state: show(element) }) } }
  } as never)] as const
})
const F1 = Fn.define("adv93f1", { result: Schema.Number })
const requestEmit = replays(/emit/, () => {
  const A = Go("adv93requestemit")
  return [A, Actor.implement(A)({
    state: Schema.String, calls: { r: Call.one(Call.handled(F1, { emit: V, on: { start: ({ emit }: any) => [emit({ v: { $undefined: true } })] } } as never)) },
    methods: { go: ({ request, succeed }: any) => [request.r(undefined), succeed(1)] },
    on: { start: () => ({ state: "none" }), emitted: { r: ({ element }: any) => ({ state: show(element) }) } }
  } as never)] as const
})
const F2 = Fn.define("adv93f2", { result: Schema.Number })
const coreCallerEmit = replays(/emit/, () => {
  const A = Go("adv93corecalleremit")
  const node = Core.caller(F2, {
    emit: V, decision: Schema.Literal("go"),
    decide: ({ input }: any) => input._tag === "Start" ? "go" : undefined,
    outputs: ({ emit }: any) => [emit({ v: { $undefined: true } })]
  } as never)
  return [A, Actor.implement(A)({
    state: Schema.String, calls: { r: Call.one(node as never) },
    methods: { go: ({ request, succeed }: any) => [request.r(undefined), succeed(1)] },
    on: { start: () => ({ state: "none" }), emitted: { r: ({ element }: any) => ({ state: show(element) }) } }
  } as never)] as const
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV93-1a Mode.make refuses a result Schema whose values cannot cross JSON (its replay garbled them)", modeResult)
  yield* check("ADV93-1b Mode.make refuses an emit Schema whose values cannot cross JSON (its replay garbled them)", modeEmit)
  yield* check("ADV93-1c Call.handled refuses an emit Schema whose values cannot cross JSON (its replay garbled them)", requestEmit)
  yield* check("ADV93-1d Core.caller refuses an emit Schema whose values cannot cross JSON (its replay garbled them)", coreCallerEmit)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

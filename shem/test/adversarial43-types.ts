// Adversarial compile-time checks, pass 43: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Fn, Harness, Model, ShemProvider } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

// 1. A foundation node's `decide` answers `undefined` for "no decision" (engine.ts: `if (d === undefined) return`),
//    yet its `decision` Schema may admit undefined: such a decision is dropped, its `evolve` and `effects` never run.
//    (Decision 225: refused when the node is built, a runtime refusal: a check on a generic Schema's type could
//    not decide it. These lines compile, and throw when run; never called here.)
const Clear43 = Actor.define("clear43", { methods: { set: { argument: Schema.UndefinedOr(Schema.Number) } } })
export const coreUndefinedDecision = () => [
  Core.invocation(Clear43.methods.set, {
    state: Schema.UndefinedOr(Schema.Number), init: (a) => a,
    // (refused when built: decide's undefined means no decision)
    decision: Schema.UndefinedOr(Schema.Number),
    decide: ({ state }) => state,
    evolve: (_s, d) => d
  }),
  Core.invocation(Clear43.methods.set, {
    // (refused when built: a void decision is never one)
    decision: Schema.Void,
    decide: () => undefined,
    effects: ({ succeed }) => [succeed()]
  })
]

// 2. `Actor.tools(D)(id, { exclude })` types out every method the list's element type names, but excludes at
//    runtime only those the list holds: a list typed `ReadonlyArray<"approve" | "decide">` types no tool, while
//    at runtime (an empty list) both are there, and their actor's evidence is not required.
const Approver43 = Actor.define("approver43", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })
export const excludedByList = (readOnly: boolean) => {
  const hidden: ReadonlyArray<"approve" | "decide"> = readOnly ? ["decide"] : []
  const { handlers } = Fn.toolkit(...Actor.tools(Approver43)(Actor.upsert(Approver43)(), { exclude: hidden }))
  // @ts-expect-error the handlers call approver43 (approve, at least), so they need its evidence
  const layer: Layer.Layer<never, never, ShemProvider.ShemProvider> = handlers
  return layer
}

// 3. A native harness's tools given as a conditional list (`cond ? [Lint] : []`), a correct program, are refused:
//    `Ts` is inferred from one branch (`readonly []`), and the other does not fit it. (`Fn.toolkit` takes the same.)
//    (Decision 225: a known limit, documented: spread the conditional list; decision 251 lifts it: the list is
//    taken as given, read list by list, and keeps the tool's need, checked below.)
const Lint43 = Fn.define("lint43", { argument: { file: Schema.String }, result: Schema.String })
export const conditionalTools = (withLint: boolean) => {
  const harness = Harness.native({ tools: withLint ? [Lint43] : [], workspaceTools: false })
  const toolkit = Fn.toolkit(...(withLint ? [Lint43] as const : [] as const))
  // @ts-expect-error lint43 may be a tool: its Layer is needed
  const missing: Layer.Layer<any, never, ShemProvider.ShemProvider> = ShemProvider.host(harness).pipe(Layer.provide(Model.scripted(() => ({ text: "ok" }))))
  return [missing, toolkit]
}

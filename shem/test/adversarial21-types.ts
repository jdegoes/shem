// Adversarial compile-time checks, pass 21: type-safety holes an adversarial
// read found (decision 203). Each `@ts-expect-error` names a wrong program
// that once compiled; each plain line marked "rejected" is a correct program
// the types once refused.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, Harness, ShemProvider } from "../src/shem/index.js"

const G = Fn.define("g21", { argument: { n: Schema.Number }, result: Schema.Number })
const H = Fn.define("h21", { argument: { s: Schema.String }, result: Schema.String })
const C = Actor.define("c21", { methods: { go: { result: Schema.Number } } })

// 1. `call` and `enter` on a slot typed as a union take any member's argument
//    (decision 202 made `startWith` fit every linked member, not these).
export const callUnionSlot = (useG: boolean) => Actor.implement(C)({
  children: { g: useG ? Child.one(G) : Child.one(H) },
  methods: { go: ({ call, succeed }) => [
    // @ts-expect-error the slot may hold h21, whose argument is { s: string }
    call("g", { n: 1 }),
    succeed(1)] }
})
export const enterUnionSlot = (num: boolean) => Actor.implement(C)({
  children: { m: num ? Child.modes({ a: Schema.Number }) : Child.modes({ a: Schema.String }) },
  methods: { go: ({ enter, succeed }) => [
    // @ts-expect-error the mode a may hold a string
    enter("m", "a", 1),
    succeed(1)] }
})

// 2. A slot whose one child is typed as a union (`Child.linked(c ? G : H)`, as
//    `Norm` distributes) takes either member's argument in `startWith` and `call`.
export const linkedOfUnion = (useG: boolean) => Actor.implement(C)({
  children: { g: Child.linked(useG ? G : H) },
  // @ts-expect-error the linked child may be h21, whose argument is { s: string }
  startWith: { g: () => ({ n: 1 }) },
  methods: { go: ({ succeed }) => [succeed(1)] }
})
export const oneOfUnion = (useG: boolean) => Actor.implement(C)({
  children: { g: Child.one(useG ? G : H) },
  methods: { go: ({ call, succeed }) => [
    // @ts-expect-error the child may be h21, whose argument is { s: string }
    call("g", { n: 1 }),
    succeed(1)] }
})

// 3. `client(F)` is routed when any member of a slot awaits F: an optional slot
//    (absent) or a slot that may be linked (`clientFor` skips linked slots) gives
//    `{ forget }` at runtime, not an output, and the engine drops the request.
export const clientOptional = (withG: boolean) => Actor.implement(C)({
  children: { ...(withG ? { g: Child.one(G) } : {}) },
  // (decision 203: the request is no output, so the handler's result is refused here)
  // @ts-expect-error the slot may be absent: the request is then not an output
  methods: { go: ({ client, succeed }) => [
    client(G)({ n: 1 }),
    succeed(1)] }
})
export const clientMaybeLinked = (linked: boolean) => Actor.implement(C)({
  children: { g: linked ? Child.linked(G) : Child.one(G) },
  startWith: { g: () => ({ n: 1 }) },
  // (decision 203: the request is no output, so the handler's result is refused here)
  // @ts-expect-error when linked, no child awaits a request of g21: it is then not an output
  methods: { go: ({ client, succeed }) => [
    client(G)({ n: 2 }),
    succeed(1)] }
})

// 4. A slot that may be linked is not among `UnlinkedChildren`, so its `done`
//    handler reads `never`, though its unlinked member ends with Done.
export const doneMaybeLinked = (linked: boolean) => Actor.implement(C)({
  children: { g: linked ? Child.linked(G) : Child.one(G) },
  startWith: { g: () => ({ n: 1 }) },
  // rejected: when the slot is unlinked, its child ends with Done
  on: { done: { g: ({ input }) => input.ok ? [] : [] } },
  methods: { go: ({ succeed }) => [succeed(1)] }
})

// 5. `Fn.toolkit` types a tool whose name is a pattern (tuple), or `string`
//    (array), under every name it may have.
const D = Actor.define("d21", { methods: { ask: { argument: { q: Schema.String }, result: Schema.String } } })
export const patternNamedTool = (suffix: string, id: Actor.Id<"d21", typeof D>) => {
  const { toolkit } = Fn.toolkit(Actor.tool(D.methods.ask, { to: id, name: `ask-${suffix}` }))
  // @ts-expect-error the toolkit's one tool is named at runtime: ask-zz may not be it
  const name: string = toolkit.tools["ask-zz"].name
  return name
}
export const patternNamedFn = (suffix: string) => {
  const P = Fn.define(`p21-${suffix}`, { result: Schema.Number })
  const { toolkit } = Fn.toolkit(P)
  // @ts-expect-error the toolkit's one tool is named at runtime: p21-zz may not be it
  const name: string = toolkit.tools["p21-zz"].name
  return name
}
export const stringNamedArray = (names: ReadonlyArray<string>, id: Actor.Id<"d21", typeof D>) => {
  const ts = names.map((n) => Actor.tool(D.methods.ask, { to: id, name: n }))
  const { toolkit } = Fn.toolkit(...ts)
  // @ts-expect-error no tool is surely named zz
  const name: string = toolkit.tools.zz.name
  return name
}

// 6. Evidence for a definition whose name is not one literal (`string`, a union
//    of literals) discharges another definition of that shape whose runtime
//    name may differ; and `Harness.native`/`ClaudeAgent.harness` accept a type
//    argument wider than `as` (`HarnessDefinition<string>` for `Harness`).
//    (Decision 203: a known limit, documented. Whether a name is one literal
//    cannot be decided for a generic helper's name, so evidence keyed by a name
//    that is not one is shared by every definition of that name type; give
//    definitions literal names, or names of patterns of their own. The lines
//    below compile, wrongly, and are kept as the limit's record.)
const spec = { methods: { go: { result: Schema.Number } } } as const
export const stringNamedActors = (s1: string, s2: string) => {
  const A = Actor.define(s1, spec)
  const B = Actor.define(s2, spec)
  const a = Actor.implement(A)({ methods: { go: ({ succeed }) => [succeed(1)] } })
  const prog = Actor.create(B)()
  // (the limit: compiles)
  const run: Effect.Effect<unknown, unknown, ShemProvider.ShemProvider> = prog.pipe(Effect.provide(ShemProvider.host(a).pipe(Layer.provide(ShemProvider.memory))))
  return run
}
export const stringNamedFns = (s1: string, s2: string) => {
  const F = Fn.define(s1, { result: Schema.Number })
  const F2 = Fn.define(s2, { result: Schema.Number })
  const f = Fn.implement(F)(() => Effect.succeed(1))
  const prog = Effect.flatMap(Fn.client(F2), (c) => c())
  // (the limit: compiles)
  const run: Effect.Effect<unknown, unknown, ShemProvider.ShemProvider> = prog.pipe(Effect.provide(f))
  return run
}
export const unionNamedFns = (c1: boolean, c2: boolean) => {
  const F = Fn.define(c1 ? "f21u" : "g21u", { result: Schema.Number })
  const F2 = Fn.define(c2 ? "f21u" : "g21u", { result: Schema.Number })
  const f = Fn.implement(F)(() => Effect.succeed(1))
  const prog = Effect.flatMap(Fn.client(F2), (c) => c())
  // (the limit: compiles)
  const run: Effect.Effect<unknown, unknown, ShemProvider.ShemProvider> = prog.pipe(Effect.provide(f))
  return run
}
export const harnessWiderTypeArgument = (s: string) => {
  const R = Harness.named(s)
  // (the limit: compiles)
  const l: Layer.Layer<Actor.AvailableOf<typeof R>, never, unknown> = ShemProvider.host(Harness.native<[], string>({ as: Harness.Harness, workspaceTools: false }))
  return l
}

// Adversarial compile-time checks, pass 30: type-safety holes an adversarial
// read found (decision 212). Each `@ts-expect-error` names a wrong program that compiles;
// each plain line marked "correct" is a correct program rejected.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import * as Core from "../src/shem/core.js"

// 1. The bare `Cli.App` (decision 211: `App<never>`, its Layer read as
//    providing the provider only) takes an application written by hand,
//    or spread from `Cli.app`'s with other actors, whose Layer hosts none
//    of its actors; `Cli.run` of it then checks nothing (`Ds` is never).
//    Decision 210 made `App` generic so exactly these were refused.
const CliA30 = Actor.define("clia30", { methods: { go: { result: Schema.Number } } })
const CliB30 = Actor.define("clib30", { methods: { go: { result: Schema.Number } } })
declare const envCliA30: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia30", typeof CliA30>>
declare const envProvider30: Layer.Layer<ShemProvider.ShemProvider>
export const bareCliAppByHand = () => {
  // @ts-expect-error the Layer hosts no clib30 (Cli.app([CliB30], envProvider30) is refused)
  const app: Cli.App = { actors: [CliB30], layer: envProvider30 }
  // @ts-expect-error the Layer hosts clia30, not clib30
  const spread: Cli.App = { ...Cli.app([CliA30], envCliA30), actors: [CliB30] }
  return [Cli.run(app, "clib30", "upsert:", "go", undefined, console.log), spread]
}

// 2. `succeed` takes no argument where the result is `never` (`Optional<never>`
//    is `[]`): a method declared `result: Schema.Never` (it never succeeds)
//    succeeds with `undefined`, which does not encode, so the turn is a
//    defect and the invocation ends interrupted. `emit` and `fail` take
//    `[never]` there, refusing the call.
const Never30 = Actor.define("never30", { methods: { stuck: { result: Schema.Never }, wait: { result: Schema.Never }, poke: {} } })
export const succeedNever = () => Actor.implement(Never30)({
  methods: {
    stuck: ({ succeed }) => [
      // @ts-expect-error a one-turn method whose result is never cannot succeed
      succeed()
    ],
    wait: Child.invocation(Never30.methods.wait, { on: { start: ({ succeed }) => [
      // @ts-expect-error an invocation of a method whose result is never cannot succeed
      succeed()
    ] } }),
    poke: ({ serving, succeedFor }) => Object.values(serving.wait).map((h) =>
      // @ts-expect-error nor can another node end it with a result
      succeedFor(h))
  }
})

// 3. A helper generic in a value type (`<T>(s: Schema.Codec<T>, v: T)`) cannot
//    `succeed`, `fail` or `emit` with a `T`: `Optional<T>`, `FailArgs<T>` and
//    `EmitArgs<T>` wait on `[T] extends [never]`, whose other branch (`[]`,
//    `[never]`) refuses `[T]`. Decision 204 fixed the same for `enter`
//    (`ModeArgs`); calls (`ArgsOf`, `CallArgs`) build in the same helper.
const F30 = Fn.define("f30", { argument: Schema.Number, result: Schema.Number })
export const genericValueOps = <T>(s: Schema.Codec<T>, v: T) => {
  const D = Actor.define("gen30", { methods: {
    one: { result: s }, many: { result: s }, bad: { argument: Schema.Number, error: s }, st: { yields: s }, poke: {} } })
  // correct: an invocation child ending its method with a T
  const many = Child.invocation(D.methods.many, { on: { start: ({ succeed }) => [succeed(v)] } })
  // correct: an invocation child yielding a T
  const st = Child.invocation(D.methods.st, { on: { start: ({ emit }) => [emit(v)] } })
  // correct: a request emitting a T
  const req = Child.request(F30, { emit: s, on: { start: ({ emit }) => [emit(v)] } })
  const impl = Actor.implement(D)({
    methods: {
      one: ({ succeed }) => [
        // correct: the result is a T, and v is one
        succeed(v)
      ],
      bad: ({ fail }) => [
        // correct: the error is a T
        fail(v)
      ],
      many: ({ caller, succeedFor }) => [
        // correct: ending an invocation it serves (its own) with a T
        succeedFor(caller, v)
      ],
      st: () => [],
      poke: () => []
    }
  })
  return [impl, many, st, req]
}

// 4. The guide (decision 211) says a helper constrains its Schema with
//    `Fn.PureSchema`, but a Schema so typed is unusable: its value type is
//    read through conditionals that wait on the type parameter (`TypeOfLike`,
//    `TypeOf`, `Norm`, `InitField`), so a definition built from it takes no
//    argument, a mode of it cannot be entered, and a state, emit or decision
//    of it takes no value. The same helpers written over
//    `Schema.Codec<A, I>` build (emit aside: item 3).
//    (Decision 212: a known limit, documented. A helper takes its Schema as
//    `Schema.Codec<A, I>`, whose services are none and whose value type is
//    `A`, not `Fn.PureSchema`; the guide now says so. Each line stays,
//    expected to fail.)
const Ctr30 = Actor.define("ctr30", { methods: { add: { argument: { n: Schema.Number }, result: Schema.Number } } })
export const pureSchemaHelperDefine = <S extends Fn.PureSchema>(s: S, v: S["Type"]) => {
  const G = Fn.define("pure30", { argument: s, result: s })
  return Effect.gen(function* () {
    const g = yield* Fn.client(G)
    // correct: G takes an S["Type"], and v is one
    // @ts-expect-error (the limit) a helper takes `Schema.Codec<A, I>`, not `Fn.PureSchema`
    return yield* g(v)
  })
}
export const pureSchemaHelperMode = <S extends Fn.PureSchema>(s: S, v: S["Type"]) =>
  // correct: the mode a holds an S["Type"]
  // @ts-expect-error (the limit) a helper takes `Schema.Codec<A, I>`, not `Fn.PureSchema`
  Child.invocation(Ctr30.methods.add, { children: { m: Child.modes({ a: s }) }, on: { start: ({ enter }) => [enter("m", "a", v)] } })
export const pureSchemaHelperState = <S extends Fn.PureSchema>(s: S, v: S["Type"]) => {
  // correct: a state of Schema S, initialized with an S["Type"]
  // @ts-expect-error (the limit) a helper takes `Schema.Codec<A, I>`, not `Fn.PureSchema`
  const node = Child.mode({ state: s, init: () => v })
  const req = Child.request(F30, { emit: s, on: { start: ({ emit }) => [
    // correct: the request emits S["Type"]
    // @ts-expect-error (the limit) a helper takes `Schema.Codec<A, I>`, not `Fn.PureSchema`
    emit(v)
  ] } })
  const core = Core.invocation(Ctr30.methods.add, {
    decision: s,
    // correct: the decision is an S["Type"]
    // @ts-expect-error (the limit) a helper takes `Schema.Codec<A, I>`, not `Fn.PureSchema`
    decide: () => v
  })
  return [node, req, core]
}

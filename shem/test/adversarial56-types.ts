// Adversarial compile-time checks, pass 56: type-safety holes an adversarial read found (decision 238).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

const Self56 = Actor.define("self56", { methods: { run: { result: Schema.Number } } })
const G56 = Fn.define("g56", { argument: { s: Schema.String }, result: Schema.Number, yields: Schema.String })
const H56 = Fn.define("h56", { argument: { n: Schema.Number }, result: Schema.Number, yields: Schema.Number })
const gOne56 = Child.one(G56)
const hOne56 = Child.one(H56)
const hLinked56 = Child.linked(H56)
// children typed as a union of records (decision 201: read member by member); h is in one member only
declare const kidsDone56: { readonly g: typeof gOne56; readonly h: typeof hOne56 } | { readonly g: typeof gOne56 }
declare const kidsLinked56: { readonly g: typeof gOne56; readonly h: typeof hLinked56 } | { readonly g: typeof gOne56 }

// 1. `DoneIn` maps the keys of `UnlinkedChildren<S>` (each member's) but reads each slot as `S[K]` of the whole
//    union: for h, which one member lacks, that is no slot, so its outcome is `Outcome<never, never>` and the
//    result h56 ends with (a number) is typed never. `YieldedIn` was made per member in pass 55; `DoneIn` was not.
export const doneOneMember56 = () => Actor.implement(Self56)({
  children: kidsDone56,
  on: {
    done: { h: ({ input }) => {
      // @ts-expect-error h56's result is a number, not a string
      if (input.ok) { const r: string = input.result; void r }
      return []
    } }
  },
  methods: { run: ({ succeed }) => [succeed(1)] }
})

// 2. The same for `startWith` (`StartWithField`): the key h comes from `LinkedChildren<S>` (each member's), but
//    its start is read from `S[J]` of the whole union, which is no slot, so any start value is taken: h56 is
//    started with `{ s }` where it takes `{ n: number }`.
export const startWithOneMember56 = () => Actor.implement(Self56)({
  children: kidsLinked56,
  // @ts-expect-error h56 takes { n: number }, not { s: string }
  startWith: { h: () => ({ s: "x" }) },
  methods: { run: ({ succeed }) => [succeed(1)] }
})

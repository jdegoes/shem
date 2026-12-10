// Adversarial compile-time checks, pass 105: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Schema } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"

// (1: a child keyed by a numeric-looking string that is not a number's own spelling ("01", "1.0", "1e3") opens the
// `done` / `yielded` tables to every numeric key: `WithNumbers` (internal/implement.ts) adds each numeric key's
// number with `K extends `${infer N extends number}` ? N : never`, and for "01" TypeScript infers `number`, not a
// literal, so the table gains an index signature `[x: number]` and the sentinel's excess-key check no longer refuses
// `7` or "7", which name no child. At run time a handler for no child is let be and never runs (decision 287's
// tables are the only refusal).)
export const nonCanonicalNumericKey105 = () => {
  const Name = Fn.define("name105a", { argument: Schema.Number, result: Schema.String })
  const Ticks = Fn.define("ticks105a", { argument: Schema.Number, yields: Schema.String, result: Schema.Number })
  const A = Actor.define("a105a", { methods: { go: { result: Schema.Number } } })
  const done = Actor.implement(A)({
    calls: { "01": Call.one(Name) },
    // @ts-expect-error no child is keyed 7: the handler never runs
    on: { response: { 7: () => [] } },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
  const doneString = Actor.implement(A)({
    calls: { "01": Call.one(Name) },
    // @ts-expect-error no child is keyed "7": the handler never runs
    on: { response: { "7": () => [] } },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
  const yielded = Actor.implement(A)({
    calls: { "01": Call.many(Ticks) },
    // @ts-expect-error no child is keyed 7: the handler never runs
    on: { emitted: { 7: () => [] } },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
  const inInvocation = Actor.implement(A)({
    methods: {
      go: Method.implement(A.methods.go)({
        calls: { "01": Call.one(Name) },
        // @ts-expect-error no child is keyed 7: the handler never runs
        on: { start: ({ request }) => [request["01"](1)], response: { 7: () => [] } }
      })
    }
  })
  return [done, doneString, yielded, inInvocation]
}

// (2: children typed as a union of records, one with a literal key that a pattern covers (`{ p1: … } |
// Record<`p${number}`, …>`): a handler for any other key of the pattern, `p2`, is refused. The `done` table maps
// over "p1" | `p${number}`; `p2` is checked against the pattern's index signature, whose `K` is the pattern, and
// `ByChild` (internal/implement.ts) takes there every member whose child the pattern covers, the literal "p1"'s
// (string result) too; but the handler is contextually typed with `K` = "p2", whose input is the pattern member's
// alone (number result), so its parameter is narrower than the signature's and the handler is not assignable. At run
// time child "p2" can only be the pattern member's. Since decision 313 such a record is refused where it is given.)
export const patternBesideLiteral105 = (c: boolean) => {
  const Price = Fn.define("price105b", { argument: Schema.Number, result: Schema.Number })
  const Name = Fn.define("name105b", { argument: Schema.Number, result: Schema.String })
  const A = Actor.define("a105b", { methods: { go: { result: Schema.Number } } })
  type OneOf<F extends Parameters<typeof Call.one>[0]> = ReturnType<typeof Call.one<F>>
  const kids: { p1: OneOf<typeof Name> } | Record<`p${number}`, OneOf<typeof Price>> = c ? { p1: Call.one(Name) } : { p2: Call.one(Price) }
  // @ts-expect-error children: the key `p${number}` is not a string literal (decision 313)
  return Actor.implement(A)({ calls: kids, methods: { go: ({ succeed }) => [succeed(1)] } })
}

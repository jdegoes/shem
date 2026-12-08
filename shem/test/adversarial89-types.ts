// Adversarial compile-time checks, pass 89: type-safety holes an adversarial read found (decision 272).
// Type-only: every check is inside a function never called. Each line marked "rejects a correct program" fails to
// compile while the hole is open; each `@ts-expect-error` is unused while it is open.
// (1: the harness bookkeeping helpers of decision 271 (`internal/bookkeeping.ts`) (`endedPrompt`, `endedCompact`,
// `interruptedAll`) return their argument's own type `S`, though they delete its steering marks and compaction lists
// (`withoutMarks`, `withoutLists`, cast `as S`), and `endedPrompt` takes `{ ok: true }` without the `result` it
// reads (`input.result!.transcript`): a state whose `taken` is required reads a number that is gone, and a
// success without its reply compiles and throws a TypeError.
// 2: `Invocation.attach(D)` takes only `Receipt<SignatureOf<D["methods"][keyof D["methods"]]>>`, which a receipt
// typed through a method key a helper is generic in (`Receipt<SignatureOf<D["methods"][K]>>`, `D` concrete) does
// not satisfy (the deferred `SignatureOf` reads as any `Signature`): such a helper is refused, though its receipt is
// one of `D`'s methods'. A helper generic over the signature (`<Sg extends ...>(r: Receipt<Sg>)`) compiles.)
import { Schema } from "effect"
import { Actor, Fn, Harness, Invocation } from "../src/shem/index.js"
import * as Bookkeeping from "../src/shem/internal/bookkeeping.js"

// 1. The bookkeeping helpers (decision 272: no longer exported from `Harness`, and typed as they behave)
export const bookkeeping89 = (serving: Bookkeeping.Serving) => {
  // @ts-expect-error the helpers are internal: `Harness` exports none of them
  Harness.interruptedAll
  const s = Bookkeeping.interruptedAll({ history: [], steers: ["a"], taken: 3 as number }, serving)
  // @ts-expect-error `interruptedAll` deletes `taken`: it is absent, not a number
  const n: number = s.taken
  // @ts-expect-error a prompt that succeeded carries its reply, whose transcript `endedPrompt` reads
  const t = Bookkeeping.endedPrompt({ history: [], steers: [] }, { ok: true, key: "k" }, serving)
  return [n, t]
}

const Desk89 = Actor.define("desk89", { methods: { count: { result: Schema.Number }, label: { result: Schema.String, error: Schema.Literal("bad") } } })
type Desk89 = typeof Desk89

// 2. A helper generic over the method re-attaches its receipt
//    (Decision 272: a documented limit, in the guide; the example stays as a comment, with the form that works.)
// export const resume89 = <K extends keyof Desk89["methods"]>(r: Invocation.Receipt<Fn.SignatureOf<Desk89["methods"][K]>>) => Invocation.attach(Desk89)(r)
export const resumeBySig89 = <Sg extends Fn.SignatureOf<Desk89["methods"][keyof Desk89["methods"]]>>(r: Invocation.Receipt<Sg>) => Invocation.attach(Desk89)(r)

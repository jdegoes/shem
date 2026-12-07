// Adversarial compile-time checks, pass 98: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Schema } from "effect"
import { Actor, Fn } from "../src/shem/index.js"

// Metadata a provider (or an application) might declare on every signature: a list of tags, and a cost
// given either as a number or as an object.
declare module "../src/shem/Meta.js" {
  interface Signature {
    readonly tags98?: ReadonlyArray<string>
    readonly cost98?: number | { readonly usd: number }
  }
}

// (1: decision 280's `MetaBadKeys` (internal/actor.ts:84) reads one level into every namespace a method's `meta`
// shares with `Meta.Signature`, as `keyof` of the value against `keyof` of the declared type. A value that is
// not a plain object has keys of its own: a tuple's `"0"`, which `keyof ReadonlyArray<string>` (`number`) does
// not hold, and a number's `toFixed`, which `keyof (number | { usd })` (only the keys common to both members:
// none) does not hold. So a method's `meta` holding a declared list or a declared union value is refused, though
// `Fn.define` takes the same `meta`, and decision 279's method meta took it.)
export const metaNonObjectNamespaces98 = () => {
  // (control: a function takes it)
  const F = Fn.define("f98", { result: Schema.Number, meta: { tags98: ["billing"], cost98: 3 } })
  // rejects a correct program: a method's meta with a declared list ("tags98.0" is not a key)
  const A = Actor.define("a98", { methods: { m: { result: Schema.Number, meta: { tags98: ["billing"] } } } })
  // rejects a correct program: a method's meta with a value of a declared union ("cost98.toFixed" is not a key)
  const B = Actor.define("b98", { methods: { m: { result: Schema.Number, meta: { cost98: 3 } } } })
  // rejects a correct program: the object member of the same union ("cost98.usd" is not a key of the union)
  const C = Actor.define("c98", { methods: { m: { result: Schema.Number, meta: { cost98: { usd: 1 } } } } })
  return [F, A, B, C]
}

// Adversarial compile-time checks, pass 100: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Effect, Schema } from "effect"
import { Actor } from "../src/shem/index.js"

// (1: a method record written with a numeric key (`{ 1: ... }`, not `{ "1": ... }`) loses that method from the
// definition's type: `MethodsOf` maps `keyof M & string`, and the key's type is the number literal 1. At runtime
// the method is there, named "1" (`Object.keys`), and is served. So an implementation that leaves it out
// compiles (nothing refuses a missing handler at runtime: a call to "1" finds none), and the client offers no
// call for it, under either spelling.)
export const numericMethodKey100 = () => {
  const A = Actor.define("numeric100", { methods: { 1: { result: Schema.Number }, other: { result: Schema.String } } })
  // @ts-expect-error the method 1 has no handler
  const impl = Actor.implement(A)({ methods: { other: ({ succeed }) => [succeed("x")] } })
  return [impl, Effect.gen(function* () {
    const c = yield* Actor.client(A)()
    const n: number = yield* c[1]()
    const m: number = yield* c["1"]()
    return n + m
  })]
}

// (2: a method record keyed by a string enum's members (`[M.Get]`) types each method's name as the enum member,
// not its string: the client offers `c.get` (a property's name is its string), but `Actor.implement` refuses
// the handler written `get:` ("\"get\" is not a method of ..."), as the string literal "get" is not
// assignable to `M.Get`. At runtime the method is "get", and that implementation is right.)
enum Op100 { Get = "get", Put = "put" }
export const enumMethodKey100 = () => {
  const A = Actor.define("enum100", { methods: { [Op100.Get]: { result: Schema.Number }, [Op100.Put]: { argument: Schema.Number } } })
  const impl = Actor.implement(A)({ methods: { get: ({ succeed }) => [succeed(1)], put: () => [] } })
  return impl
}

// Adversarial compile-time checks, pass 101: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Effect, Schema } from "effect"
import { Actor, Method } from "../src/shem/index.js"

// (1: a method defined with a numeric key (`{ 1: ... }`) is now typed by its string, "1" (decision 283), but
// `Actor.implement` still refuses its handler written the way it was defined, `1:`: the misspelling check maps
// `Exclude<keyof MI, keyof D["methods"]>`, where `keyof MI` is the number 1 and the method key is "1", so 1 is
// read as no method, and its message `"${K & string}"` is never, so the handler must be never. At runtime the
// implementation's key is "1" (`Object.entries`), the method's: the program is right. One-turn and invocation
// handlers alike.)
export const numericImplementKey101 = () => {
  const A = Actor.define("numeric101", { methods: { 1: { result: Schema.Number }, 2: { argument: Schema.String, result: Schema.Number } } })
  const turn = Actor.implement(A)({ methods: { 1: ({ succeed }) => [succeed(1)], "2": ({ argument, succeed }) => [succeed(argument.length)] } })
  const child = Actor.implement(A)({
    methods: { "1": ({ succeed }) => [succeed(1)], 2: Method.implement(A.methods[2])({ on: { start: ({ argument: state, succeed }) => [succeed(state.length)] } }) }
  })
  return [turn, child]
}

// (2: an actor whose methods are keyed by a string enum's members is called by message with the enum
// (`{ _tag: Op.Put, ... }`, how such a program names its methods): the message client accepts it (an enum
// member fits its string, "put"), but answers `never`, as `MessageClient` finds the definition's message by
// `Extract<U, { _tag: M["_tag"] }>`, and the message tagged "put" does not fit `{ _tag: Op.Put }`. So the call's
// result type is lost: here `yield*` refuses it, and anywhere else a `never` fits every type. At runtime the
// client calls `put`, which answers void.)
enum Op101 { Get = "get", Put = "put" }
export const enumMessageTag101 = () => {
  const E = Actor.define("enum101", { methods: { [Op101.Get]: { result: Schema.Number }, [Op101.Put]: { argument: { n: Schema.Number } } } })
  return Effect.gen(function* () {
    const em = Actor.messageClient(E)(Actor.client(E)())
    const n: number = yield* em({ _tag: Op101.Get, argument: undefined })
    yield* em({ _tag: Op101.Put, argument: { n } })
  })
}

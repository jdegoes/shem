// Adversarial compile-time checks, pass 103: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Schema, Exit } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"

// (1: a child keyed by a number (`{ 0: Call.one(Price) }`) is the slot "0" at run time, and decision 285 made
// `call`, `enter`, `done` and `startWith` read it so, but `request(F)` and `request(id)` route by `SlotFor`
// (internal/node.ts), which maps `keyof S & string` and drops the number key: the request reads as awaited by no
// child (`NotInChildren<"price103a">` for a function, `Unrouted` for a method), so the handler is refused. At run
// time `requestFor` finds the child by `Object.entries`, "0", and routes the request to it. Since decision 313 the
// keys are the strings "0" and "1", a number key being refused.)
export const numericClient103 = () => {
  const Price = Fn.define("price103a", { argument: { item: Schema.String }, result: Schema.Number })
  const Counter = Actor.define("counter103a", { methods: { next: { result: Schema.Number } } })
  const A = Actor.define("a103a", { methods: { go: { result: Schema.Number }, again: { result: Schema.Number } } })
  return Actor.implement(A)({
    methods: {
      go: Method.implement(A.methods.go)({
        calls: { "0": Call.one(Price) },
        on: {
          start: ({ request }) => [request["0"]({ item: "tea" })],
          response: { 0: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
        }
      }),
      again: Method.implement(A.methods.again)({
        calls: { "1": Call.one(Counter.methods.next) },
        on: {
          start: ({ request }) => [request["1"](undefined, Actor.idFor(Counter)())],
          response: { 1: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
        }
      })
    }
  })
}

// (2: a child keyed by a string enum's member is the slot of its string ("price"), and `done` and `yielded` tables
// are keyed by those strings; but a handler written under the same computed key (`[Op.Price]`, as its child is) is
// typed with `input: never`: the tables' templates filter the input by the key type itself (`By<…, "child", K>`,
// internal/implement.ts), and contextual typing instantiates `K` with the property's name type, the enum member,
// which the input's `child: "price"` does not fit. Written as `price` it builds; at run time both are "price".)
enum Op103 { Price = "price", Ticks = "ticks" }
export const enumHandlers103 = () => {
  const Price = Fn.define("price103b", { argument: Schema.Number, result: Schema.Number })
  const Ticks = Fn.define("ticks103b", { argument: Schema.Number, yields: Schema.String, result: Schema.Number })
  const A = Actor.define("a103b", { methods: { go: { result: Schema.Number } } })
  return Actor.implement(A)({
    calls: { [Op103.Price]: Call.one(Price), [Op103.Ticks]: Call.one(Ticks) },
    on: {
      response: { [Op103.Price]: ({ response }) => Exit.isSuccess(response) ? [] : [] },
      emitted: { [Op103.Ticks]: ({ element }) => element === "" ? [] : [] }
    },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
}

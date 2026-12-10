// Compile-time checks for the actor / function API. Each @ts-expect-error
// must fail to compile for the reason given; `npm test` builds this file.
import { Schema, Exit, Option } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"
import type { Out } from "../src/shem/index.js"

const Clock = Actor.define("clock", { make: Schema.Null, methods: { wait: { argument: Schema.Null, result: Schema.Literal("tock") } } })
const Other = Actor.define("other", { make: Schema.Null, methods: { ping: { argument: Schema.Null } } })
const Price = Fn.define("price", { argument: Schema.String, result: Schema.Number, error: Schema.Literal("unknown") })
const Shop = Actor.define("shop", {
  make: Schema.Number,
  methods: {
    quote: { argument: Schema.String, result: Schema.Number, error: Schema.Literal("sold out"), yields: Schema.String, receives: Schema.Literal("more") },
    count: { argument: Schema.Null, result: Schema.Number },
    note: { argument: Schema.String }
  }
})

export const shop = Actor.implement(Shop)({
  state: Schema.Number,
  methods: {
    quote: Method.implement(Shop.methods.quote)({
      state: Schema.String,
      calls: { price: Call.one(Price), wait: Call.one(Clock.methods.wait) },
      modes: { idle: Schema.Struct({ since: Schema.Number }), waiting: Clock.methods.wait },
      on: {
        start: ({ argument, request, enter }) => ({ state: argument, do: [
          request.price(argument),
          // @ts-expect-error a function request names no actor
          request.price(argument, Actor.idFor(Clock)(null)),
          request.wait(null, Actor.idFor(Clock)(null)),
          // @ts-expect-error a request to an actor's method names the actor
          request.wait(null),
          // @ts-expect-error the actor id must be a clock's
          request.wait(null, Actor.idFor(Other)(null)),
          enter("idle", { since: 0 }),
          enter("waiting", null, Actor.idFor(Clock)(null)),
          // @ts-expect-error a mode's argument is typed
          enter("idle", { since: "now" })
        ] }),
        received: ({ element, emit, succeed, fail }) => [
          emit("an element"),
          // @ts-expect-error quote yields strings
          emit(1),
          // @ts-expect-error quote receives "more"
          ...(element === "less" ? [] : []),
          succeed(3),
          // @ts-expect-error quote's result is a number
          succeed("three"),
          fail("sold out"),
          // @ts-expect-error quote's error is "sold out"
          fail("closed")
        ],
        response: {
          price: ({ response }) => (Exit.isSuccess(response) ? (response.value > 0 ? [] : []) : Exit.hasFails(response) ? (Option.getOrThrow(Exit.findErrorOption(response)) === "unknown" ? [] : []) : []),
          wait: ({ response }) => {
            if (!Exit.isSuccess(response)) {
              // the wait declares no error, so a failed outcome has no error
              const none: Option.Option<never> = Exit.findErrorOption(response)
              // @ts-expect-error ... and never a value
              const some: Option.Option<string> extends typeof none ? true : false = true
              void none, some
            }
            return []
          }
        }
      }
    }),
    count: ({ state, succeed }) => [succeed(state)],
    // @ts-expect-error note cannot fail: it declares no error
    note: ({ fail }) => [fail("x")]
  },
  // @ts-expect-error the constructor input is a number
  on: { start: ({ argument }) => ({ state: ((n: string) => n.length)(argument) }) }
})

// @ts-expect-error outputs are opaque: only the operations build them
export const forged: Out = { _tag: "End" }

const relay = Call.handled(Price, {
  uses: { caller: Fn.incoming(Shop.methods.quote) },
  on: { response: {} }
})
// @ts-expect-error a linked child needs `startWith`
export const noStart = Method.implement(Shop.methods.quote)({ calls: { price: Call.linked(Price) } })
// @ts-expect-error property 'provides' is missing: relay uses { caller }
export const unprovided = Method.implement(Shop.methods.quote)({ calls: { r: Call.linked(relay) }, startWith: { r: () => "tea" } })
export const linkedActor = Method.implement(Shop.methods.quote)({
  calls: { w: Call.linked(Clock.methods.wait) },
  // @ts-expect-error a linked request to an actor's method starts with { to, argument }
  startWith: { w: () => null }
})

// Ids: idFor is pure and typed by the constructor; create is a request.
const Counter = Actor.define("counter", { make: Schema.Struct({ start: Schema.Number }), methods: { next: { argument: Schema.Null, result: Schema.Number } } })
export const u = Actor.idFor(Counter)({ start: 1 })
// @ts-expect-error the constructor input is { start: number }
export const badIdFor = Actor.idFor(Counter)({ begin: 1 })
export const maker = Method.implement(Shop.methods.count)({
  calls: { make: Call.one(Actor.create(Counter)), next: Call.one(Counter.methods.next) },
  on: {
    start: ({ request }) => [
      request.make({ start: 0 }),
      // @ts-expect-error creating takes the constructor input
      request.make({ start: "0" })
    ],
    response: {
      make: ({ response, request }) => (Exit.isSuccess(response) ? [request.next(null, response.value)] : []),
      next: () => []
    }
  }
})

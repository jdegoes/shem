// Compile-time checks for the actor / function API. Each @ts-expect-error
// must fail to compile for the reason given; `npm test` builds this file.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"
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
  // @ts-expect-error the constructor input is a number
  init: (n: string) => n.length,
  methods: {
    quote: Child.invocation(Shop.methods.quote, {
      state: Schema.String,
      init: (item) => item,
      children: { price: Child.one(Price), wait: Child.one(Clock.methods.wait), mode: Child.modes({ idle: Schema.Struct({ since: Schema.Number }), waiting: Clock.methods.wait }) },
      on: {
        start: ({ state, call, enter }) => [
          call("price", state),
          // @ts-expect-error a function request names no actor
          call("price", state, Actor.upsert(Clock)(null)),
          call("wait", null, Actor.upsert(Clock)(null)),
          // @ts-expect-error a request to an actor's method names the actor
          call("wait", null),
          // @ts-expect-error the actor id must be a clock's
          call("wait", null, Actor.upsert(Other)(null)),
          enter("mode", "idle", { since: 0 }),
          enter("mode", "waiting", null, Actor.upsert(Clock)(null)),
          // @ts-expect-error a mode's argument is typed
          enter("mode", "idle", { since: "now" })
        ],
        received: ({ input, emit, succeed, fail }) => [
          emit("an element"),
          // @ts-expect-error quote yields strings
          emit(1),
          // @ts-expect-error quote receives "more"
          ...(input.value === "less" ? [] : []),
          succeed(3),
          // @ts-expect-error quote's result is a number
          succeed("three"),
          fail("sold out"),
          // @ts-expect-error quote's error is "sold out"
          fail("closed")
        ],
        done: {
          price: ({ input }) => (input.ok ? (input.result > 0 ? [] : []) : "error" in input ? (input.error === "unknown" ? [] : []) : []),
          wait: ({ input }) => {
            if (!input.ok) {
              // the wait declares no error, so a failed outcome's error is nothing
              const none: undefined = input.error
              // @ts-expect-error ... and never a value
              const some: string = input.error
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
  }
})

// @ts-expect-error outputs are opaque: only the operations build them
export const forged: Out = { _tag: "End" }

const relay = Child.request(Price, {
  uses: { caller: Fn.incoming(Shop.methods.quote) },
  on: { done: {} }
})
// @ts-expect-error a linked child needs `startWith`
export const noStart = Child.invocation(Shop.methods.quote, { children: { price: Child.linked(Price) } })
// @ts-expect-error property 'provides' is missing: relay uses { caller }
export const unprovided = Child.invocation(Shop.methods.quote, { children: { r: Child.linked(relay) }, startWith: { r: () => "tea" } })
export const linkedActor = Child.invocation(Shop.methods.quote, {
  children: { w: Child.linked(Clock.methods.wait) },
  // @ts-expect-error a linked request to an actor's method starts with { to, argument }
  startWith: { w: () => null }
})

// Ids: upsert is pure and typed by the constructor; create is a request.
const Counter = Actor.define("counter", { make: Schema.Struct({ start: Schema.Number }), methods: { next: { argument: Schema.Null, result: Schema.Number } } })
export const u = Actor.upsert(Counter)({ start: 1 })
// @ts-expect-error the constructor input is { start: number }
export const badUpsert = Actor.upsert(Counter)({ begin: 1 })
export const maker = Child.invocation(Shop.methods.count, {
  children: { make: Child.one(Actor.create(Counter)), next: Child.one(Counter.methods.next) },
  on: {
    start: ({ call }) => [
      call("make", { start: 0 }),
      // @ts-expect-error creating takes the constructor input
      call("make", { start: "0" })
    ],
    done: {
      make: ({ input, call }) => (input.ok ? [call("next", null, input.result)] : []),
      next: () => []
    }
  }
})

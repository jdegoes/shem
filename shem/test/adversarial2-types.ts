// Adversarial compile-time checks, pass 2: type-safety holes an adversarial
// read found (decision 184). Each expected error below names a wrong
// program that once compiled (were the hole back, tsc would report the
// directive unused). Type-only: every check is inside a function never
// called.
import { Effect, Layer, Schedule, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider, Call, Method } from "../src/shem/index.js"

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") })
const Clock = Actor.define("clock", { methods: { wait: { result: Schema.String } } })

// 1. A function implementation's retry schedule is not tied to the
//    function's error: one written for another error type is accepted, and
//    dies on the error it actually sees.
export const retryForeignError = () =>
  Fn.implement(Price)(() => Effect.fail("unknown item" as const), {
    // @ts-expect-error the schedule reads { status: number }; price fails with "unknown item"
    retry: Schedule.recurs(3).pipe(Schedule.tap(({ input }: Schedule.Metadata<number, { readonly status: number }>) => Effect.log(input.status.toFixed())))
  })

// 2. An invocation child given in `methods` may `use` what its actor never
//    `provides`: only `children` are checked, so `provided.shop` is undefined.
const Shop = Actor.define("shop", { methods: { quote: { result: Schema.Number } } })
declare const markup: Fn.Token<{ readonly markup: number }>
// @ts-expect-error quote's invocation uses { shop }, which the actor does not provide
export const unprovidedMethodUses = () => Actor.implement(Shop)({
  state: Schema.Struct({ markup: Schema.Number }),
  methods: { quote: Method.implement(Shop.methods.quote)({ uses: { shop: markup }, on: { start: ({ provided, succeed }) => [succeed(10 * provided.shop.markup)] } }) },
  on: { start: () => ({ state: { markup: 2 } }) }
})

// 3. A user function whose name starts with "shem." (or "create:") is taken
//    for a core capability (or a creation): it drops out of the actor's
//    needs, and host() never hands it its implementation either. (Since
//    decision 188 the check is in define's result: a reserved name gives no
//    function, so using it is the error.)
const Lookup = Fn.define("shem.lookup", { argument: Schema.String, result: Schema.Number })
const MakeThing = Fn.define("create:thing", { argument: Schema.String, result: Schema.Number })
export const reservedName = () => {
  // @ts-expect-error a user function may not take a reserved name (shem.: Shem's own; it would drop out of the requirements)
  const lookup: Fn.Fn<any> = Lookup
  // @ts-expect-error ... nor create: (a creation's)
  const makeThing: Fn.Fn<any> = MakeThing
  return [lookup, makeThing]
}

// 4. A `state` Schema without `init` is accepted, and the state is typed by
//    the Schema, but it starts as null.
const Tally = Actor.define("tally", { methods: { add: { result: Schema.Number } } })
// @ts-expect-error a state Schema needs on.start to give the first state (it would start as null, not { n: number })
export const stateWithoutInit = () => Actor.implement(Tally)({
  state: Schema.Struct({ n: Schema.Number }),
  methods: { add: ({ state, succeed }) => ({ state: { n: state.n + 1 }, do: [succeed(state.n + 1)] }) }
})
export const invocationStateWithoutInit = () => Method.implement(Tally.methods.add)({
  state: Schema.Struct({ n: Schema.Number }),
  // @ts-expect-error ... likewise for a method's machine: its on.start gives the first state
  on: { start: ({ succeed }) => [succeed(0)] }
})

// 5. request(id) with an id of unknown actor type (ActorId<string>: `self`,
//    or any id not built from a definition) offers every actor's method
//    slots, so a request typed for the clock is sent to this actor and lost
//    (no `done`, no defect). `call(child, argument, self)` rejects the same.
const Waiter = Actor.define("waiter2", { methods: { go: {} } })
export const untypedIdRouted = () => Actor.implement(Waiter)({
  calls: { w: Call.one(Clock.methods.wait) },
  methods: {
    // @ts-expect-error self is not a clock: request(self) should not offer the clock's wait
    go: ({ request, self }) => [request.w(undefined, self)]
  }
})

// 6. The function APIs take an actor's method as if it were a function:
//    implementing, calling and serving "clock.wait" without any clock.
export const methodAsFunction = () => {
  // @ts-expect-error Fn.implement takes a function, not an actor's method
  const impl = Fn.implement(Clock.methods.wait)(() => Effect.succeed("tock"))
  // @ts-expect-error Fn.client takes a function (a method is called through an actor's client)
  const call = Fn.client(Clock.methods.wait)
  // @ts-expect-error Http.handler serves a method through its actor's definition, not at /fn/wait
  const served = Http.handler(Clock.methods.wait)
  return [impl, call, served]
}

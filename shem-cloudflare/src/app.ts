/** The sample application served from Cloudflare: a counter, a desk that
 *  prices an item while racing a timer, a front actor calling the counter. */
import { Effect, Schema } from "effect"
import { Actor, Child, Fn, Timer } from "shem"

export const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number })
export const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length * 100))
export const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
export const counter = Actor.implement(Counter)({
  state: Schema.Number,
  init: ({ start }) => start,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
export const Desk = Actor.define("desk", { methods: { quote: { argument: { item: Schema.String, wait: Schema.Number }, result: Schema.String } } })
export const desk = Actor.implement(Desk)({
  methods: {
    quote: Child.invocation(Desk.methods.quote, {
      state: Schema.Struct({ item: Schema.String, wait: Schema.Number }),
      init: (a) => a,
      children: { price: Child.one(Price), timer: Child.one(Timer.Sleep), next: Child.one(Counter.methods.next) },
      on: {
        start: ({ state, client }) => [client(Price)({ item: state.item }), client(Timer.Sleep)({ millis: state.wait })],
        done: {
          price: ({ client }) => [client(Actor.upsert(Counter)({ start: 0 })).next()],
          next: ({ state, input, succeed }) => [succeed(input.ok ? `${state.item} #${input.result}` : "?")],
          timer: ({ succeed }) => [succeed("timed out")]
        }
      }
    })
  }
})

/** An alarm: waits on a core timer (the Durable Object's alarm). */
export const Alarm = Actor.define("alarm", { methods: { ring: { argument: { millis: Schema.Number }, result: Schema.String } } })
export const alarm = Actor.implement(Alarm)({
  methods: {
    ring: Child.invocation(Alarm.methods.ring, {
      state: Schema.Number,
      init: ({ millis }) => millis,
      children: { timer: Child.one(Timer.Sleep) },
      on: { start: ({ state, client }) => [client(Timer.Sleep)({ millis: state })], done: { timer: ({ succeed }) => [succeed("rang")] } }
    })
  }
})

/** A ticker: streams numbers to its caller (NDJSON over the Worker). */
export const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
export const ticker = Actor.implement(Ticker)({
  methods: {
    count: Child.invocation(Ticker.methods.count, {
      on: { start: ({ state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] }
    })
  }
})

/** Slow work, and a job that runs it and keeps the result (recovery). */
export const Work = Fn.define("work", { argument: { millis: Schema.Number }, result: Schema.String })
export const work = Fn.implement(Work)(({ millis }) => Effect.as(Effect.sleep(millis), "worked"))
export const Job = Actor.define("job", { methods: { run: { argument: { millis: Schema.Number }, result: Schema.String }, result: { result: Schema.String } } })
export const job = Actor.implement(Job)({
  state: Schema.String,
  init: () => "none",
  methods: {
    run: Child.invocation(Job.methods.run, {
      children: { work: Child.one(Work) },
      on: {
        start: ({ state, client }) => [client(Work)({ millis: state.millis })],
        done: { work: ({ input, succeed }) => [succeed(input.ok ? input.result : "failed")] }
      }
    }),
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { served: { run: ({ input }) => (input.ok ? { state: input.result } : undefined) } }
})

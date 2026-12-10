/** The sample application hosted on Cloudflare: a counter, a desk that
 *  prices an item while racing a timer, a front actor calling the counter. */
import { Effect, Schema, Exit } from "effect"
import { Actor, Fn, Timer, Call, Method } from "shem"

export const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number })
export const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length * 100))
export const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
export const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
export const Desk = Actor.define("desk", { methods: { quote: { argument: { item: Schema.String, wait: Schema.Number }, result: Schema.String } } })
export const desk = Actor.implement(Desk)({
  methods: {
    quote: Method.implement(Desk.methods.quote)({
      state: Schema.Struct({ item: Schema.String, wait: Schema.Number }),
      calls: { price: Call.one(Price), timer: Call.one(Timer.Sleep), next: Call.one(Counter.methods.next) },
      on: {
        start: ({ argument, request }) => { const state = ((a) => a)(argument); return { state, do: [request.price({ item: state.item }), request.timer({ millis: state.wait })] } },
        response: {
          price: ({ request }) => [request.next(undefined, Actor.idFor(Counter)({ start: 0 }))],
          next: ({ state, response, succeed }) => [succeed(Exit.isSuccess(response) ? `${state.item} #${response.value}` : "?")],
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
    ring: Method.implement(Alarm.methods.ring)({
      state: Schema.Number,
      calls: { timer: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => { const state = (({ millis }) => millis)(argument); return { state, do: [request.timer({ millis: state })] } }, response: { timer: ({ succeed }) => [succeed("rang")] } }
    })
  }
})

/** A ticker: streams numbers to its caller (NDJSON over the Worker). */
export const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
export const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({
      on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] }
    })
  }
})

/** Slow work, and a job that runs it and keeps the result (recovery). */
export const Work = Fn.define("work", { argument: { millis: Schema.Number }, result: Schema.String })
export const work = Fn.implement(Work)(({ millis }) => Effect.as(Effect.sleep(millis), "worked"))
export const Job = Actor.define("job", { methods: { run: { argument: { millis: Schema.Number }, result: Schema.String }, result: { result: Schema.String } } })
export const job = Actor.implement(Job)({
  state: Schema.String,
  methods: {
    run: Method.implement(Job.methods.run)({
      calls: { work: Call.one(Work) },
      on: {
        start: ({ argument: state, request }) => [request.work({ millis: state.millis })],
        response: { work: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    }),
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: "none" }), ended: { run: ({ outcome }) => (Exit.isSuccess(outcome) ? { state: outcome.value } : undefined) } }
})

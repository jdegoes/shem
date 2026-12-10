/** A sample Shem application, hosted on Effect Cluster runners: a counter,
 *  a desk that prices an item while racing a timer, a front actor calling
 *  the counter (actor to actor), timers, streams, a self-call, an actor
 *  driving itself until stopped, tied timers, a function that
 *  receives, and two actors the end-to-end test kills a runner under (a
 *  long function call, and pending timers). */
import { Cause, Effect, Schema, Exit } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { Actor, Fn, Timer, Call, Method } from "shem"

/** A function: run in a `ShemFn` entity, on whichever runner the cluster places it. */
export const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number })
export const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length * 100))

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, add: { argument: { by: Schema.Number }, result: Schema.Number }, value: { result: Schema.Number } }
})
export const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    value: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})

/** A desk: prices an item (a function call) while racing a timer. */
export const Desk = Actor.define("desk", { methods: { quote: { argument: { item: Schema.String, waitMillis: Schema.Number }, result: Schema.String } } })
export const desk = Actor.implement(Desk)({
  methods: {
    quote: Method.implement(Desk.methods.quote)({
      state: Schema.Struct({ item: Schema.String, waitMillis: Schema.Number }),
      calls: { price: Call.one(Price), timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = ((a) => a)(argument); return { state, do: [request.price({ item: state.item }), request.timer({ millis: state.waitMillis })] } },
        response: {
          price: ({ state, response, succeed }) => [succeed(Exit.isSuccess(response) ? `${state.item}: ${response.value}` : "no price")],
          timer: ({ succeed }) => [succeed("timed out")]
        }
      }
    })
  }
})

/** A front actor: calls a counter (actor to actor, perhaps on another runner). */
export const Front = Actor.define("front", { methods: { bump: { argument: { start: Schema.Number }, result: Schema.Number } } })
export const front = Actor.implement(Front)({
  methods: {
    bump: Method.implement(Front.methods.bump)({
      state: Schema.Number,
      calls: { next: Call.one(Counter.methods.next) },
      on: {
        start: ({ argument, request }) => { const state = (({ start }) => start)(argument); return { state, do: [request.next(undefined, Actor.idFor(Counter)({ start: state }))] } },
        response: { next: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})

/** An alarm: waits on a core timer (a persisted `DeliverLater`). */
export const Alarm = Actor.define("alarm", { methods: { ring: { argument: { millis: Schema.Number }, result: Schema.String } } })
export const alarm = Actor.implement(Alarm)({
  methods: {
    ring: Method.implement(Alarm.methods.ring)({
      state: Schema.Number,
      calls: { timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = (({ millis }) => millis)(argument); return { state, do: [request.timer({ millis: state })] } },
        response: { timer: ({ succeed }) => [succeed("rang")] }
      }
    })
  }
})

/** A ticker: streams 1..to to its caller, `gap` milliseconds apart (each element reaches the caller as yielded). */
export const Ticker = Actor.define("ticker", {
  methods: { count: { argument: { to: Schema.Number, gap: Schema.Number }, yields: Schema.Number, result: Schema.String } }
})
export const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({
      state: Schema.Struct({ to: Schema.Number, gap: Schema.Number, n: Schema.Number }),
      calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, emit, request, succeed }) => { const state = (({ to, gap }) => ({ to, gap, n: 0 }))(argument); const r = (state.gap <= 0
          ? [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")]
          : state.to < 1 ? [succeed("done")] : { state: { ...state, n: 1 }, do: [emit(1), request.t({ millis: state.gap })] }) as any; return r === undefined ? { state } : Array.isArray(r) ? { state, do: r } : r },
        response: {
          t: ({ state, emit, request, succeed }) => state.n >= state.to ? [succeed("done")]
            : { state: { ...state, n: state.n + 1 }, do: [emit(state.n + 1), request.t({ millis: state.gap })] }
        }
      }
    })
  }
})

/** A function that receives: uppercases each word it is sent, until ".", and answers how many it heard. */
export const Upper = Fn.define("upper", { receives: Schema.String, yields: Schema.String, result: Schema.Number })
export const upper = Fn.implement(Upper)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  let heard = 0
  return Effect.flatMap(Effect.orDie(input), (word) => word === "." ? Cause.done(heard) : Effect.sync(() => { heard++; return word.toUpperCase() }))
})) as never)
/** A shouter: sends its words to `upper` once the call is open (the elements reach the call wherever it runs). */
export const Shouter = Actor.define("shouter", { methods: { shout: { argument: { words: Schema.Array(Schema.String) }, result: Schema.String } } })
const words = {} as Fn.Token<ReadonlyArray<string>>
export const shouter = Actor.implement(Shouter)({
  methods: {
    shout: Method.implement(Shouter.methods.shout)({
      state: Schema.Struct({ words: Schema.Array(Schema.String), heard: Schema.Array(Schema.String) }),
      provides: ({ state }) => ({ words: state.words }),
      calls: {
        up: Call.one(Call.handled(Upper, {
          uses: { words },
          emit: Schema.String,
          on: {
            start: ({ provided, callee, send }) => [...provided.words.map((w) => send(callee, w)), send(callee, ".")],
            received: ({ element, emit }) => [emit(element)]
          }
        }))
      },
      on: {
        start: ({ argument, request }) => ({ state: { words: argument.words, heard: [] }, do: [request.up()] }),
        emitted: { up: ({ state, element }) => ({ state: { ...state, heard: [...state.heard, element] } }) },
        response: { up: ({ state, succeed }) => [succeed(state.heard.join(" "))] }
      }
    })
  }
})

/** An invocation calling a method on its own actor. */
export const Selfy = Actor.define("selfy", { make: { run: Schema.Number }, methods: { go: { result: Schema.Number }, inner: { result: Schema.Number } } })
export const selfy = Actor.implement(Selfy)({
  methods: {
    inner: ({ succeed }) => [succeed(7)],
    go: Method.implement(Selfy.methods.go)({
      calls: { in: Call.one(Selfy.methods.inner) },
      on: { start: ({ request, self }) => [request.in(undefined, self)], response: { in: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})

/** An actor driving itself (each kick triggers the next) until stopped or at its cap: a stop sent meanwhile lands. */
export const Spin = Actor.define("spin", { make: { run: Schema.Number, cap: Schema.Number }, methods: { kick: {}, stop: {}, count: { result: Schema.Number } } })
export const spin = Actor.implement(Spin)({
  state: Schema.Struct({ n: Schema.Number, cap: Schema.Number, stopped: Schema.Boolean }),
  methods: {
    kick: ({ state, request, self, succeed, trigger }) => state.stopped || state.n >= state.cap ? [succeed()] : ({ state: { ...state, n: state.n + 1 }, do: [succeed(), trigger(self).kick()] }),
    stop: ({ state, succeed }) => ({ state: { ...state, stopped: true }, do: [succeed()] }),
    count: ({ state, succeed }) => [succeed(state.n)]
  },
  on: { start: ({ argument: { cap } }) => ({ state: { n: 0, cap, stopped: false } }) }
})

/** Three sleeps: the longer one set first, then two tied: each ends once (in any order, decision 293). */
export const Trio = Actor.define("trio", { make: { run: Schema.Number }, methods: { order: { result: Schema.String } } })
export const trio = Actor.implement(Trio)({
  methods: {
    order: Method.implement(Trio.methods.order)({
      state: Schema.String,
      calls: { long: Call.one(Timer.Sleep), b: Call.one(Timer.Sleep), c: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = (() => "")(); return { state, do: [request.long({ millis: 1001 }), request.b({ millis: 1000 }), request.c({ millis: 1000 })] } },
        response: {
          long: ({ state, succeed }) => state.length === 2 ? [succeed(`${state}L`)] : { state: `${state}L` },
          b: ({ state, succeed }) => state.length === 2 ? [succeed(`${state}b`)] : { state: `${state}b` },
          c: ({ state, succeed }) => state.length === 2 ? [succeed(`${state}c`)] : { state: `${state}c` }
        }
      }
    })
  }
})

/** Slow work: a long function call (the failover test kills a runner while it runs). */
export const Work = Fn.define("work", { argument: { millis: Schema.Number }, result: Schema.String })
// (it logs its start and end: the end-to-end test reads the runners' logs to see a call cut off and run again)
export const work = Fn.implement(Work)(({ millis }) => Effect.logInfo("work started").pipe(
  Effect.andThen(Effect.sleep(millis)), Effect.andThen(Effect.logInfo("work done")), Effect.as("worked")))
/** A job: runs the work and keeps its result. */
export const Job = Actor.define("job", { make: { run: Schema.Number }, methods: { run: { argument: { millis: Schema.Number }, result: Schema.String }, result: { result: Schema.String } } })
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

/** A keeper: `arm` sets a timer and answers at once; each timer that fires counts (the failover test checks that a
 *  timer pending on a runner that ends fires once, on another runner). */
export const Keeper = Actor.define("keeper", {
  make: { run: Schema.Number },
  methods: { arm: { argument: { millis: Schema.Number } }, fired: { result: Schema.Number } }
})
export const keeper = Actor.implement(Keeper)({
  state: Schema.Struct({ armed: Schema.Number, fired: Schema.Number }),
  calls: { t: Call.many(Timer.Sleep) },
  on: { start: () => ({ state: { armed: 0, fired: 0 } }), response: { t: ({ state }) => ({ state: { ...state, fired: state.fired + 1 } }) } },
  methods: {
    arm: ({ state, argument, request, succeed }) => ({ state: { ...state, armed: state.armed + 1 }, do: [request.t({ millis: argument.millis }, { key: String(state.armed) }), succeed()] }),
    fired: ({ state, succeed }) => [succeed(state.fired)]
  }
})

/** Every actor of the application, and its functions (each runner hosts them all). */
export const actors = [counter, desk, front, alarm, ticker, shouter, selfy, spin, trio, job, keeper] as const

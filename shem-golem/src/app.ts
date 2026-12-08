/** A sample Shem application, served from Golem: a counter, a desk that
 *  prices an item while racing a timer, and a front actor that calls the
 *  counter (actor to actor). */
import { Cause, Duration, Effect, Schema } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { Retry } from "@golemcloud/effect-golem"
import { Actor, Budget, Child, Fn, Timer } from "shem"
import type {} from "./shem-golem.js" // its `meta.golem` declarations

/** Golem retries the price's transient failures as its definition says. */
export const Price = Fn.define("price", {
  description: "Price an item", argument: { item: Schema.String }, result: Schema.Number,
  meta: { golem: { retry: Retry.NamedPolicy.named("price-transient", Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3)).priority(10) } }
})
/** A price, when the definition's retry policy is in force (else -1: the e2e check sees it). */
export const price = Fn.implement(Price)(({ item }) => Effect.map(
  Effect.orDie(Retry.getPolicyByName("price-transient")),
  (active) => active ? item.length * 100 : -1))

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, add: { argument: { by: Schema.Number }, result: Schema.Number } }
})
export const counter = Actor.implement(Counter)({
  state: Schema.Number,
  init: ({ start }) => start,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] })
  }
})

export const Desk = Actor.define("desk", { methods: { quote: { argument: { item: Schema.String, waitMillis: Schema.Number }, result: Schema.String } } })
export const desk = Actor.implement(Desk)({
  methods: {
    quote: Child.invocation(Desk.methods.quote, {
      state: Schema.String,
      init: ({ item }) => item,
      children: { price: Child.one(Price), timer: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, client, input }) => [client(Price)({ item: state }), client(Timer.Sleep)({ millis: 50 })],
        done: {
          price: ({ state, input, succeed }) => [succeed(input.ok ? `${state}: ${input.result}` : "no price")],
          timer: ({ succeed }) => [succeed("timed out")]
        }
      }
    })
  }
})

export const Front = Actor.define("front", { methods: { bump: { result: Schema.Number } } })
export const front = Actor.implement(Front)({
  methods: {
    bump: Child.invocation(Front.methods.bump, {
      children: { next: Child.one(Counter.methods.next) },
      on: {
        start: ({ client }) => [client(Actor.upsert(Counter)({ start: 10 })).next()],
        done: { next: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)] }
      }
    })
  }
})

/** A race against a timeout: the short sleep wins, and the long one is interrupted (a timer, not a call: its
 *  interruption sends nothing, decision 235). */
export const Racer = Actor.define("racer", { make: { run: Schema.Number }, methods: { race: { result: Schema.String } } })
export const racer = Actor.implement(Racer)({
  methods: {
    race: Child.invocation(Racer.methods.race, {
      children: { long: Child.one(Timer.Sleep), short: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("long", { millis: 60000 }), call("short", { millis: 10 })],
        done: { short: ({ succeed }) => [succeed("won")], long: ({ succeed }) => [succeed("lost")] }
      }
    })
  }
})
/** Two sleeps of one time, set in one turn: they end in the order set (decision 235). */
export const Pairtwo = Actor.define("pairtwo", { make: { run: Schema.Number }, methods: { order: { result: Schema.String } } })
export const pairtwo = Actor.implement(Pairtwo)({
  methods: {
    order: Child.invocation(Pairtwo.methods.order, {
      state: Schema.String,
      init: () => "",
      children: { a: Child.one(Timer.Sleep), b: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("a", { millis: 300 }), call("b", { millis: 300 })],
        done: {
          a: ({ state, succeed }) => state.length === 1 ? [succeed(`${state}a`)] : { state: `${state}a` },
          b: ({ state, succeed }) => state.length === 1 ? [succeed(`${state}b`)] : { state: `${state}b` }
        }
      }
    })
  }
})
/** An alarm: waits on a core timer (a scheduled delivery on Golem). */
export const Alarm = Actor.define("alarm", { methods: { ring: { argument: { millis: Schema.Number }, result: Schema.String } } })
export const alarm = Actor.implement(Alarm)({
  methods: {
    ring: Child.invocation(Alarm.methods.ring, {
      state: Schema.Number,
      init: ({ millis }) => millis,
      children: { timer: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, client }) => [client(Timer.Sleep)({ millis: state })],
        done: { timer: ({ succeed }) => [succeed("rang")] }
      }
    })
  }
})

/** A ticker: streams numbers to its caller (collected in the call's inbox). */
export const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
export const ticker = Actor.implement(Ticker)({
  methods: {
    count: Child.invocation(Ticker.methods.count, {
      on: { start: ({ state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] }
    })
  }
})

/** A charge against the `credits` budget (a Golem quota resource). */
export const Charge = Fn.define("charge", { argument: { amount: Schema.Number }, result: Schema.String, error: Schema.Literal("over budget") })
export const charge = Fn.implement(Charge)(({ amount }) => Effect.gen(function* () {
  const budget = yield* Budget.Budget
  yield* Effect.mapError(budget.spend("credits", amount), () => "over budget" as const)
  return `charged ${amount}`
}))
/** A meter: charges through the function, answering its outcome. */
export const Meter = Actor.define("meter", { methods: { charge: { argument: { amount: Schema.Number }, result: Schema.String } } })
export const meter = Actor.implement(Meter)({
  methods: {
    charge: Child.invocation(Meter.methods.charge, {
      children: { charge: Child.one(Charge) },
      on: {
        start: ({ state, client }) => [client(Charge)({ amount: state.amount })],
        done: { charge: ({ input, succeed }) => [succeed(input.ok ? input.result : input.interrupted ? "interrupted" : input.error)] }
      }
    })
  }
})

/** A streaming function that receives: uppercases each word it is sent,
 *  until ".", and answers how many it heard. */
export const Upper = Fn.define("upper", { receives: Schema.String, yields: Schema.String, result: Schema.Number })
export const upper = Fn.implement(Upper)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  let heard = 0
  return Effect.flatMap(Effect.orDie(input), (word) => word === "." ? Cause.done(heard) : Effect.sync(() => { heard++; return word.toUpperCase() }))
})) as never)
/** A shouter: its request to `upper` sends the words once open (reading
 *  them from the shouter's scope) and passes each answer up. */
export const Shouter = Actor.define("shouter", { methods: { shout: { argument: { words: Schema.Array(Schema.String) }, result: Schema.String } } })
const words = {} as Fn.Token<ReadonlyArray<string>>
export const shouter = Actor.implement(Shouter)({
  methods: {
    shout: Child.invocation(Shouter.methods.shout, {
      state: Schema.Struct({ words: Schema.Array(Schema.String), heard: Schema.Array(Schema.String) }),
      init: ({ words }) => ({ words, heard: [] }),
      provides: ({ state }) => ({ words: state.words }),
      children: {
        up: Child.one(Child.request(Upper, {
          uses: { words },
          emit: Schema.String,
          on: {
            start: ({ scope, callee, send }) => [...scope.words.map((w) => send(callee, w)), send(callee, ".")],
            received: ({ input, emit }) => [emit(input.value)]
          }
        }))
      },
      on: {
        start: ({ client }) => [client(Upper)()],
        yielded: { up: ({ state, input }) => ({ state: { ...state, heard: [...state.heard, input.value] } }) },
        done: { up: ({ state, succeed }) => [succeed(state.heard.join(" "))] }
      }
    })
  }
})

// Decision 236: Shem's own requests (a creation) removed or crashed send nothing; tied timers keep due order.
/** A worker some actor creates. */
export const PWorker = Actor.define("pworker", { make: { n: Schema.Number }, methods: { ping: { result: Schema.Number } } })
export const pworker = Actor.implement(PWorker)({ state: Schema.Number, init: ({ n }) => n, methods: { ping: ({ state, succeed }) => [succeed(state)] } })
/** An invocation whose linked creation is removed in its opening turn (the invocation ends at its start). */
export const PMaker = Actor.define("pmaker", { make: { run: Schema.Number }, methods: { go: { result: Schema.String }, count: { result: Schema.Number } } })
export const pmaker = Actor.implement(PMaker)({
  state: Schema.Number,
  init: () => 0,
  methods: {
    go: Child.invocation(PMaker.methods.go, {
      children: { w: Child.linked(Actor.create(PWorker)) },
      startWith: { w: () => ({ n: 1 }) },
      on: { start: ({ succeed }) => [succeed("done")] }
    }),
    count: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
  }
})
/** Three sleeps: the longer one set first, then two tied: they end b, c, then long (by due time, then order set). */
export const PTrio = Actor.define("ptrio", { make: { run: Schema.Number }, methods: { order: { result: Schema.String } } })
export const ptrio = Actor.implement(PTrio)({
  methods: {
    order: Child.invocation(PTrio.methods.order, {
      state: Schema.String,
      init: () => "",
      children: { long: Child.one(Timer.Sleep), b: Child.one(Timer.Sleep), c: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("long", { millis: 1001 }), call("b", { millis: 1000 }), call("c", { millis: 1000 })],
        done: {
          long: ({ state, succeed }) => state.length === 2 ? [succeed(`${state}L`)] : { state: `${state}L` },
          b: ({ state, succeed }) => state.length === 2 ? [succeed(`${state}b`)] : { state: `${state}b` },
          c: ({ state, succeed }) => state.length === 2 ? [succeed(`${state}c`)] : { state: `${state}c` }
        }
      }
    })
  }
})
/** An invocation whose start crashes while its linked creation opens (a defect: the call ends interrupted). */
export const PCrash = Actor.define("pcrash", { make: { run: Schema.Number }, methods: { go: { result: Schema.String }, count: { result: Schema.Number } } })
export const pcrash = Actor.implement(PCrash)({
  state: Schema.Number,
  init: () => 0,
  methods: {
    go: Child.invocation(PCrash.methods.go, {
      children: { w: Child.linked(Actor.create(PWorker)) },
      startWith: { w: () => ({ n: 2 }) },
      on: { start: (): never => { throw new Error("a handler bug") } }
    }),
    count: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
  }
})

/** An alarm keyed per run (decision 243): a fractional sleep ends, and the agent goes on. */
export const AlarmRun = Actor.define("alarmrun", { make: { run: Schema.Number }, methods: { ring: { argument: { millis: Schema.Number }, result: Schema.String } } })
export const alarmrun = Actor.implement(AlarmRun)({
  methods: {
    ring: Child.invocation(AlarmRun.methods.ring, {
      state: Schema.Number,
      init: ({ millis }) => millis,
      children: { timer: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, client }) => [client(Timer.Sleep)({ millis: state })],
        done: { timer: ({ succeed }) => [succeed("rang")] }
      }
    })
  }
})

/** A timer set in an earlier step and N ties set in a later step all end, in any order (decision 293 keeps no order between timers). */
export const Xorder = Actor.define("xorder", { make: { run: Schema.Number }, methods: { order: { argument: { n: Schema.Number, x: Schema.Number, t: Schema.Number }, result: Schema.String }, pong: {} } })
export const xorder = Actor.implement(Xorder)({
  methods: {
    pong: ({ state }) => ({ state }),
    order: Child.invocation(Xorder.methods.order, {
      state: Schema.Struct({ n: Schema.Number, x: Schema.Number, t: Schema.Number, done: Schema.Number, xdone: Schema.Boolean }),
      init: ({ n, x, t }) => ({ n, x, t, done: 0, xdone: false }),
      children: { x: Child.one(Timer.Sleep), kick: Child.one(Xorder.methods.pong), ties: Child.many(Timer.Sleep) },
      on: {
        start: ({ state, call, self }) => [call("x", { millis: state.x }), call("kick", undefined, Actor.upsert(Xorder)({ run: -Math.abs(Number(JSON.parse(self.key.slice(7)).run)) }))],
        done: {
          kick: ({ state, call }) => Array.from({ length: state.n }, (_, i) => call("ties", { millis: state.t }, { key: String(i) })),
          ties: ({ state, succeed }) => state.done + 1 === state.n && state.xdone
            ? [succeed(`x and ${state.n} ties ended`)]
            : { state: { ...state, done: state.done + 1 } },
          x: ({ state, succeed }) => state.done === state.n
            ? [succeed(`x and ${state.n} ties ended`)]
            : { state: { ...state, xdone: true } }
        }
      }
    })
  }
})
/** An invocation calling a method on its own actor: the wires to itself stay in its agent (decision 245). */
export const Selfy = Actor.define("selfy", { make: { run: Schema.Number }, methods: { go: { result: Schema.Number }, inner: { result: Schema.Number } } })
export const selfy = Actor.implement(Selfy)({
  methods: {
    inner: ({ succeed }) => [succeed(7)],
    go: Child.invocation(Selfy.methods.go, {
      children: { in: Child.one(Selfy.methods.inner) },
      on: { start: ({ call, self }) => [call("in", undefined, self)], done: { in: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)] } }
    })
  }
})
/** An actor driving itself (each kick triggers the next) until stopped or at its cap: a stop sent meanwhile lands
 *  (decision 246). */
export const Spin = Actor.define("spin", { make: { run: Schema.Number, cap: Schema.Number }, methods: { kick: {}, stop: {}, count: { result: Schema.Number } } })
export const spin = Actor.implement(Spin)({
  state: Schema.Struct({ n: Schema.Number, cap: Schema.Number, stopped: Schema.Boolean }),
  init: ({ cap }) => ({ n: 0, cap, stopped: false }),
  methods: {
    kick: ({ state, client, self, succeed }) => state.stopped || state.n >= state.cap ? [succeed()] : ({ state: { ...state, n: state.n + 1 }, do: [succeed(), client(self).kick().forget()] }),
    stop: ({ state, succeed }) => ({ state: { ...state, stopped: true }, do: [succeed()] }),
    count: ({ state, succeed }) => [succeed(state.n)]
  }
})
/** An argument whose values include null and void: left out (no body), it arrives as undefined, not null
 *  (decision 257). */
export const Voidarg = Actor.define("voidarg", { make: { run: Schema.Number }, methods: { nv: { argument: Schema.Union([Schema.Null, Schema.Void]), result: Schema.String } } })
export const voidarg = Actor.implement(Voidarg)({ methods: { nv: ({ argument, succeed }) => [succeed(argument === undefined ? "undefined" : JSON.stringify(argument))] } })
/** A request to an actor whose key is too long for a Golem agent id (its agent is keyed by the key's hash): it is
 *  answered, and its caller goes on working (adversarial pass 83: the caller's agent trapped for good). */
export const Target83 = Actor.define("target83", { make: { name: Schema.String }, methods: { ping: { result: Schema.String } } })
export const target83 = Actor.implement(Target83)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })
export const Caller83 = Actor.define("caller83", { make: { run: Schema.Number }, methods: { go: { argument: { len: Schema.Number }, result: Schema.String }, alive: { result: Schema.String } } })
export const caller83 = Actor.implement(Caller83)({
  methods: {
    alive: ({ succeed }) => [succeed("alive")],
    go: Child.invocation(Caller83.methods.go, {
      state: Schema.Number, init: ({ len }) => len,
      children: { t: Child.one(Target83.methods.ping) },
      on: {
        start: ({ state, call }) => [call("t", undefined, Actor.upsert(Target83)({ name: "n".repeat(state) }))],
        done: { t: ({ input, succeed }) => [succeed(input.ok ? input.result : "failed")] }
      }
    })
  }
})

/** A one-turn method's `park()` (decision 348), and server-side interception
 *  built on it (decision 349): `go` calls its own `wait`, which parks, and
 *  `open`, which ends it; `quote` runs between `before` and `after`
 *  functions hosted as worker agents. */
export const Gate = Actor.define("gate", {
  make: { run: Schema.Number },
  methods: {
    quote: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") },
    wait: { result: Schema.String },
    open: { result: Schema.Number },
    go: { result: Schema.String }
  }
})
export const GateCheck = Actor.before(Gate, "quote", "gate.quote.check")
export const GateShow = Actor.after(Gate, "quote", "gate.quote.show")
export const gateCheck = Fn.implement(GateCheck)(({ item }) => item.trim() === "secret" ? Effect.fail("unknown item" as const) : Effect.succeed({ item: item.trim() }))
export const gateShow = Fn.implement(GateShow)((o) => Effect.succeed(o.ok ? o.result * 10 : 0))
const gateInner = Actor.implement(Gate)({
  methods: {
    quote: ({ argument, succeed, fail }) => [argument.item === "tea" ? succeed(3) : fail("unknown item")],
    wait: ({ park }) => [park()],
    open: ({ serving, succeedFor, succeed }) => [...Object.values(serving.wait).map((h) => succeedFor(h, "opened")), succeed(Object.keys(serving.wait).length)],
    go: Child.invocation(Gate.methods.go, {
      children: { w: Child.one(Gate.methods.wait), o: Child.one(Gate.methods.open) },
      on: {
        start: ({ call, self }) => [call("w", undefined, self), call("o", undefined, self)],
        done: { w: ({ input, succeed }) => [succeed(input.ok ? input.result : "failed")], o: () => [] }
      }
    })
  }
})
export const gate = Actor.intercept(Gate, { quote: { before: GateCheck, after: GateShow } })(gateInner)

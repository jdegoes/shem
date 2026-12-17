/** A sample Shem application, hosted on Golem: a counter, a desk that
 *  prices an item while racing a timer, and a front actor that calls the
 *  counter (actor to actor). */
import { Cause, Context, Duration, Effect, Fiber, Layer, Queue, Schema, Scope, Exit, Option } from "effect"
import * as Ch from "effect/Channel"
import * as Pull from "effect/Pull"
import { defineAgent, method, Retry } from "@golemcloud/effect-golem"
import { Actor, Budget, Fn, Idempotency, Invocation, ShemProvider, Timer, Call, Method } from "shem"
import type {} from "./shem-golem.js" // its `meta.golem` declarations
import { Region } from "../other/src/region.js"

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
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] })
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})

export const Desk = Actor.define("desk", { methods: { quote: { argument: { item: Schema.String, waitMillis: Schema.Number }, result: Schema.String } } })
export const desk = Actor.implement(Desk)({
  methods: {
    quote: Method.implement(Desk.methods.quote)({
      state: Schema.String,
      calls: { price: Call.one(Price), timer: Call.one(Timer.Sleep) },
      on: {
        // (the price raced against a timeout of `waitMillis`; a fixed 50 ms timer used to lose to Golem's scheduler, which
        // ran it a second or two late, and now beats a function worker agent made for the call)
        start: ({ argument, request }) => ({ state: argument.item, do: [request.price({ item: argument.item }), request.timer({ millis: argument.waitMillis })] }),
        response: {
          price: ({ state, response, succeed }) => [succeed(Exit.isSuccess(response) ? `${state}: ${response.value}` : "no price")],
          timer: ({ succeed }) => [succeed("timed out")]
        }
      }
    })
  }
})

export const Front = Actor.define("front", { methods: { bump: { result: Schema.Number } } })
export const front = Actor.implement(Front)({
  methods: {
    bump: Method.implement(Front.methods.bump)({
      calls: { next: Call.one(Counter.methods.next) },
      on: {
        start: ({ request }) => [request.next(undefined, Actor.idFor(Counter)({ start: 10 }))],
        response: { next: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})

/** A race against a timeout: the short sleep wins, and the long one is interrupted (a timer, not a call: its
 *  interruption sends nothing, decision 235). */
export const Racer = Actor.define("racer", { make: { run: Schema.Number }, methods: { race: { result: Schema.String } } })
export const racer = Actor.implement(Racer)({
  methods: {
    race: Method.implement(Racer.methods.race)({
      calls: { long: Call.one(Timer.Sleep), short: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.long({ millis: 60000 }), request.short({ millis: 10 })],
        response: { short: ({ succeed }) => [succeed("won")], long: ({ succeed }) => [succeed("lost")] }
      }
    })
  }
})
/** Two sleeps of one time, set in one turn: they end in the order set (decision 235). */
export const Pairtwo = Actor.define("pairtwo", { make: { run: Schema.Number }, methods: { order: { result: Schema.String } } })
export const pairtwo = Actor.implement(Pairtwo)({
  methods: {
    order: Method.implement(Pairtwo.methods.order)({
      state: Schema.String,
      calls: { a: Call.one(Timer.Sleep), b: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => ({ state: "", do: [request.a({ millis: 300 }), request.b({ millis: 300 })] }),
        response: {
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
    ring: Method.implement(Alarm.methods.ring)({
      state: Schema.Number,
      calls: { timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.millis, do: [request.timer({ millis: argument.millis })] }),
        response: { timer: ({ succeed }) => [succeed("rang")] }
      }
    })
  }
})

/** A ticker: streams numbers to its caller (collected in the call's inbox). */
export const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
export const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({
      on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] }
    })
  }
})

/** A function that ticks, as the ticker does: streams 1..to, then "done" (router-fn-stream-late-element). */
export const FnTick = Fn.define("fntick", { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String })
export const fnTick = Fn.implement(FnTick)(({ to }) => Ch.fromTransform(() => Effect.sync(() => {
  let i = 0
  return Effect.suspend(() => i >= to ? Cause.done("done") : Effect.succeed(++i))
})) as never)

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
    charge: Method.implement(Meter.methods.charge)({
      calls: { charge: Call.one(Charge) },
      on: {
        start: ({ argument: state, request }) => [request.charge({ amount: state.amount })],
        response: { charge: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : Exit.hasInterrupts(response) ? "interrupted" : Option.getOrThrow(Exit.findErrorOption(response)))] }
      }
    })
  }
})

/** A streaming function that receives: uppercases each word it is sent,
 *  until ".", and answers how many it heard. */
export const Upper = Fn.define("upper", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
export const upper = Fn.implement(Upper)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  let heard = 0
  return Effect.flatMap(Effect.orDie(input), (word) => word === "." ? Cause.done(heard) : Effect.sync(() => { heard++; return word.toUpperCase() }))
})) as never)
/** A shouter: its request to `upper` sends the words once open (reading
 *  them from what the shouter provides) and passes each answer up. */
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

// Decision 236: Shem's own requests (a creation) removed or crashed send nothing; tied timers keep due order.
/** A worker some actor creates. */
export const PWorker = Actor.define("pworker", { make: { n: Schema.Number }, methods: { ping: { result: Schema.Number } } })
export const pworker = Actor.implement(PWorker)({ state: Schema.Number, methods: { ping: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { n } }) => ({ state: n }) } })
/** An invocation whose linked creation is removed in its opening turn (the invocation ends at its start). */
export const PMaker = Actor.define("pmaker", { make: { run: Schema.Number }, methods: { go: { result: Schema.String }, count: { result: Schema.Number } } })
export const pmaker = Actor.implement(PMaker)({
  state: Schema.Number,
  methods: {
    go: Method.implement(PMaker.methods.go)({
      calls: { w: Call.linked(Actor.create(PWorker)) },
      startWith: { w: () => ({ n: 1 }) },
      on: { start: ({ succeed }) => [succeed("done")] }
    }),
    count: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
  },
  on: { start: () => ({ state: 0 }) }
})
/** Three sleeps: the longer one set first, then two tied: they end b, c, then long (by due time, then order set). */
export const PTrio = Actor.define("ptrio", { make: { run: Schema.Number }, methods: { order: { result: Schema.String } } })
export const ptrio = Actor.implement(PTrio)({
  methods: {
    order: Method.implement(PTrio.methods.order)({
      state: Schema.String,
      calls: { long: Call.one(Timer.Sleep), b: Call.one(Timer.Sleep), c: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => ({ state: "", do: [request.long({ millis: 1001 }), request.b({ millis: 1000 }), request.c({ millis: 1000 })] }),
        response: {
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
  methods: {
    go: Method.implement(PCrash.methods.go)({
      calls: { w: Call.linked(Actor.create(PWorker)) },
      startWith: { w: () => ({ n: 2 }) },
      on: { start: (): never => { throw new Error("a handler bug") } }
    }),
    count: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
  },
  on: { start: () => ({ state: 0 }) }
})

/** An alarm keyed per run (decision 243): a fractional sleep ends, and the agent goes on. */
export const AlarmRun = Actor.define("alarmrun", { make: { run: Schema.Number }, methods: { ring: { argument: { millis: Schema.Number }, result: Schema.String } } })
export const alarmrun = Actor.implement(AlarmRun)({
  methods: {
    ring: Method.implement(AlarmRun.methods.ring)({
      state: Schema.Number,
      calls: { timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.millis, do: [request.timer({ millis: argument.millis })] }),
        response: { timer: ({ succeed }) => [succeed("rang")] }
      }
    })
  }
})

/** A timer set in an earlier turn and N ties set in a later turn all end, in any order (decision 293 keeps no order between timers). */
export const Xorder = Actor.define("xorder", { make: { run: Schema.Number }, methods: { order: { argument: { n: Schema.Number, x: Schema.Number, t: Schema.Number }, result: Schema.String }, pong: {} } })
export const xorder = Actor.implement(Xorder)({
  methods: {
    pong: () => [],
    order: Method.implement(Xorder.methods.order)({
      state: Schema.Struct({ n: Schema.Number, x: Schema.Number, t: Schema.Number, done: Schema.Number, xdone: Schema.Boolean }),
      calls: { x: Call.one(Timer.Sleep), kick: Call.one(Xorder.methods.pong), ties: Call.many(Timer.Sleep) },
      on: {
        start: ({ argument: { n, x, t }, request, self }) => ({ state: { n, x, t, done: 0, xdone: false }, do: [request.x({ millis: x }), request.kick(undefined, Actor.idFor(Xorder)({ run: -Math.abs(Number(JSON.parse(self.key.slice("arg:".length)).run)) }))] }),
        response: {
          kick: ({ state, request }) => Array.from({ length: state.n }, (_, i) => request.ties({ millis: state.t }, { key: String(i) })),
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
    go: Method.implement(Selfy.methods.go)({
      calls: { in: Call.one(Selfy.methods.inner) },
      on: { start: ({ request, self }) => [request.in(undefined, self)], response: { in: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})
/** An actor driving itself (each kick triggers the next) until stopped or at its cap: a stop sent meanwhile lands
 *  (decision 246). */
export const Spin = Actor.define("spin", { make: { run: Schema.Number, cap: Schema.Number }, methods: { kick: {}, stop: {}, count: { result: Schema.Number } } })
export const spin = Actor.implement(Spin)({
  state: Schema.Struct({ n: Schema.Number, cap: Schema.Number, stopped: Schema.Boolean }),
  calls: { nextKick: Call.one(Spin.methods.kick) },
  methods: {
    kick: ({ state, request, self, succeed, trigger }) => state.stopped || state.n >= state.cap ? [succeed()] : ({ state: { ...state, n: state.n + 1 }, do: [succeed(), trigger.nextKick(undefined, self)] }),
    stop: ({ state, succeed }) => ({ state: { ...state, stopped: true }, do: [succeed()] }),
    count: ({ state, succeed }) => [succeed(state.n)]
  },
  on: { start: ({ argument: { cap } }) => ({ state: { n: 0, cap, stopped: false } }) }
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
    go: Method.implement(Caller83.methods.go)({
      state: Schema.Number, calls: { t: Call.one(Target83.methods.ping) },
      on: {
        start: ({ argument, request }) => ({ state: argument.len, do: [request.t(undefined, Actor.idFor(Target83)({ name: "n".repeat(argument.len) }))] }),
        response: { t: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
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
    go: { result: Schema.String },
    // (`wait` with a tag, which its wire carries: router-deliver-late, scripts/deliver-stall.mjs)
    hold: { argument: { tag: Schema.String }, result: Schema.String },
    // (the `wait`s and `hold`s parked, by their invocations' handles: leases.mjs, LS-6; deliver-stall.mjs)
    parked: { result: Schema.Array(Schema.String) }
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
    hold: ({ park }) => [park()],
    parked: ({ serving, succeed }) => [succeed([...Object.keys(serving.wait), ...Object.keys(serving.hold)])],
    go: Method.implement(Gate.methods.go)({
      calls: { w: Call.one(Gate.methods.wait), o: Call.one(Gate.methods.open) },
      on: {
        start: ({ request, self }) => [request.w(undefined, self), request.o(undefined, self)],
        response: { w: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")], o: () => [] }
      }
    })
  }
})
export const gate = Actor.intercept(Gate, { quote: { before: GateCheck, after: GateShow } })(gateInner)

/** Tickets 2, 3 and 10: calls through the router. A function answering the
 *  idempotency key it is called with (derived from its caller's invocation's). */
export const KeyOf = Fn.define("keyof", { result: Schema.String })
export const keyOf = Fn.implement(KeyOf)(() => Effect.map(Effect.serviceOption(Idempotency.IdempotencyKey), (k) => Option.getOrUndefined(k) ?? "none"))
/** An actor whose method answers the key its request to `keyof` reads. */
export const Keyer = Actor.define("keyer", { make: { run: Schema.Number }, methods: { go: { result: Schema.String } } })
export const keyer = Actor.implement(Keyer)({
  methods: {
    go: Method.implement(Keyer.methods.go)({
      calls: { k: Call.one(KeyOf) },
      on: { start: ({ request }) => [request.k()], response: { k: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    })
  }
})
/** Invocations that never end (`hang`, and `drip`, which emits once), and how many are open: an interrupted one is
 *  no longer open. */
export const Hangs = Actor.define("hangs", { make: { run: Schema.Number }, methods: { hang: { result: Schema.Number }, drip: { emits: Schema.Number }, open: { result: Schema.Number } } })
export const hangs = Actor.implement(Hangs)({
  methods: {
    hang: Method.implement(Hangs.methods.hang)({}),
    drip: Method.implement(Hangs.methods.drip)({ on: { start: ({ emit }) => [emit(1)] } }),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hang).length + Object.keys(serving.drip).length)]
  }
})
/** A stream with a pause: an element, three seconds, another, then the end. */
export const Slow = Actor.define("slow", { make: { run: Schema.Number }, methods: { go: { emits: Schema.Number, result: Schema.String } } })
export const slow = Actor.implement(Slow)({
  methods: {
    go: Method.implement(Slow.methods.go)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ emit, request }) => [emit(1), request.t({ millis: 3000 })], response: { t: ({ emit, succeed }) => [emit(2), succeed("done")] } }
    })
  }
})
/** A method that receives: each word it is sent comes back upper-cased after its argument's prefix, until "."; it
 *  answers how many it heard. */
export const Echoer = Actor.define("echoer", { make: { run: Schema.Number }, methods: { talk: { argument: { prefix: Schema.String }, receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
export const echoer = Actor.implement(Echoer)({
  methods: {
    talk: Method.implement(Echoer.methods.talk)({
      state: Schema.Struct({ prefix: Schema.String, heard: Schema.Number }),
      on: {
        start: ({ argument }) => ({ state: { prefix: argument.prefix, heard: 0 } }),
        received: ({ state, element, emit, succeed }) => element === "." ? [succeed(state.heard)] : { state: { ...state, heard: state.heard + 1 }, do: [emit(`${state.prefix}${element.toUpperCase()}`)] }
      }
    })
  }
})
/** Which helper agents a call had: a function answering the Golem agent it runs in, and a receiving one doing the
 *  same once sent a word; a streaming method emitting its own invocation's handle (its caller's inbox's key). */
export const WhoAmI = Fn.define("whoami", { result: Schema.String })
export const whoAmI = Fn.implement(WhoAmI)(() => Effect.sync(() => String(process.env.GOLEM_AGENT_ID)))
export const WhoHears = Fn.define("whohears", { receives: Schema.String, result: Schema.String })
export const whoHears = Fn.implement(WhoHears)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() =>
  Effect.flatMap(Effect.orDie(input), (word) => Cause.done(`${word} ${String(process.env.GOLEM_AGENT_ID)}`))
)) as never)
export const Whom = Actor.define("whom", { make: { run: Schema.Number }, methods: { fn: { result: Schema.String }, hears: { result: Schema.String }, me: { emits: Schema.String, result: Schema.String }, wait: { emits: Schema.String } } })
export const whom = Actor.implement(Whom)({
  methods: {
    fn: Method.implement(Whom.methods.fn)({
      calls: { f: Call.one(WhoAmI) },
      on: { start: ({ request }) => [request.f()], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    }),
    hears: Method.implement(Whom.methods.hears)({
      calls: { f: Call.one(Call.handled(WhoHears, { on: { start: ({ callee, send }) => [send(callee, "hi")] } })) },
      on: { start: ({ request }) => [request.f()], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    }),
    me: ({ caller, emit, succeed }) => [emit(JSON.stringify(caller)), succeed("done")],
    // (the same, then never ending: its caller goes away)
    wait: Method.implement(Whom.methods.wait)({ on: { start: ({ caller, emit }) => [emit(JSON.stringify(caller))] } })
  }
})

/** router-own-environment's: an actor of this component that asks the other component's `region` for its
 *  `APP_REGION` (an actor's call across components, so the region's agent may be made by it). */
export const RegionAsk = Actor.define("regionask", { make: { run: Schema.String }, methods: { ask: { argument: { run: Schema.String }, result: Schema.String } } })
export const regionAsk = Actor.implement(RegionAsk)({
  methods: {
    ask: Method.implement(RegionAsk.methods.ask)({
      calls: { read: Call.one(Region.methods.read) },
      on: {
        start: ({ argument: state, request }) => [request.read(undefined, Actor.idFor(Region)({ run: state.run }))],
        response: { read: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    })
  }
})
/** The same from a function's worker; and streamed, so the region's element goes to the worker's inbox (an inbox of
 *  this component that an agent of the other pushes to). */
export const FnRegion = Fn.define("fnregion", { argument: { run: Schema.String }, result: Schema.String })
export const fnRegion = Fn.implement(FnRegion)(({ run }) => Actor.client(Region)({ run }).read()).pipe(Layer.provide(ShemProvider.remote({ actors: [Region] })))
export const FnRegions = Fn.define("fnregions", { argument: { run: Schema.String }, emits: Schema.String, result: Schema.String })
export const fnRegions = Fn.implement(FnRegions)(({ run }) => Actor.client(Region)({ run }).regions() as never).pipe(Layer.provide(ShemProvider.remote({ actors: [Region] })))

/** Ticket 14: a function's `triggerAt`, called from a function running in a worker agent, is kept as a Golem
 *  scheduled invocation. `plan` triggers `note` at a time, with a key of its own, and answers its worker agent's id
 *  (that agent is deleted once it has answered); `note` (built only inside `plan`'s Layer, not hosted itself) reports
 *  each run to a `TriggerLog` agent: what it was given, its key, its worker agent, and whether it has finished. */
export const TriggerLog = defineAgent({
  name: "TriggerLog",
  description: "What test runs of a triggered function reported",
  mode: "durable",
  id: { run: Schema.String },
  methods: {
    add: method({ input: { entry: Schema.String }, success: Schema.Void }),
    list: method({ input: {}, success: Schema.String, description: "The entries, as a JSON array" })
  }
})
export const Note = Fn.define("note", { argument: { run: Schema.String, n: Schema.Number, wait: Schema.Number }, result: Schema.Number })
export const note = Fn.implement(Note)(({ run, n, wait }) => Effect.gen(function* () {
  const key = Option.getOrUndefined(yield* Effect.serviceOption(Idempotency.IdempotencyKey))
  const agent = String(process.env.GOLEM_AGENT_ID)
  const log = yield* TriggerLog.client.get({ run })
  yield* log.add({ entry: JSON.stringify({ n, key, agent, done: false }) })
  if (wait > 0) yield* Effect.sleep(wait)
  yield* log.add({ entry: JSON.stringify({ n, key, agent, done: true }) })
  return n
}).pipe(Effect.scoped, Effect.orDie))
export const Plan = Fn.define("plan", { argument: { run: Schema.String, n: Schema.Number, delay: Schema.Number, wait: Schema.Number }, result: Schema.String })
export const plan = Fn.implement(Plan)(({ run, n, delay, wait }) => Effect.as(
  Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(Date.now() + delay), { run, n, wait }), `tk-${run}-${n}`),
  String(process.env.GOLEM_AGENT_ID))).pipe(Layer.provide(note))
/** An actor whose method calls `plan` (a function runs in a worker agent when an actor calls it). */
export const Later = Actor.define("later", { methods: { plan: { argument: { run: Schema.String, n: Schema.Number, delay: Schema.Number, wait: Schema.Number }, result: Schema.String } } })
export const later = Actor.implement(Later)({
  methods: {
    plan: Method.implement(Later.methods.plan)({
      calls: { p: Call.one(Plan) },
      on: {
        start: ({ argument, request }) => [request.p(argument)],
        response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    })
  }
})

/** Ticket 15: the actor `code/shem/test/http-receipts.ts` checks `Http.handler` with (and a method that never ends),
 *  so the router is checked the same way: creation, receipts, methods that receive. */
export const HrCounter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    // (each element but 0 emitted times the scale and added up; 0 ends it with the sum)
    feed: { argument: { scale: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number },
    // (receives only: the sum once 0 comes)
    sum: { receives: Schema.Number, result: Schema.Number },
    // (never ends: interrupted when its re-attached caller goes away; `open` counts those still running)
    hang: { result: Schema.Number },
    open: { result: Schema.Number }
  }
})
export const hrcounter = Actor.implement(HrCounter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    count: Method.implement(HrCounter.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    feed: Method.implement(HrCounter.methods.feed)({
      state: Schema.Struct({ scale: Schema.Number, sum: Schema.Number }),
      on: { start: ({ argument }) => ({ state: { scale: argument.scale, sum: 0 } }),
        received: ({ state, element, emit, succeed }) => element === 0 ? [succeed(state.sum)] : { state: { ...state, sum: state.sum + element }, do: [emit(element * state.scale)] } }
    }),
    sum: Method.implement(HrCounter.methods.sum)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    }),
    hang: Method.implement(HrCounter.methods.hang)({}),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hang).length)]
  }
})

/** Ticket 18: the function `code/shem/test/http-receipts.ts` checks `Http.handler`'s `/fn/` route with: a running total
 *  of what it is sent, from `start`, each emitted; 0 ends it with the total. */
export const HrTotal = Fn.define("hrtotal", { argument: { start: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number })
export const hrTotal = Fn.implement(HrTotal)(({ start }) => Ch.fromTransform((input: Pull.Pull<number, unknown, unknown>) => Effect.sync(() => {
  let sum = start
  return Effect.flatMap(Effect.orDie(input), (n) => n === 0 ? Cause.done(sum) : Effect.sync(() => { sum += n; return sum }))
})) as never)

/** Ticket 17: a function's implementation, running in a worker agent, uses the whole client API, as on every other
 *  provider: it calls an actor by its argument, creates one and calls it (a stream, and a method that receives),
 *  submits and re-attaches, triggers, calls another function (in a worker agent of its own) and one that receives,
 *  and is told no for an id never created and a receipt never submitted. It answers what it saw. */
export const ClientApi = Fn.define("clientapi", { argument: { start: Schema.Number }, result: Schema.String })
export const clientApi = Fn.implement(ClientApi)(({ start }) => Effect.gen(function* () {
  const called = yield* Actor.client(HrCounter)({ start }).next()
  const made = yield* Actor.create(HrCounter)({ start: 100 })
  const created = yield* made.next()
  const streamed = Array.from(yield* Ch.runCollect(made.count({ to: 3 })))
  const fed: Array<number> = []
  const sum = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), made.feed({ scale: 10 })), (x: number) => Effect.sync(() => { fed.push(x) }))
  const receipt = yield* made.next.submit()
  const attached = yield* Effect.flatMap(Invocation.attach(HrCounter)(receipt), (call) => call)
  yield* made.next.trigger()
  const after = yield* made.next()
  const worker = yield* Fn.client(WhoAmI)()
  const heard = yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable(["hey"]), Fn.client(WhoHears)()))
  const me = String(process.env.GOLEM_AGENT_ID)
  const ghost = yield* Effect.exit(Effect.flatMap(Invocation.attach(HrCounter)({ actor: Actor.idOf(made), method: "next", handle: `never-${start}` }), (call) => call))
  const never = yield* Effect.exit(Actor.fromId(HrCounter)({ actor: "hrcounter", key: `create:never-${start}` }).next())
  return [`called=${called}`, `created=${created}`, `streamed=${streamed.join(",")}`, `fed=${fed.join(",")}:${sum}`, `attached=${attached}`, `triggered=${after}`,
    `function=${worker.startsWith("ShemFunction(") && worker !== me}`, `heard=${heard.startsWith("hey ShemFunction(") && !heard.endsWith(me)}`,
    `ghost=${Exit.isFailure(ghost) && Exit.hasInterrupts(ghost)}`, `never=${Exit.isFailure(never)}`].join(" ")
})).pipe(Layer.provide(ShemProvider.remote({ actors: [HrCounter], functions: [WhoAmI, WhoHears] })))
/** An actor whose method calls `clientapi` (a function runs in a worker agent when an actor calls it). */
export const ApiUser = Actor.define("apiuser", { make: { run: Schema.Number }, methods: { go: { argument: { start: Schema.Number }, result: Schema.String } } })
export const apiUser = Actor.implement(ApiUser)({
  methods: {
    go: Method.implement(ApiUser.methods.go)({
      calls: { f: Call.one(ClientApi) },
      on: {
        start: ({ argument, request }) => [request.f(argument)],
        response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    })
  }
})

/** Ticket 18: a function call through the router that its caller leaves is interrupted, as `Http.handler` interrupts an
 *  aborted request's: `fnhang` never ends, and reports to a `TriggerLog` agent that it started, and that it was
 *  interrupted. */
export const FnHang = Fn.define("fnhang", { argument: { run: Schema.String }, result: Schema.Number })
export const fnHang = Fn.implement(FnHang)(({ run }) => Effect.gen(function* () {
  const log = yield* TriggerLog.client.get({ run })
  yield* log.add({ entry: JSON.stringify({ started: true }) })
  return yield* Effect.never.pipe(Effect.onInterrupt(() => Effect.orDie(log.add({ entry: JSON.stringify({ interrupted: true }) }))))
}).pipe(Effect.scoped, Effect.orDie))

/** Tickets 21 and 25: a call through the router triggered at a time (`Prefer: respond-async` and `Trigger-At`) is kept by
 *  Golem until it runs. `stamp` (served at `/fn/stamp`) reports each run to a `TriggerLog` agent: what it was given, its
 *  key, its worker agent and when it ran; `marker.mark` calls it (its key derived from the invocation's: the first
 *  request's, `Idempotency.derive(key, "request", 0)`). */
/** The one-run rule on Golem (`scripts/rerun-once.mjs`): a streaming function that emits its worker's agent id, then
 *  1..n, `wait` ms apart, then "done n"; one that receives; and an actor that forwards a call of the first. A test
 *  interrupts the call's worker or the actor mid-stream, while that agent computes (`spinning`: Golem ignores an
 *  interruption of an agent that is idle, as an actor's is between its turns), and resumes it; its caller must hear one
 *  run. An agent spins once per instance (an actor's handlers run again in later turns), for about 3 s. */
/** The spin: once per instance, `SPIN` rounds of computing (no host call, so nothing recorded), about 3 s in Golem's
 *  JavaScript runtime. Its result is used by each caller (an element never emitted), or the bundler drops the call. */
const SPIN = 30_000_000
let spun = false
const spinning = () => {
  if (spun) return false
  spun = true
  let x = 0
  for (let k = 0; k < SPIN; k++) x = (x * 31 + k) | 0
  return x === 0.5
}
/** A turn cut while it computes runs again, and its caller hears the run that was kept (decision 481, on Golem: no Shem
 *  store write to refuse; Golem retries an invocation cut short, `scripts/rerun-turn.mjs`): `bump` spins in its first
 *  turn of an instance, then counts once; `count` reads the count. */
export const TurnOnce = Actor.define("turnonce", { make: { run: Schema.String }, methods: { bump: { result: Schema.Number }, count: { result: Schema.Number } } })
export const turnOnce = Actor.implement(TurnOnce)({
  state: Schema.Number,
  methods: {
    bump: ({ state, succeed }) => { const n = state + (spinning() ? 2 : 1); return { state: n, do: [succeed(n)] } },
    count: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
/** `paced`: a call of n = 7 spins before its element 4. */
export const Paced = Fn.define("paced", { argument: { n: Schema.Number, wait: Schema.Number }, emits: Schema.String, result: Schema.String })
export const paced = Fn.implement(Paced)(({ n, wait }) => Ch.fromTransform(() => Effect.sync(() => {
  let i = 0
  return Effect.suspend(() => i === 0 ? Effect.sync(() => { i++; return String(process.env.GOLEM_AGENT_ID) })
    : i > n ? Cause.done(`done ${n}`)
    : Effect.as(Effect.sleep(Duration.millis(wait)), n === 7 && i === 4 && spinning() ? "unreachable" : String(i++)))
})) as never)
/** The same for a function that receives: for the first number it is sent it emits its worker's agent id, for each
 *  later one the running sum; 0 ends it with the sum. It spins on the number 3. */
export const PacedIn = Fn.define("pacedin", { receives: Schema.Number, emits: Schema.String, result: Schema.Number })
export const pacedIn = Fn.implement(PacedIn)(() => Ch.fromTransform((input: Pull.Pull<number, unknown, unknown>) => Effect.sync(() => {
  let sum = 0, first = true
  return Effect.flatMap(Effect.orDie(input), (n) => n === 0 ? Cause.done(sum) : Effect.sync(() => {
    if (n === 3 && spinning()) return "unreachable"
    sum += n
    if (!first) return String(sum)
    first = false
    return String(process.env.GOLEM_AGENT_ID)
  }))
})) as never)
/** `pacer.relay`: forwards its call of `paced`, spinning in the turn that gets the element "8" (a call of 8 or more). */
export const Pacer = Actor.define("pacer", { make: { run: Schema.String }, methods: { relay: { argument: { n: Schema.Number, wait: Schema.Number }, emits: Schema.String, result: Schema.String } } })
export const pacer = Actor.implement(Pacer)({
  methods: {
    relay: Method.implement(Pacer.methods.relay)({
      calls: { p: Call.one(Paced) },
      on: {
        start: ({ argument, request }) => [request.p(argument)],
        emitted: { p: ({ element, emit }) => [emit(element === "8" && spinning() ? "unreachable" : element)] },
        response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    })
  }
})

export const Stamp = Fn.define("stamp", { argument: { run: Schema.String, n: Schema.Number }, result: Schema.Number })
export const stamp = Fn.implement(Stamp)(({ run, n }) => Effect.gen(function* () {
  const key = Option.getOrUndefined(yield* Effect.serviceOption(Idempotency.IdempotencyKey))
  const log = yield* TriggerLog.client.get({ run })
  yield* log.add({ entry: JSON.stringify({ n, key, agent: String(process.env.GOLEM_AGENT_ID), at: Date.now() }) })
  return n
}).pipe(Effect.scoped, Effect.orDie))
export const Marker = Actor.define("marker", { methods: { mark: { argument: { run: Schema.String, n: Schema.Number }, result: Schema.Number } } })
export const marker = Actor.implement(Marker)({
  methods: {
    mark: Method.implement(Marker.methods.mark)({
      calls: { s: Call.one(Stamp) },
      on: {
        start: ({ argument, request }) => [request.s(argument)],
        response: { s: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})

/** The stream bound's checks (scripts/held-bound.mjs, as code/shem-cluster/test/held-bound.ts on Cluster): a tally of
 *  how many elements the pours have answered, by name. */
export const HbTally = Actor.define("hbtally", { make: { name: Schema.String }, methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
export const hbtally = Actor.implement(HbTally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
/** `pour`: `first` elements of `size` characters at its start, then, for each `{ count, size }` it receives, `count`
 *  more; each turn adds what it answered to the tally named `name`. `ping`: answers at once. */
export const HbTap = Actor.define("hbtap", { make: { run: Schema.Number }, methods: {
  pour: { argument: { name: Schema.String, first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ping: { result: Schema.String },
  // (`burst`: `n` elements of `size` characters in one turn, the `i`th starting `i:`, then `n`: scripts/throughput.mjs)
  burst: { argument: { n: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.Number } } })
export const hbtap = Actor.implement(HbTap)({
  methods: {
    pour: Method.implement(HbTap.methods.pour)({
      calls: { add: Call.one(HbTally.methods.add) },
      on: {
        start: ({ argument, trigger, emit }) => [...Array.from({ length: argument.first }, () => emit("x".repeat(argument.size))),
          trigger.add({ by: argument.first }, Actor.idFor(HbTally)({ name: argument.name }))],
        received: ({ argument, element, trigger, emit }) =>
          [...Array.from({ length: element.count }, () => emit("x".repeat(element.size))), trigger.add({ by: element.count }, Actor.idFor(HbTally)({ name: argument.name }))]
      }
    }),
    ping: ({ succeed }) => [succeed("pong")],
    burst: Method.implement(HbTap.methods.burst)({
      on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.n }, (_, i) => emit(`${i}:`.padEnd(argument.size, "x"))), succeed(argument.n)] }
    })
  }
})
/** A note, by name: the text last set (HB-C1 and HB-C2: the worker a run of `hbgen` runs in). */
export const HbNote = Actor.define("hbnote", { make: { name: Schema.String }, methods: { set: { argument: { text: Schema.String } }, get: { result: Schema.String } } })
export const hbnote = Actor.implement(HbNote)({
  state: Schema.String,
  on: { start: () => ({ state: "" }) },
  methods: { set: ({ argument }) => ({ state: argument.text }), get: ({ state, succeed }) => [succeed(state)] }
})
/** A function run that produces up to 30,000 numbers as it is read, adding what it has made to the tally named `name`:
 *  each element from the 9,999th to the 10,005th at once (the bound's edge), others a thousand at a time; it notes the
 *  worker it runs in under `name` first, and once it ends before its 30,000th (stopped by its caller: its channel
 *  closes) adds 1 to the tally `<name>-interrupted`. */
export const HbGen = Fn.define("hbgen", { argument: { name: Schema.String }, emits: Schema.Number })
export const hbGen = Fn.implement(HbGen)(({ name }) => {
  let made = 0, told = 0, services: Context.Context<never> | undefined
  const tell = Effect.suspend(() => { const by = made - told; told = made; return by === 0 ? Effect.void : Actor.client(HbTally)({ name }).add({ by }) as Effect.Effect<void> })
  const next = Effect.gen(function* () {
    services ??= yield* Effect.context<never>()
    if (made === 0) yield* (Actor.client(HbNote)({ name }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>)
    if (made >= 30_000) { yield* tell; return yield* Cause.done() }
    made++
    if ((made >= 9_999 && made <= 10_005) || made % 1000 === 0) yield* tell
    return made
  })
  return Ch.onExit(Ch.fromPull(Effect.succeed(next) as never), () =>
    // (with the services its pulls had: a channel's finalizer runs without the implementation's, as on every provider)
    made < 30_000 && services !== undefined ? Effect.orDie(Effect.provideContext(Actor.client(HbTally)({ name: `${name}-interrupted` }).add({ by: 1 }) as Effect.Effect<void, unknown, any>, services)) : Effect.void) as never
}).pipe(Layer.provide(ShemProvider.remote({ actors: [HbTally, HbNote] })))
/** A caller of `hbtap.pour` in Effect code, in a function's worker (a caller that reports what it reads), driven by
 *  what it receives, each a command answered once done: `{ op: "open", run, name, first, size }` opens a pour (it
 *  starts with its first read), `{ op: "read", n }` reads `n` of its elements, `{ op: "send", count, size }` sends it
 *  an element, `{ op: "close" }` goes away from it (its scope closed), `{ op: "end" }` ends this run.
 *  `{ op: "gate", run }` starts a call that does not stream, `gate.wait` (it parks until `open`), and answers at once;
 *  `{ op: "gated" }` answers how it ended: its result, or "interrupted"; `{ op: "spin", ms }` keeps the worker busy in
 *  its own code that long, no fiber of it running meanwhile, and answers how long it was (leases.mjs, LS-6);
 *  `{ op: "tryread", n }` reads as `read` does, saying how the call ended if it did (LS-7). */
export const HbReader = Fn.define("hbreader", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
export const hbReader = Fn.implement(HbReader)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>, scope: Scope.Scope) => Effect.gen(function* () {
  let opened: { readonly scope: Scope.Closeable; readonly pull: Pull.Pull<string, unknown, unknown>; readonly input: Queue.Queue<{ count: number; size: number }> } | undefined
  let gen: { readonly scope: Scope.Closeable; readonly pull: Pull.Pull<number, unknown, unknown> } | undefined
  let read = 0
  let gated: Fiber.Fiber<string> | undefined
  return Effect.flatMap(Effect.orDie(input), (text) => JSON.parse(text).op === "end" ? Cause.done(read) : Effect.gen(function* () {
    const c = JSON.parse(text) as { op: string; run: number; name: string; first: number; size: number; n: number; count: number; ms: number }
    if (c.op === "open") {
      const inner = yield* Scope.fork(scope)
      const q = yield* Queue.unbounded<{ count: number; size: number }>()
      const call = Actor.client(HbTap)({ run: c.run }).pour({ name: c.name, first: c.first, size: c.size }) as never as import("effect").Channel.Channel<string, unknown, number, { count: number; size: number }>
      opened = { scope: inner, input: q, pull: yield* Ch.toTransform(call)(Queue.take(q) as never, inner) as Effect.Effect<Pull.Pull<string, unknown, unknown>> }
      return "opened"
    }
    if (c.op === "gopen") {
      const inner = yield* Scope.fork(scope)
      const call = Fn.client(HbGen)({ name: c.name }) as never as import("effect").Channel.Channel<number, unknown, void>
      gen = { scope: inner, pull: yield* Ch.toTransform(call)(Effect.never as never, inner) as Effect.Effect<Pull.Pull<number, unknown, unknown>> }
      yield* gen.pull   // (the run starts with the first read)
      return "opened"
    }
    // (leases.mjs: the worker this runs in, noted under `name`, for the check to interrupt and resume it)
    if (c.op === "whoami") { yield* (Actor.client(HbNote)({ name: c.name }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>); return "noted" }
    if (c.op === "gate") {
      const wait = Actor.client(Gate)({ run: c.run }).wait() as never as Effect.Effect<string, unknown>
      gated = yield* Effect.forkIn(Effect.map(Effect.exit(wait), (e: Exit.Exit<string, unknown>) =>
        Exit.isSuccess(e) ? e.value : Exit.hasInterrupts(e) ? "interrupted" : `failed: ${String((e as any).cause).split("\n")[0]}`), scope)
      return "gating"
    }
    if (c.op === "gated") return yield* Fiber.join(gated!)
    if (c.op === "spin") {
      // (the clock read once every million steps, each read a host call Golem records)
      const t = Date.now()
      let x = 0, now = t
      while (now - t < c.ms) { for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; now = Date.now() }
      return `spun ${now - t} ${x}`
    }
    if (c.op === "gread") { for (let i = 0; i < c.n; i++) yield* gen!.pull; return "read" }
    if (c.op === "gclose") { yield* Scope.close(gen!.scope, Exit.void); gen = undefined; return "closed" }
    if (c.op === "read") { for (let i = 0; i < c.n; i++) { yield* opened!.pull; read++ }; return `read ${read}` }
    // (as `read`, but saying how the call ended if it did: LS-7)
    if (c.op === "tryread") {
      for (let i = 0; i < c.n; i++) {
        const e = yield* Effect.exit(opened!.pull)
        if (Exit.isFailure(e)) return `read ${read}, then ${Pull.isDoneCause(e.cause) ? "done" : Exit.hasInterrupts(e) ? "interrupted" : `failed: ${String((e as any).cause).split("\n")[0]}`}`
        read++
      }
      return `read ${read}`
    }
    if (c.op === "send") { yield* Queue.offer(opened!.input, { count: c.count, size: c.size }); return "sent" }
    if (c.op === "close") { yield* Scope.close(opened!.scope, Exit.void); opened = undefined; return "closed" }
    return "unknown"
  }).pipe(Effect.orDie))
})) as never).pipe(Layer.provide(ShemProvider.remote({ actors: [HbTap, HbNote, Gate], functions: [HbGen] })))

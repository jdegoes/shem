/** A sample Shem application, hosted on Golem: a counter, a desk that
 *  prices an item while racing a timer, and a front actor that calls the
 *  counter (actor to actor). */
import { APP_BUILD } from "./app-build.js"
import { Cause, Context, Duration, Effect, Fiber, Layer, Queue, Schema, Scope, Exit, Option } from "effect"
import * as Scheduler from "effect/Scheduler"
import * as Ch from "effect/Channel"
import * as Pull from "effect/Pull"
import { Agents, defineAgent, method, Retry } from "@golemcloud/effect-golem"
import * as GolemHost from "golem:api/host@1.5.0"
import { Actor, Budget, Fn, Idempotency, Invocation, Mode, ShemProvider, Timer, Call, Method } from "shem"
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
/** input-read-failed's: as `upper`, each word answered with its worker's agent id after it (`<WORD> <agent id>`), so
 *  that a check finds the call's input agent. */
export const UpperWho = Fn.define("upperwho", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
export const upperWho = Fn.implement(UpperWho)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  let heard = 0
  return Effect.flatMap(Effect.orDie(input), (word) => word === "." ? Cause.done(heard) : Effect.sync(() => { heard++; return `${word.toUpperCase()} ${String(process.env.GOLEM_AGENT_ID)}` }))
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

/** An alarm keyed per run (decision 243): a fractional sleep ends, and the agent goes on. `work` keeps the agent busy in
 *  its own code: `rounds` rounds of a million steps of arithmetic, pure (no clock, no randomness, no host call: the
 *  engine evaluates a Method's `on.start` more than once for a turn, decide, evolve and outputs, so a handler that read
 *  the clock ran its loop once per evaluation; in window7c, 2026-12-21, a 120 s clock-bounded `work` ran about three
 *  times 120 s). No timer, so Golem never sees the agent idle or suspended meanwhile: an update asked of it waits for
 *  the call's end (scripts/old-agents.mjs times it from outside). It answers the rounds and the arithmetic's result. */
export const AlarmRun = Actor.define("alarmrun", { description: `An alarm that rings (this app's ${APP_BUILD} build)`, make: { run: Schema.Number }, methods: { ring: { argument: { millis: Schema.Number }, result: Schema.String }, work: { argument: { rounds: Schema.Number }, result: Schema.String }, workTo: { argument: { until: Schema.Number }, result: Schema.String } } })
/** `alarmrun.workTo`: `work`'s rounds until the clock reads `until` (absolute, so every evaluation of the turn ends
 *  then: ticket 405, old-agents.mjs's busy call), one clock read a round; its answer the time it stopped. Its own
 *  constant, so handler-purity.mjs's exemption names this handler alone. */
const alarmRunWorkTo = Method.implement(AlarmRun.methods.workTo)({
  on: {
    start: ({ argument, succeed }) => {
      let x = 0, now = Date.now()
      while (now < argument.until) { for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; if (x < 0) break; now = Date.now() }
      return [succeed(`stopped ${now}`)]
    }
  }
})
export const alarmrun = Actor.implement(AlarmRun)({
  methods: {
    ring: Method.implement(AlarmRun.methods.ring)({
      state: Schema.Number,
      calls: { timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.millis, do: [request.timer({ millis: argument.millis })] }),
        response: { timer: ({ succeed }) => [succeed("rang")] }
      }
    }),
    work: Method.implement(AlarmRun.methods.work)({
      on: {
        start: ({ argument, succeed }) => {
          let x = 0
          for (let n = 0; n < argument.rounds; n++) for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003
          return [succeed(`${argument.rounds} rounds, ${x}`)]
        }
      }
    }),
    workTo: alarmRunWorkTo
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
/** An actor with modes: data ones, and a machine with modes of its own and a next (ticket 511's `GET /modey?modes`,
 *  scripts/modes.mjs). */
export const Modey = Actor.define("modey", { make: { run: Schema.Number }, methods: { go: {}, where: { result: Schema.String } } })
export const modey = Actor.implement(Modey)({
  modes: {
    idle: Schema.Struct({ items: Schema.optionalKey(Schema.Number) }),
    busy: Mode.make({ modes: { waiting: Schema.Boolean, ready: Schema.Boolean }, on: { start: ({ enter }) => [enter("waiting", false)] } }),
    done: Schema.Void
  },
  next: { busy: "done" },
  methods: { go: ({ enter, succeed }) => [enter("busy"), succeed()], where: ({ mode, succeed }) => [succeed(JSON.stringify(mode ?? null))] },
  on: { start: ({ enter }) => [enter("idle", {})] }
})
/** An actor whose static graph has every part: it creates a counter and sleeps (its own calls), calls counter's next
 *  from a mode, and the function price from a mode's mode (ticket 512's `GET /graphy?permissions`,
 *  scripts/permissions.mjs). */
export const Graphy = Actor.define("graphy", { make: { run: Schema.Number }, methods: { go: {} } })
export const graphy = Actor.implement(Graphy)({
  calls: { make: Call.one(Actor.create(Counter)), nap: Call.one(Timer.Sleep) },
  modes: {
    idle: Schema.Number,
    asking: Counter.methods.next,
    pricing: Mode.make({ modes: { quiet: Schema.Number, quoting: Price }, on: { start: ({ enter }) => [enter("quiet", 0)] } })
  },
  methods: { go: ({ enter, succeed }) => [enter("pricing"), succeed()] },
  on: { start: ({ enter }) => [enter("idle", 0)] }
})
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
 *  functions hosted as worker agents. `latched` emits 1 and 2, parks on its own
 *  `wait` until `open`, then emits 3 and ends; `parked` names the `wait`s and
 *  `hold`s parked, by handle (ticket 32's reader-lease check, scripts/receipt-retention.mjs; leases.mjs). */
export const Gate = Actor.define("gate", {
  make: { run: Schema.Number },
  methods: {
    quote: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") },
    wait: { result: Schema.String },
    open: { result: Schema.Number },
    go: { result: Schema.String },
    // (`wait` with a tag, which its wire carries: router-deliver-late, scripts/deliver-stall.mjs)
    hold: { argument: { tag: Schema.String }, result: Schema.String },
    latched: { emits: Schema.Number, result: Schema.String },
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
    }),
    latched: Method.implement(Gate.methods.latched)({
      calls: { w: Call.one(Gate.methods.wait) },
      on: {
        start: ({ emit, request, self }) => [emit(1), emit(2), request.w(undefined, self)],
        response: { w: ({ emit, succeed }) => [emit(3), succeed("done")] }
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
export const Slow = Actor.define("slow", { make: { run: Schema.Number }, methods: { go: { emits: Schema.Number, result: Schema.String }, pair: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
export const slow = Actor.implement(Slow)({
  methods: {
    go: Method.implement(Slow.methods.go)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ emit, request }) => [emit(1), request.t({ millis: 3000 })], response: { t: ({ emit, succeed }) => [emit(2), succeed("done")] } }
    }),
    // (two elements at once, then the third and the end `millis` later)
    pair: Method.implement(Slow.methods.pair)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, emit, request }) => [emit(1), emit(2), request.t({ millis: argument.millis })], response: { t: ({ emit, succeed }) => [emit(3), succeed("done")] } }
    })
  }
})
/** A note: what it is set to (defined here, before its first user, `slowreader`). */
export const HbNote = Actor.define("hbnote", { make: { name: Schema.String }, methods: { set: { argument: { text: Schema.String } }, get: { result: Schema.String } } })
/** Ticket 32's slow reader in an agent (scripts/receipt-retention.mjs, receipt-retention-reader-lease): attaches to
 *  a submitted `gate.latched` (its receipt's key and handle), and in its handling of the first element parks on
 *  another gate's `wait` (`latch`), so that it holds the second unread, and its port only touches the record, until
 *  the check opens that gate, past the record's deadline. An attach that started before the deadline hears every
 *  element and the end. Answers what it heard, or why it heard less. `note`: an `hbnote` it sets to its own agent's
 *  id first, so the check can stall it (receipt-retention-reader-lapsed), "" for none; with one, it parks instead on
 *  a Golem promise of its own, its id in `<note>-promise` (`releasepromise` completes it), so that no call of its is
 *  in flight while the check stalls it: a call's own lease would lapse with the stall too. */
export const SlowReader = Fn.define("slowreader", { argument: { key: Schema.String, handle: Schema.String, latch: Schema.Number, note: Schema.String }, result: Schema.String })
export const slowReader = Fn.implement(SlowReader)(({ key, handle, latch, note }) => Effect.gen(function* () {
  if (note !== "") yield* (Actor.client(HbNote)({ name: note }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>)
  const r = Schema.decodeUnknownSync(Invocation.receiptSchema(Gate.methods.latched))({ actor: { actor: "gate", key }, method: "latched", handle })
  const heard: Array<number> = []
  // (with a note, what it has come to, in `<note>-stage`, for the check to say where a reader that never answered is)
  const stage = (text: string) => note === "" ? Effect.void : Effect.ignore(Actor.client(HbNote)({ name: `${note}-stage` }).set({ text }))
  const latched: Effect.Effect<void, never, any> = note === "" ? Effect.asVoid(Actor.client(Gate)({ run: latch }).wait()) : Effect.gen(function* () {
    const id = yield* Agents.Promises.create
    const text = JSON.stringify({ hi: String(id.agentId.componentId.uuid.highBits), lo: String(id.agentId.componentId.uuid.lowBits), agent: id.agentId.agentId, at: String(id.oplogIdx) })
    yield* Actor.client(HbNote)({ name: `${note}-promise` }).set({ text })
    // (awaited to its completion, never interrupted: an interrupted promise await can hang a later replay, decision 692)
    yield* Effect.uninterruptible(Agents.Promises.await(id))
    yield* stage("released")
  }).pipe(Effect.orDie)
  const exit = yield* Effect.exit(Effect.flatMap(Invocation.attach(Gate)(r), (call) => Ch.runForEach(call, (n: number) => Effect.suspend(() => { heard.push(n); return heard.length === 1 ? Effect.asVoid(latched) : Effect.void }))))
  yield* stage(`ended ${heard.join(",")} ${Exit.isSuccess(exit) ? "ok" : "failed"}`)
  return Exit.isSuccess(exit) ? `${heard.join(",")} ${exit.value}` : `${heard.join(",")} failed: ${Cause.pretty(exit.cause).split("\n")[0]}`
  // (a ceiling only, so a reader that cannot finish answers rather than holding the check: the check's own waits come first)
}).pipe(Effect.timeoutOrElse({ duration: Duration.minutes(4), orElse: () => Effect.succeed("timed out") }), Effect.orDie)).pipe(Layer.provide(ShemProvider.remote({ actors: [Gate, HbNote] })))
/** A Golem promise completed, given as `slowreader` notes it (receipt-retention-reader-lapsed): whether it was. */
export const ReleasePromise = Fn.define("releasepromise", { argument: { id: Schema.String }, result: Schema.Boolean })
export const releasePromise = Fn.implement(ReleasePromise)(({ id }) => Effect.suspend(() => {
  const o = JSON.parse(id) as { readonly hi: string; readonly lo: string; readonly agent: string; readonly at: string }
  const promise = { agentId: { componentId: { uuid: { highBits: BigInt(o.hi), lowBits: BigInt(o.lo) } }, agentId: o.agent }, oplogIdx: BigInt(o.at) }
  return Agents.Promises.complete(promise as never, new Uint8Array())
}).pipe(Effect.orDie))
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
/** A function answering the Golem agent it runs in, and a receiving one doing the same once sent a word (`clientapi`'s
 *  `function` and `heard`: a function's call runs in a pooled worker, not its caller's agent). */
export const WhoAmI = Fn.define("whoami", { result: Schema.String })
export const whoAmI = Fn.implement(WhoAmI)(() => Effect.sync(() => String(process.env.GOLEM_AGENT_ID)))
/** A turn of many Effect operations between two host calls of its own, beside a second fiber that is ready to make a
 *  host call of its own throughout (scripts/deletion-replay.mjs, DR-13, ticket 32, decisions 685, 690). Where the other
 *  fiber's call lands is DR-13's observation only: under the default scheduler it was not seen between the marks
 *  (decision 690). DR-13's verdict is this handler's own report that it ran `steadily`, as the provider runs every
 *  handler. The other fiber is forked after the first mark and yields once (`Effect.yieldNow`, always a dispatch) before its
 *  call, `generate-idempotency-key`, which nothing else in the run makes. Answers, as JSON, the Golem agent it ran in,
 *  whose oplog the check reads, and its own fiber's scheduler (`mode`, `prevent`), the check's verdict that it ran
 *  steadily: a pooled worker, reused (decision 598), so its run is found there by `tag`, unique to the check's
 *  run, in its invocation's input. */
export const SteadyOps = Fn.define("steadyops", { argument: { n: Schema.Number, tag: Schema.String }, result: Schema.String })
export const steadyOps = Fn.implement(SteadyOps)(({ n }) => Effect.gen(function* () {
  yield* Agents.getSelfMetadata
  const other = yield* Effect.forkChild(Effect.andThen(Effect.yieldNow, Effect.sync(() => { GolemHost.generateIdempotencyKey() })))
  yield* Effect.forEach(Array.from({ length: n }, (_, i) => i), () => Effect.void, { discard: true })
  yield* Agents.getSelfMetadata
  yield* Fiber.join(other)
  // (its own fiber's scheduler, as the check's premise: the handler runs steadily, a "sync" scheduler with yields
  // prevented; under the `default-scheduler` mutant, it says what the mutant reached)
  const ran = yield* Effect.withFiber((f) => Effect.succeed({ mode: String((f.getRef(Scheduler.Scheduler) as { executionMode?: unknown }).executionMode), prevent: f.getRef(Scheduler.PreventSchedulerYield) === true }))
  return JSON.stringify({ agent: String(process.env.GOLEM_AGENT_ID), ...ran })
}).pipe(Effect.orDie))
export const WhoHears = Fn.define("whohears", { receives: Schema.String, result: Schema.String })
export const whoHears = Fn.implement(WhoHears)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() =>
  Effect.flatMap(Effect.orDie(input), (word) => Cause.done(`${word} ${String(process.env.GOLEM_AGENT_ID)}`))
)) as never)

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
 *  and is told no for an id never created and a receipt never submitted (ReceiptNotFound, ticket 32). It answers what
 *  it saw. */
export const ClientApi = Fn.define("clientapi", { argument: { start: Schema.Number }, result: Schema.String })
export const clientApi = Fn.implement(ClientApi)(({ start }) => Effect.gen(function* () {
  const called = yield* Actor.client(HrCounter)({ start }).next()
  const made = yield* Actor.create(HrCounter)({ start: 100 })
  const created = yield* made.next()
  const streamed = Array.from(yield* Ch.runCollect(made.count({ to: 3 })))
  const fed: Array<number> = []
  const sum = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), made.feed({ scale: 10 })), (x: number) => Effect.sync(() => { fed.push(x) }))
  const receipt = yield* made.next.submit()
  const attached = yield* Effect.orDie(Effect.flatMap(Invocation.attach(HrCounter)(receipt), (call) => call))
  yield* made.next.trigger()
  const after = yield* made.next()
  const worker = yield* Fn.client(WhoAmI)()
  const heard = yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable(["hey"]), Fn.client(WhoHears)()))
  const me = String(process.env.GOLEM_AGENT_ID)
  const ghost = yield* Effect.exit(Effect.flatMap(Invocation.attach(HrCounter)({ actor: Actor.idOf(made), method: "next", handle: `never-${start}` }), (call) => call))
  const never = yield* Effect.exit(Actor.fromId(HrCounter)({ actor: "hrcounter", key: `create:never-${start}` }).next())
  return [`called=${called}`, `created=${created}`, `streamed=${streamed.join(",")}`, `fed=${fed.join(",")}:${sum}`, `attached=${attached}`, `triggered=${after}`,
    `function=${worker.startsWith("ShemFunction(") && worker !== me}`, `heard=${heard.startsWith("hey ShemFunction(") && !heard.endsWith(me)}`,
    `ghost=${Exit.isFailure(ghost) && Cause.squash(ghost.cause) instanceof Invocation.ReceiptNotFound}`, `never=${Exit.isFailure(never)}`].join(" ")
})).pipe(Layer.provide(ShemProvider.remote({ actors: [HrCounter], functions: [WhoAmI, WhoHears] })))
/** scripts/oplog-page.mjs: `count` elements of `size` characters each, then the count. */
export const BigEmit = Fn.define("bigemit", { argument: { size: Schema.Number, count: Schema.Number }, emits: Schema.String, result: Schema.Number })
export const bigEmit = Fn.implement(BigEmit)(({ size, count }) => Ch.fromTransform(() => Effect.sync(() => {
  let n = 0
  return Effect.suspend(() => n < count ? Effect.sync(() => `${n++}:`.padEnd(size, "x")) : Cause.done(count))
})) as never)
/** scripts/oplog-page.mjs: from its own worker (a durable holder of its call's inbox, input agent and worker), notes its
 *  agent id in the `hbnote` `name`, reads all of `bigemit`'s big elements (each poll's answer a big oplog entry, whose
 *  body Golem's oplog page omits), notes "done", then holds its run `holdMillis` so its oplog can be read while those
 *  helpers delete themselves. Answers its id, the count and the characters read. */
export const BigCaller = Fn.define("bigcaller", { argument: { name: Schema.String, size: Schema.Number, count: Schema.Number, holdMillis: Schema.Number }, result: Schema.String })
export const bigCaller = Fn.implement(BigCaller)(({ name, size, count, holdMillis }) => Effect.gen(function* () {
  const me = String(process.env.GOLEM_AGENT_ID)
  const note = Actor.client(HbNote)({ name })
  yield* note.set({ text: me })
  const got = Array.from(yield* Ch.runCollect(Fn.client(BigEmit)({ size, count }))) as ReadonlyArray<string>
  yield* note.set({ text: `${me} done` })
  yield* Effect.sleep(Duration.millis(holdMillis))
  return `${me} ${got.length} ${got.reduce((n, e) => n + e.length, 0)}`
})).pipe(Layer.provide(ShemProvider.remote({ actors: [HbNote], functions: [BigEmit] })))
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

/** A Golem promise of this agent's, its id noted in the `hbnote` `name` (`releasepromise` completes it), awaited to its
 *  completion, never interrupted (an interrupted promise await can hang a later replay, decision 692): a run stopped
 *  meanwhile stops once the check releases it. */
const latchedOn = (name: string): Effect.Effect<void> => Effect.gen(function* () {
  const id = yield* Agents.Promises.create
  const text = JSON.stringify({ hi: String(id.agentId.componentId.uuid.highBits), lo: String(id.agentId.componentId.uuid.lowBits), agent: id.agentId.agentId, at: String(id.oplogIdx) })
  yield* (Actor.client(HbNote)({ name }).set({ text }) as Effect.Effect<void>)
  yield* Effect.uninterruptible(Agents.Promises.await(id))
}).pipe(Effect.orDie) as Effect.Effect<void>
/** A function call held on a latch (scripts/deletion-replay.mjs, DR-6 and DR-7: who deletes a function call's agents,
 *  Invariant R): it notes its worker's id in `<note>-callee`, then waits on a Golem promise of its own, its id in
 *  `<note>-latch`; answers "done". `fnlatchin` is the same, receiving (what it is sent goes to its input agent). */
export const FnLatch = Fn.define("fnlatch", { argument: { note: Schema.String }, result: Schema.String })
export const fnLatch = Fn.implement(FnLatch)(({ note }) => Effect.gen(function* () {
  yield* (Actor.client(HbNote)({ name: `${note}-callee` }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>)
  // (uninterruptibly: an interruption is heard only once the latch is released, DR-9)
  yield* Effect.uninterruptible(latchedOn(`${note}-latch`))
  return "done"
}).pipe(Effect.orDie)).pipe(Layer.provide(ShemProvider.remote({ actors: [HbNote] })))
/** Early input (decision 593): `insink` reads strings until ".", each the next of `<i>:`, and answers "ok <n>", or "out
 *  of order at <i>: <its start>". `infeed.pour` (below) floods it before its worker says its input slot. */
export const InSink = Fn.define("insink", { argument: { tag: Schema.String }, receives: Schema.String, result: Schema.String })
export const inSink = Fn.implement(InSink)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => Effect.gen(function* () {
  for (let n = 0; ; n++) {
    const e = yield* Effect.orDie(input)
    if (e === ".") return yield* Cause.done(`ok ${n}`)
    if (!e.startsWith(`${n}:`)) return yield* Cause.done(`out of order at ${n}: ${e.slice(0, 12)}`)
  }
}))) as never)
/** `infeed.pour` starts a call of `insink` (its tag in its argument: one holding "x-shem-test-late-cancelby" has the
 *  call's worker, traced, say its input slot late) and, for each count `k` it receives, sends the call `k` elements of
 *  `size` characters, the `i`th starting `<i>:`; 0 sends ".", ending it. It answers the call's result. What it sends
 *  before the worker says the slot is kept by its agent within the bound a caller is held to (early-input.mjs). */
export const InFeed = Actor.define("infeed", { make: { run: Schema.Number }, methods: {
  pour: { argument: { tag: Schema.String, size: Schema.Number }, receives: Schema.Number, result: Schema.String } } })
export const infeed = Actor.implement(InFeed)({
  methods: {
    pour: Method.implement(InFeed.methods.pour)({
      state: Schema.Struct({ next: Schema.Number }),
      calls: { sink: Call.one(Call.handled(InSink, { on: { start: () => [] } })) },
      on: {
        start: ({ argument, request }) => ({ state: { next: 0 }, do: [request.sink({ tag: argument.tag })] }),
        received: ({ argument, state, element, calls, send }) => calls.sink === undefined ? { state }
          : element === 0 ? [send(calls.sink, ".")]
          : { state: { next: state.next + element }, do: Array.from({ length: element }, (_, i) => send(calls.sink!, `${state.next + i}:`.padEnd(argument.size, "x"))) },
        response: { sink: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    })
  }
})
export const FnLatchIn = Fn.define("fnlatchin", { argument: { note: Schema.String }, receives: Schema.String, result: Schema.String })
export const fnLatchIn = Fn.implement(FnLatchIn)(({ note }) => Ch.fromTransform(() => Effect.succeed(Effect.flatMap(Effect.gen(function* () {
  yield* (Actor.client(HbNote)({ name: `${note}-callee` }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>)
  // (uninterruptibly: an interruption is heard only once the latch is released, DR-8)
  yield* Effect.uninterruptible(latchedOn(`${note}-latch`))
}).pipe(Effect.orDie), () => Cause.done("done")))) as never).pipe(Layer.provide(ShemProvider.remote({ actors: [HbNote] })))
/** Which helper agents a call had (test.sh's helpers checks, scripts/whom-held.mjs): `fn` calls `fnlatch`, a function,
 *  and `hears` calls `fnlatchin`, a receiving one, sending it "hi"; each callee notes its pooled worker in
 *  `<note>-callee` and holds on its latch, so that the check reads the call's handle from the worker's claim slot while
 *  the call is held open, by construction, never in a race with its end (decision 598: a worker is reused, so its id
 *  names no call). Each answers the callee's result ("done") once the check releases the latch. */
export const Whom = Actor.define("whom", { make: { run: Schema.Number }, methods: { fn: { argument: { note: Schema.String }, result: Schema.String }, hears: { argument: { note: Schema.String }, result: Schema.String }, me: { emits: Schema.String, result: Schema.String }, wait: { emits: Schema.String } } })
export const whom = Actor.implement(Whom)({
  methods: {
    fn: Method.implement(Whom.methods.fn)({
      calls: { f: Call.one(FnLatch) },
      on: { start: ({ argument, request }) => [request.f({ note: argument.note })], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    }),
    hears: Method.implement(Whom.methods.hears)({
      calls: { f: Call.one(Call.handled(FnLatchIn, { on: { start: ({ callee, send }) => [send(callee, "hi")] } })) },
      on: { start: ({ argument, request }) => [request.f({ note: argument.note })], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    }),
    me: ({ caller, emit, succeed }) => [emit(JSON.stringify(caller)), succeed("done")],
    // (the same, then never ending: its caller goes away)
    wait: Method.implement(Whom.methods.wait)({ on: { start: ({ caller, emit }) => [emit(JSON.stringify(caller))] } })
  }
})
/** A function's worker that owns a call it makes (DR-7, DR-8): it notes its own id in `note`, calls `fnlatchin` (note
 *  `<note>-in`), and, once its latch `<note>-go` is released, sends that call one element marked
 *  `x-shem-test-await-owned` (sent awaited, traced, so that a held input agent keeps it under way), answering the call's
 *  result, or why it has none; or, `interrupt`, interrupts that call instead, answering "interrupted". */
export const FnOwner = Fn.define("fnowner", { argument: { note: Schema.String, interrupt: Schema.Boolean }, result: Schema.String })
export const fnOwner = Fn.implement(FnOwner)(({ note, interrupt }) => Effect.gen(function* () {
  yield* (Actor.client(HbNote)({ name: note }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>)
  if (interrupt) {
    const call = yield* Effect.forkChild(Ch.runDrain(Ch.pipeTo(Ch.never as never, Fn.client(FnLatchIn)({ note: `${note}-in` }) as never)) as Effect.Effect<unknown, unknown>)
    yield* latchedOn(`${note}-go`)
    yield* Fiber.interrupt(call)
    return "interrupted"
  }
  const sent = Ch.concat(Ch.fromEffect(Effect.as(latchedOn(`${note}-go`), "x-shem-test-await-owned")), Ch.never)
  const exit = yield* Effect.exit(Ch.runDrain(Ch.pipeTo(sent as never, Fn.client(FnLatchIn)({ note: `${note}-in` }) as never)) as Effect.Effect<string, unknown>)
  return Exit.isSuccess(exit) ? exit.value : `failed: ${Cause.pretty(exit.cause).split("\n")[0]}`
}).pipe(Effect.orDie)).pipe(Layer.provide(ShemProvider.remote({ actors: [HbNote], functions: [FnLatchIn] })))
/** A function's worker that waits on an actor call that never ends of itself (DR-10): it notes its own id in `note`,
 *  calls `hangs.hang` on `run`'s hangs actor, and answers how that call ended: "ok <n>", "interrupted" or "failed". */
export const FnWaiter = Fn.define("fnwaiter", { argument: { note: Schema.String, run: Schema.Number }, result: Schema.String })
export const fnWaiter = Fn.implement(FnWaiter)(({ note, run }) => Effect.gen(function* () {
  yield* (Actor.client(HbNote)({ name: note }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>)
  const exit = yield* Effect.exit(Actor.client(Hangs)({ run }).hang() as unknown as Effect.Effect<number, unknown>)
  return Exit.isSuccess(exit) ? `ok ${exit.value}` : Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failed"
})).pipe(Layer.provide(ShemProvider.remote({ actors: [HbNote, Hangs] })))
/** An actor that calls `hrcounter.next` on the id it is given by its key, spelled as given (scripts/deletion-replay.mjs,
 *  DR-3: no agent is made for an id never created, nor for a key spelled otherwise than its definition spells it).
 *  Answers "ok <n>", "interrupted" or "failed". `pair` calls `key`'s and `other`'s in one turn, in that order, and
 *  answers both, space-separated (DR-5: a send its agent's presence cache answered, replayed from a snapshot). */
export const IdCaller = Actor.define("idcaller", { make: { run: Schema.Number }, methods: {
  call: { argument: { key: Schema.String }, result: Schema.String },
  fn: { argument: { note: Schema.String }, result: Schema.String },
  pair: { argument: { key: Schema.String, other: Schema.String }, result: Schema.String } } })
// (`fn`: calls `fnlatchin` with that note, sending it nothing, and answers "ok <its result>", "interrupted" or "failed": DR-6, an actor owns
// the function calls it starts, Invariant R)
const told = (response: Exit.Exit<number, unknown>) => Exit.isSuccess(response) ? `ok ${response.value}` : Cause.hasInterruptsOnly(response.cause) ? "interrupted" : "failed"
export const idCaller = Actor.implement(IdCaller)({
  methods: {
    call: Method.implement(IdCaller.methods.call)({
      calls: { next: Call.one(HrCounter.methods.next) },
      on: {
        start: ({ argument, request }) => [request.next(undefined, { actor: "hrcounter", key: argument.key } as never)],
        response: { next: ({ response, succeed }) => [succeed(told(response as never))] }
      }
    }),
    fn: Method.implement(IdCaller.methods.fn)({
      // (`fnlatchin`, a function that receives, though nothing is sent it: only such a call has an input agent (ticket
      // 32's A.4), whose closing gate, with this actor's `release`, DR-6 checks)
      calls: { latch: Call.one(Call.handled(FnLatchIn, { on: { start: () => [] } })) },
      on: {
        start: ({ argument, request }) => [request.latch({ note: argument.note })],
        response: { latch: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `ok ${response.value}` : Cause.hasInterruptsOnly(response.cause) ? "interrupted" : "failed")] }
      }
    }),
    pair: Method.implement(IdCaller.methods.pair)({
      state: Schema.Struct({ a: Schema.String, b: Schema.String }),
      calls: { a: Call.one(HrCounter.methods.next), b: Call.one(HrCounter.methods.next) },
      on: {
        start: ({ argument, request }) => ({ state: { a: "", b: "" }, do: [request.a(undefined, { actor: "hrcounter", key: argument.key } as never), request.b(undefined, { actor: "hrcounter", key: argument.other } as never)] }),
        response: {
          a: ({ response, state, succeed }) => state.b !== "" ? [succeed(`${told(response as never)} ${state.b}`)] : { state: { ...state, a: told(response as never) } },
          b: ({ response, state, succeed }) => state.a !== "" ? [succeed(`${state.a} ${told(response as never)}`)] : { state: { ...state, b: told(response as never) } }
        }
      }
    })
  }
})
/** A call its worker completed to an agent deleted since (scripts/deletion-replay.mjs, DR-1): `hrcounter.next` on the
 *  id `key` (its call inbox deleted once the call has ended), then parked on a Golem promise of its own, its id in
 *  `<note>-promise` (`releasepromise` completes it), its worker's id in `note`, so that the check can stall and resume
 *  it with no call under way once that inbox is gone. Answers how the call ended. */
export const ReplayCheck = Fn.define("replaycheck", { argument: { key: Schema.String, note: Schema.String }, result: Schema.String })
export const replayCheck = Fn.implement(ReplayCheck)(({ key, note }) => Effect.gen(function* () {
  yield* (Actor.client(HbNote)({ name: note }).set({ text: String(process.env.GOLEM_AGENT_ID) }) as Effect.Effect<void>)
  const exit = yield* Effect.exit(Actor.fromId(HrCounter)({ actor: "hrcounter", key }).next() as never as Effect.Effect<number, unknown>)
  const id = yield* Agents.Promises.create
  const text = JSON.stringify({ hi: String(id.agentId.componentId.uuid.highBits), lo: String(id.agentId.componentId.uuid.lowBits), agent: id.agentId.agentId, at: String(id.oplogIdx) })
  yield* (Actor.client(HbNote)({ name: `${note}-promise` }).set({ text }) as Effect.Effect<void>)
  // (awaited to its completion, never interrupted: an interrupted promise await can hang a later replay, decision 692)
  yield* Effect.uninterruptible(Agents.Promises.await(id))
  return Exit.isSuccess(exit) ? `ok ${exit.value}` : Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : `failed: ${Cause.pretty(exit.cause).split("\n")[0]}`
}).pipe(Effect.orDie)).pipe(Layer.provide(ShemProvider.remote({ actors: [HrCounter, HbNote] })))
/** Ticket 18: a function call through the router that its caller leaves is interrupted, as `Http.handler` interrupts an
 *  aborted request's: `fnhang` never ends, and reports to a `TriggerLog` agent that it started, and that it was
 *  interrupted. */
export const FnHang = Fn.define("fnhang", { argument: { run: Schema.String }, result: Schema.Number })
export const fnHang = Fn.implement(FnHang)(({ run }) => Effect.gen(function* () {
  const log = yield* TriggerLog.client.get({ run })
  yield* log.add({ entry: JSON.stringify({ started: true, agent: String(process.env.GOLEM_AGENT_ID) }) })
  return yield* Effect.never.pipe(Effect.onInterrupt(() => Effect.orDie(log.add({ entry: JSON.stringify({ interrupted: true }) }))))
}).pipe(Effect.scoped, Effect.orDie))

/** G52 in Shem (scripts/await-watch.mjs): `fnhang`, but its run blocked in a Golem promise of its own that nothing
 *  completes (`Promises.await`), as a run waiting on its caller's room is. It reports to `TriggerLog(run)` that it
 *  started, with its worker's agent id, and that it was interrupted. Its await is interruptible on purpose, the one
 *  example of the hazard the guide warns of: a handler's own promise await that Shem interrupts stays open (G52) and
 *  can hang a later replay of its worker (G69, decision 692); a handler should complete its promise instead. */
export const FnAwaitHang = Fn.define("fnawaithang", { argument: { run: Schema.String }, result: Schema.Number })
export const fnAwaitHang = Fn.implement(FnAwaitHang)(({ run }) => Effect.gen(function* () {
  const log = yield* TriggerLog.client.get({ run })
  yield* log.add({ entry: JSON.stringify({ started: true, agent: String(process.env.GOLEM_AGENT_ID) }) })
  const id = yield* Agents.Promises.create
  return yield* Agents.Promises.await(id).pipe(Effect.as(0), Effect.onInterrupt(() => Effect.orDie(log.add({ entry: JSON.stringify({ interrupted: true }) }))))
}).pipe(Effect.scoped, Effect.orDie))

/** G52 in Shem, a run waiting for room (scripts/await-watch.mjs's room case): `fnflood` reports to `TriggerLog(run)` that
 *  it started, with its worker's agent id (its first element, "started"), then emits elements of 1,000 characters
 *  for good, so a caller that stops reading has it wait for room, in a Golem promise its caller's poll completes.
 *  `fnfloodread` (reporting to `TriggerLog(run)` as `fnawaithang` does) reads one element of `fnflood` on
 *  `<run>-inner`, then none more, for good. */
export const FnFlood = Fn.define("fnflood", { argument: { run: Schema.String }, emits: Schema.String, result: Schema.Number })
export const fnFlood = Fn.implement(FnFlood)(({ run }) => Ch.concat(
  Ch.fromEffect(Effect.as(Effect.orDie(Effect.scoped(Effect.flatMap(TriggerLog.client.get({ run }), (log: any) => log.add({ entry: JSON.stringify({ started: true, agent: String(process.env.GOLEM_AGENT_ID) }) }) as Effect.Effect<void, unknown>))), "started")),
  Ch.fromTransform(() => Effect.sync(() => { let n = 0; return Effect.sync(() => `${n++}:`.padEnd(1_000, "x")) }))) as never)
export const FnFloodRead = Fn.define("fnfloodread", { argument: { run: Schema.String }, result: Schema.Number })
export const fnFloodRead = Fn.implement(FnFloodRead)(({ run }) => Effect.gen(function* () {
  const log = yield* TriggerLog.client.get({ run })
  yield* log.add({ entry: JSON.stringify({ started: true, agent: String(process.env.GOLEM_AGENT_ID) }) })
  const pull = yield* Ch.toTransform(Fn.client(FnFlood)({ run: `${run}-inner` }) as never as import("effect").Channel.Channel<string, unknown, number>)(Effect.never as never, yield* Effect.scope) as Effect.Effect<Pull.Pull<string, unknown, unknown>>
  yield* pull
  return yield* Effect.never.pipe(Effect.as(0), Effect.onInterrupt(() => Effect.orDie(log.add({ entry: JSON.stringify({ interrupted: true }) }))))
}).pipe(Effect.scoped, Effect.orDie)).pipe(Layer.provide(ShemProvider.remote({ functions: [FnFlood] })))

/** Tickets 21 and 25: a call through the router triggered at a time (`Prefer: respond-async` and `Trigger-At`) is kept by
 *  Golem until it runs. `stamp` (served at `/fn/stamp`) reports each run to a `TriggerLog` agent: what it was given, its
 *  key, its worker agent and when it ran; `marker.mark` calls it (its key derived from the invocation's: the first
 *  request's, `Idempotency.derive(key, "mark", "request", 0)`). */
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
/** The queued-call listing's hold (ticket 602, scripts/calls.mjs's golem-calls-queued): `bump`'s first turn of an
 *  instance spins `spins` million rounds of computing (no host call and no clock, as `turnonce`'s spin: a handler is
 *  pure; about 0.1 s a million in Golem's JavaScript runtime), a cap the check sets long and never waits out, since it
 *  deletes the agent once it has seen the triggers sent meanwhile queued in Golem's invocation queue; later turns
 *  count at once. An actor's turn cannot await, so this spin is the only way a turn holds Golem's queue. `count` reads
 *  the count. */
export const TurnHold = Actor.define("turnhold", { make: { run: Schema.String }, methods: { bump: { argument: { spins: Schema.Number }, result: Schema.Number }, count: { result: Schema.Number } } })
let held = false
const holding = (spins: number) => {
  if (held) return false
  held = true
  let x = 0
  for (let m = 0; m < spins; m++) for (let k = 0; k < 1_000_000; k++) x = (x * 31 + k) | 0
  return x === 0.5
}
export const turnHold = Actor.implement(TurnHold)({
  state: Schema.Number,
  methods: {
    bump: ({ argument, state, succeed }) => { const n = state + (holding(argument.spins) ? 2 : 1); return { state: n, do: [succeed(n)] } },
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

/** Decision 635's parity fixture (scripts/end-parity.mjs, the table code/shem/test/end-parity.json): ends as its
 *  argument asks, a result, an error, interrupted, a defect, or an `Unavailable` of the reason given, which, met in a
 *  user's code, is passed on (`via: "callee"`, `ran: true`), as core's, Cloudflare's and Cluster's fixtures do. */
export const EndParity = Fn.define("endparity", { argument: { end: Schema.String, reason: Schema.optional(Schema.Unknown), ran: Schema.optional(Schema.Boolean) }, result: Schema.String, error: Schema.String })
export const endParity = Fn.implement(EndParity)(({ end, reason, ran }) =>
  end === "result" ? Effect.succeed("ok")
    : end === "error" ? Effect.fail("bad")
    : end === "interrupted" ? Effect.interrupt
    : end === "unavailable" ? Effect.die(new ShemProvider.Unavailable({ kind: "function", name: "endparity-inner", reason, ran: ran === true } as never))
    : Effect.die(new Error("boom")))
export const Stamp = Fn.define("stamp", { argument: { run: Schema.String, n: Schema.Number }, result: Schema.Number })
export const stamp = Fn.implement(Stamp)(({ run, n }) => Effect.gen(function* () {
  const key = Option.getOrUndefined(yield* Effect.serviceOption(Idempotency.IdempotencyKey))
  const log = yield* TriggerLog.client.get({ run })
  yield* log.add({ entry: JSON.stringify({ n, key, agent: String(process.env.GOLEM_AGENT_ID), at: Date.now() }) })
  return n
}).pipe(Effect.scoped, Effect.orDie))
/** The old part's nested refusal (scripts/old-agents.mjs's old-agent-skew-nested-refused): a function that cancels an
 *  actor's timer, ordinary user code, run against the skew build's alarmrun, whose agent speaks the previous protocol:
 *  its answer, the cancel's, or the refusal it meets. */
export const CancelTimer = Fn.define("canceltimer", { argument: { actor: Schema.String, key: Schema.String, method: Schema.String, timer: Schema.String }, result: Schema.String })
export const cancelTimerFn = Fn.implement(CancelTimer)(({ actor, key, method, timer }) =>
  Effect.map(Invocation.cancelTimer({ actor: { actor, key }, method, timer }), (c) => JSON.stringify(c)))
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

/** Ticket 32's A.4 (scripts/fn-cancel.mjs): a function that does not receive, cancelled through the promise its worker
 *  awaits. `fnsleep` reports to `TriggerLog(run)` that it started (its worker's agent id), then sleeps `millis`, in
 *  steps of `step` ms (0: one sleep, long enough that Golem suspends its worker), and reports when it was interrupted
 *  (its worker's agent id too, for an interrupt that lands before its start's report does), or that it ended; `sleeper.nap` calls it, so its cancel comes from an actor (its own invocation cancelled). */
export const FnSleep = Fn.define("fnsleep", { argument: { run: Schema.String, millis: Schema.Number, step: Schema.Number }, result: Schema.Number })
export const fnSleep = Fn.implement(FnSleep)(({ run, millis, step }) => Effect.gen(function* () {
  const log = yield* TriggerLog.client.get({ run })
  const nap = step > 0 ? Effect.repeat(Effect.sleep(Duration.millis(step)), { times: Math.max(0, Math.ceil(millis / step) - 1) }) : Effect.sleep(Duration.millis(millis))
  // (its start's report inside the interrupt's too: a cancel that lands while it reports its start, as an early one
  // does on a pooled worker, which begins at once, is reported interrupted, not lost, fn-cancel-early)
  yield* Effect.onInterrupt(Effect.andThen(log.add({ entry: JSON.stringify({ started: true, agent: String(process.env.GOLEM_AGENT_ID), at: Date.now() }) }), nap),
    () => Effect.orDie(Effect.flatMap(Effect.sync(() => Date.now()), (at) => log.add({ entry: JSON.stringify({ interrupted: true, agent: String(process.env.GOLEM_AGENT_ID), at }) }))))
  yield* log.add({ entry: JSON.stringify({ done: true, at: Date.now() }) })
  return millis
}).pipe(Effect.scoped, Effect.orDie))
/** The mid-call bound's frozen worker (`scripts/mid-call.mjs`, decision 719, ticket 81): a run that keeps its worker
 *  busy in its own code for `ms`, no fiber of it running meanwhile (its run's watch and its poller included), as a run
 *  frozen in a Golem host call that never returns is (ticket 81's run r5), then answers how long it was. The clock is
 *  read once every million steps, each read a host call Golem records, as `hbreader`'s spin does. */
export const FnFreeze = Fn.define("fnfreeze", { argument: { ms: Schema.Number }, result: Schema.Number })
export const fnFreeze = Fn.implement(FnFreeze)(({ ms }) => Effect.sync(() => {
  const t = Date.now()
  let x = 0, now = t
  while (now - t < ms) { for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; now = Date.now() }
  return now - t + (x === -1 ? 1 : 0)
}))
/** A caller in a function's worker (`scripts/mid-call.mjs`'s MC-4 and MC-5, ticket 144): it calls `fnfreeze` (`fn`
 *  "freeze", its worker busy from its first instant for `ms`) or `fnsleep` (`fn` "sleep", a live run of `ms`) and answers
 *  how that call ended, "ok <its result>" or "failed: <its failure>", and after how long, "<text> after <ms> ms". */
export const FnVia = Fn.define("fnvia", { argument: { fn: Schema.String, ms: Schema.Number, run: Schema.String }, result: Schema.String })
export const fnVia = Fn.implement(FnVia)(({ fn, ms, run }) => Effect.gen(function* () {
  const t = Date.now()
  const exit = fn === "freeze" ? yield* Effect.exit(Fn.client(FnFreeze)({ ms })) : yield* Effect.exit(Fn.client(FnSleep)({ run, millis: ms, step: 0 }))
  const text = Exit.isSuccess(exit) ? `ok ${exit.value}` : `failed: ${Cause.pretty(exit.cause).split("\n")[0]}`
  return `${text} after ${Date.now() - t} ms`
})).pipe(Layer.provide(ShemProvider.remote({ functions: [FnFreeze, FnSleep] })))
export const Sleeper = Actor.define("sleeper", { make: { run: Schema.String }, methods: { nap: { argument: { run: Schema.String, millis: Schema.Number, step: Schema.Number }, result: Schema.Number } } })
export const sleeper = Actor.implement(Sleeper)({
  methods: {
    nap: Method.implement(Sleeper.methods.nap)({
      calls: { s: Call.one(FnSleep) },
      on: {
        start: ({ argument, request }) => [request.s(argument)],
        response: { s: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
/** An actor's call of a function (`scripts/mid-call.mjs`'s MC-11 and MC-12, ticket 146): its turn calls `fnfreeze`
 *  (`fn` "freeze", its worker busy from its first instant for `ms`) or `fnsleep` (`fn` "sleep", a live run of `ms`) and
 *  answers how that call ended, "ok <its result>" or "failed: <its failure>". A handler reads no clock: the router's
 *  caller times it. */
export const ActVia = Actor.define("actvia", { make: { run: Schema.String }, methods: { via: { argument: { fn: Schema.String, ms: Schema.Number, run: Schema.String }, result: Schema.String } } })
export const actVia = Actor.implement(ActVia)({
  methods: {
    via: Method.implement(ActVia.methods.via)({
      calls: { freeze: Call.one(FnFreeze), sleep: Call.one(FnSleep) },
      on: {
        start: ({ argument, request }) => [argument.fn === "freeze" ? request.freeze({ ms: argument.ms }) : request.sleep({ run: argument.run, millis: argument.ms, step: 0 })],
        response: {
          freeze: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `ok ${response.value}` : `failed: ${Cause.pretty(response.cause).split("\n")[0]}`)],
          sleep: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `ok ${response.value}` : `failed: ${Cause.pretty(response.cause).split("\n")[0]}`)]
        }
      }
    })
  }
})

/** Ticket 71's `triggerAt` made inside an agent (scripts/timers.mjs): `intimer`, run in a worker, makes a timed call
 *  of `marker.mark` (kept among the marker's own timers, decision 504) or of `stamp` (kept by its own worker), and
 *  answers its timer's reference, JSON, which the router's cancel route takes. */
export const InTimer = Fn.define("intimer", { argument: { run: Schema.String, n: Schema.Number, delay: Schema.Number, to: Schema.Literals(["actor", "fn"]) }, result: Schema.String })
export const inTimer = Fn.implement(InTimer)(({ run, n, delay, to }) => {
  const at = new Date(Date.now() + delay)
  const made = to === "actor" ? Actor.client(Marker)().mark.triggerAt(at, { run, n }) : Fn.client(Stamp).triggerAt(at, { run, n })
  return Effect.map(made as Effect.Effect<unknown>, (ref) => JSON.stringify(ref))
}).pipe(Layer.provide(stamp), Layer.provide(ShemProvider.remote({ actors: [Marker] })))

/** The stream bound's checks (scripts/held-bound.mjs, as code/shem-cluster/test/held-bound.ts on Cluster): a tally of
 *  how many elements the pours have answered, by name. */
export const HbTally = Actor.define("hbtally", { make: { name: Schema.String }, methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
export const hbtally = Actor.implement(HbTally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
/** Exactly once for outside retries (scripts/outside-retry.mjs): `go` counts each run in the tally `once-<name>`
 *  (`HbTally`), emits 1, sleeps `millis`, then emits 2 and ends "done"; a retry with the same idempotency key must not
 *  add to the tally. */
export const Once = Actor.define("once", { make: { run: Schema.Number }, methods: { go: { argument: { name: Schema.String, millis: Schema.Number, pad: Schema.optional(Schema.String) }, emits: Schema.Number, result: Schema.String } } })
export const once = Actor.implement(Once)({
  methods: {
    go: Method.implement(Once.methods.go)({
      calls: { add: Call.one(HbTally.methods.add), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, emit, request, trigger }) => [trigger.add({ by: 1 }, Actor.idFor(HbTally)({ name: `once-${argument.name}` })), emit(1), request.t({ millis: argument.millis })],
        response: { t: ({ emit, succeed }) => [emit(2), succeed("done")] }
      }
    })
  }
})
/** Decision 391's parity for an attach during a long turn (scripts/attach-long-turn.mjs, as shem/test/receipt-retention.ts's
 *  RR16): `next` counts, `spin` computes `rounds` rounds of a million steps of arithmetic, pure (no clock, no
 *  randomness, no host call: its agent busy the whole turn). A handler is pure, and the engine may evaluate it more
 *  than once for a turn (a one-turn method's twice, evolve and outputs), so a handler that read the clock ran its
 *  loop once per evaluation, a 300 s spin 600 s (ticket 32's clock repro, 2026-12-21); the checks time it from
 *  outside, and scripts/handler-purity.mjs keeps every test app's handlers from reading a clock. `steps` (ticket 392)
 *  is one call of many turns, each a spin, each turn after the first begun by a timer's answer (a wire, so a sign of
 *  life), so it awaits within the mid-call bound however long it runs. Its turns end by the clock, not by a count that
 *  stretches under load: turn `k` spins until `start + first + k * step` (absolute, so a second evaluation of the turn
 *  ends at the same time and the evaluation count does not stretch it), reading the clock once a round. Its result is
 *  the longest turn it measured, ms: the check fails by name if that ever passes the bound, so its own overrun is never
 *  taken for the provider's fault. `spinTo`: one turn that never awaits, spinning until the clock reads `until`
 *  (absolute, so its length is fixed under any load and any evaluation count), its result the time it stopped. A
 *  clock read is no awaited host call: no beat (src/turn-beat.ts's `hostStep` wraps Golem's client calls only) and no
 *  write to the call's inbox, so it gives no sign of life. These two are the handlers handler-purity.mjs lets read the
 *  clock (`ALLOWED`). `spin` and `spinTo`, turns that never await, past the bound are taken as gone (ticket 392's
 *  law, amending decision 517). */
export const LongTurn = Actor.define("longturn", { make: { run: Schema.String }, methods: { next: { result: Schema.Number }, spin: { argument: { rounds: Schema.Number }, result: Schema.Number }, steps: { argument: { start: Schema.Number, first: Schema.Number, step: Schema.Number, steps: Schema.Number }, result: Schema.Number }, spinTo: { argument: { until: Schema.Number }, result: Schema.Number } } })
/** `rounds` rounds of a million steps of arithmetic, pure: what a turn of `longturn` computes. */
const spinRounds = (rounds: number): number => {
  let x = 0
  for (let n = 0; n < rounds; n++) for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003
  return x
}
/** Rounds until the clock reads `until` (one read a round, about 0.4 s): the time it stopped. */
const spinUntil = (until: number): number => {
  let now = Date.now()
  while (now < until) { if (spinRounds(1) < 0) return -1; now = Date.now() }
  return now
}
/** `longturn.steps` (its own constant, so handler-purity.mjs's exemption names this handler alone). */
const longTurnSteps = Method.implement(LongTurn.methods.steps)({
  state: Schema.Struct({ turn: Schema.Number, longest: Schema.Number }),
  calls: { t: Call.one(Timer.Sleep) },
  on: {
    start: ({ argument, request, succeed }) => {
      // (a turn's silence is at most its end less the earliest it could begin, the last deadline: the same however
      // many times the turn is evaluated, each ending at its deadline)
      const took = spinUntil(argument.start + argument.first) - argument.start
      return { state: { turn: 1, longest: took }, do: [argument.steps <= 1 ? succeed(took) : request.t({ millis: 1 })] }
    },
    response: {
      t: ({ argument, state, request, succeed }) => {
        const last = argument.start + argument.first + (state.turn - 1) * argument.step
        const longest = Math.max(state.longest, spinUntil(last + argument.step) - last)
        return state.turn + 1 >= argument.steps ? [succeed(longest)] : { state: { turn: state.turn + 1, longest }, do: [request.t({ millis: 1 })] }
      }
    }
  }
})
/** `longturn.spinTo` (its own constant, so handler-purity.mjs's exemption names this handler alone). */
const longTurnSpinTo = Method.implement(LongTurn.methods.spinTo)({
  on: { start: ({ argument, succeed }) => [succeed(spinUntil(argument.until))] }
})
export const longTurn = Actor.implement(LongTurn)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    spin: ({ argument, succeed }) => {
      const x = spinRounds(argument.rounds)
      // (x used, or the bundler drops the loop)
      return [succeed(x < 0 ? -1 : argument.rounds)]
    },
    steps: longTurnSteps,
    spinTo: longTurnSpinTo
  }
})
/** `pour`: `first` elements of `size` characters at its start, then, for each `{ count, size }` it receives, `count`
 *  more; each turn adds what it answered to the tally named `name`. `ping`: answers at once. */
export const HbTap = Actor.define("hbtap", { make: { run: Schema.Number }, methods: {
  pour: { argument: { name: Schema.String, first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ping: { result: Schema.String },
  // (`burst`: `n` elements of `size` characters in one turn, the `i`th starting `i:`, then `n`: scripts/throughput.mjs)
  burst: { argument: { n: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.Number },
  // (`whole`: the same characters as `burst`'s elements, in one result: throughput.mjs's reference, measured beside it)
  whole: { argument: { n: Schema.Number, size: Schema.Number }, result: Schema.String } } })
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
    }),
    whole: ({ argument, succeed }) => [succeed(Array.from({ length: argument.n }, (_, i) => `${i}:`.padEnd(argument.size, "x")).join(""))]
  }
})
/** A note, by name: the text last set (HB-C1 and HB-C2: the worker a run of `hbgen` runs in). */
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

/** The input bound's checks (scripts/input-bound.mjs, ticket 111): `pour` echoes each element it receives `times`
 *  times, adding 1 to the tally `name` for each turn applied. A caller that does not read holds the actor back once it holds the output
 *  bound, so the elements behind wait in the actor, unapplied (its `waiting`), and the input bound holds their sender. */
export const IbEcho = Actor.define("ibecho", { make: { run: Schema.Number }, methods: {
  pour: { argument: { name: Schema.String, times: Schema.Number }, receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
export const ibecho = Actor.implement(IbEcho)({
  methods: {
    pour: Method.implement(IbEcho.methods.pour)({
      calls: { add: Call.one(HbTally.methods.add) },
      on: { received: ({ argument, element, trigger, emit }) => [...Array.from({ length: argument.times }, () => emit(element)), trigger.add({ by: 1 }, Actor.idFor(HbTally)({ name: argument.name }))] }
    })
  }
})
/** Takes its first element, then waits for `gate.wait` (its run's gate, opened by the check), then takes the rest; once
 *  it has taken `n` it adds how many it took to the tally `name` and answers it. It decides when it has heard enough:
 *  "A caller sends no end of input, so a receiving callee decides when it has heard enough" (Shem's guide, Defining),
 *  so a callee that waited for its input's end would never answer (ticket 111's IB-G3 hang, 2026-12-27). Its pull
 *  is not put under `orDie`: its answer is the pull's Done, which an `orDie` over the pull made a defect,
 *  so the run died having taken all n, and its caller heard a bare Interrupt (ib-all, 2026-12-27, ticket 177). */
export const IbSlow = Fn.define("ibslow", { argument: { run: Schema.Number, name: Schema.String, n: Schema.Number }, receives: Schema.String, result: Schema.Number })
export const ibSlow = Fn.implement(IbSlow)(({ run, name, n: enough }) => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.succeed(Effect.gen(function* () {
  let n = 0
  while (n < enough) {
    yield* Effect.orDie(input)
    n++
    if (n === 1) yield* (Actor.client(Gate)({ run }).wait() as Effect.Effect<string>)
  }
  yield* (Actor.client(HbTally)({ name }).add({ by: n }) as Effect.Effect<void>)
  return yield* Cause.done(n)
}))) as never).pipe(Layer.provide(ShemProvider.remote({ actors: [HbTally, Gate] })))
/** A sender in Effect code, in a function's worker: `n` elements of `size` characters, each counted in the tally
 *  `<name>-pulled` as its caller's channel pulls it, which it does only while the callee has room (the input bound).
 *  `to` "actor": to `ibecho.pour`, of which it reads one element and then nothing (it waits until interrupted);
 *  "function": to `ibslow`, told to take all `n`, run to its end; it answers "done <ibslow's answer>". */
export const IbFeed = Fn.define("ibfeed", { argument: { run: Schema.Number, name: Schema.String, n: Schema.Number, size: Schema.Number, to: Schema.Literals(["actor", "function"]) }, result: Schema.String })
export const ibFeed = Fn.implement(IbFeed)(({ run, name, n, size, to }) => Effect.scoped(Effect.gen(function* () {
  let i = 0
  // (its first element names the wait log `<name>-wait`, where its sender records each wait at the bound, traced only:
  // what IB-G2 and IB-G3 read to tell a sender held at the bound from one only slow, ticket 111)
  const up = Effect.suspend(() => i >= n ? Cause.done() : Effect.as(Actor.client(HbTally)({ name: `${name}-pulled` }).add({ by: 1 }) as Effect.Effect<void>,
    (i === 0 ? `${i++}:x-shem-test-wait-log: ${name}-wait;` : `${i++}:`).padEnd(size, "x")))
  const scope = yield* Effect.scope
  if (to === "actor") {
    const call = Actor.client(IbEcho)({ run }).pour({ name, times: 1 }) as never as import("effect").Channel.Channel<string, unknown, number, string>
    const pull = yield* (Ch.toTransform(call)(up as never, scope) as Effect.Effect<Pull.Pull<string, unknown, unknown>>)
    yield* pull
    return yield* Effect.never
  }
  const call = Fn.client(IbSlow)({ run, name, n }) as never as import("effect").Channel.Channel<never, unknown, number, string>
  const pull = yield* (Ch.toTransform(call)(up as never, scope) as Effect.Effect<Pull.Pull<never, unknown, unknown>>)
  const e = yield* Effect.exit(pull)
  if (Exit.isFailure(e) && Pull.isDoneCause(e.cause)) {
    const answer = Pull.doneExitFromCause(e.cause)
    if (Exit.isSuccess(answer)) return `done ${String(answer.value)}`
  }
  return `ended: ${String(Exit.isFailure(e) ? e.cause : "an element")}`.slice(0, 300)
}).pipe(Effect.orDie))).pipe(Layer.provide(ShemProvider.remote({ actors: [HbTally, IbEcho], functions: [IbSlow] })))

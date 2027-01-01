/**
 * Ticket 32's actor, `t32desk` (test/ticket32.ts's checks, and its runner process, test/ticket32-runner.ts, which
 * T32-21 kills): a counter, and methods that emit, sleep on a timer, count their own runs, or compute for a while.
 */
import { Schema } from "effect"
import { Actor, Call, Method, Timer } from "shem"

export const Desk = Actor.define("t32desk", {
  methods: {
    next: { result: Schema.Number },
    other: { result: Schema.String },
    slow: { argument: Schema.Struct({ millis: Schema.Number }), result: Schema.Number },
    count: { argument: Schema.Struct({ to: Schema.Number }), emits: Schema.Number, result: Schema.String },
    drip: { argument: Schema.Struct({ millis: Schema.Number }), emits: Schema.Number, result: Schema.String },
    trickle: { argument: Schema.Struct({ millis: Schema.Number }), emits: Schema.Number, result: Schema.String },
    once: { argument: Schema.Struct({ millis: Schema.Number }), result: Schema.Number },
    spin: { argument: Schema.Struct({ rounds: Schema.Number }), result: Schema.Number },
    spinTo: { argument: Schema.Struct({ until: Schema.Number }), result: Schema.Number }
  }
})
/** A million steps of arithmetic, pure: a round of `spin`. */
const spinRound = (): number => { let x = 0; for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; return x }
/** `t32desk.spinTo`: rounds until the clock reads `until` (absolute, so every evaluation of the turn ends then), the
 *  time it stopped; its own constant, so handler-purity.mjs's exemption names this handler alone (ticket 405). */
const deskSpinTo = Method.implement(Desk.methods.spinTo)({
  on: { start: ({ argument, succeed }) => { let now = Date.now(); while (now < argument.until) { if (spinRound() < 0) break; now = Date.now() } return [succeed(now)] } }
})
export const desk = Actor.implement(Desk)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    other: Method.implement(Desk.methods.other)({ on: { start: ({ succeed }) => [succeed("other")] } }),
    slow: Method.implement(Desk.methods.slow)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => [request.t({ millis: argument.millis })], response: { t: ({ succeed }) => [succeed(42)] } }
    }),
    count: Method.implement(Desk.methods.count)({
      on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] }
    }),
    // (1, then 2 and the end once its timer fires: a caller attached as it starts takes 1 before 2 is there)
    drip: Method.implement(Desk.methods.drip)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, emit, request }) => [emit(1), request.t({ millis: argument.millis })], response: { t: ({ emit, succeed }) => [emit(2), succeed("done")] } }
    }),
    // (1 and 2, then 3 and the end once its timer fires: an HTTP re-attach whose body is unread takes 1, and waits
    // with 2 for room, before 3 is there; T32-18)
    trickle: Method.implement(Desk.methods.trickle)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, emit, request }) => [emit(1), emit(2), request.t({ millis: argument.millis })], response: { t: ({ emit, succeed }) => [emit(3), succeed("done")] } }
    }),
    // (each run counted, by a `next` to itself, then a sleep: T32-14 to T32-16 count the runs by `next` after)
    once: Method.implement(Desk.methods.once)({
      calls: { t: Call.one(Timer.Sleep), n: Call.one(Desk.methods.next) },
      on: { start: ({ argument, request, trigger, self }) => [trigger.n(undefined, self), request.t({ millis: argument.millis })], response: { t: ({ succeed }) => [succeed(7)] } }
    }),
    // (a long turn: `rounds` rounds of pure arithmetic, no clock, no host call (a handler is pure, and may be
    // evaluated more than once for a turn); T32-17 times it from outside)
    spin: ({ argument, succeed }) => { let x = 0; for (let n = 0; n < argument.rounds; n++) for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; return [succeed(x < 0 ? -1 : argument.rounds)] },
    // (a long turn ended by the clock at its deadline: T32-17's, ticket 405)
    spinTo: deskSpinTo
  }
})

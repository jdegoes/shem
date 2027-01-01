/**
 * The first-call bound's application (`start-bound.ts` and its runner, `start-bound-runner.ts`): an actor, keyed by
 * argument, whose method `go` logs its tag in the process that runs it (`log.ran`) and answers it, so a test sees whether
 * an invocation ever ran here; its method `hang` starts and never answers (the mid-call bound's check, `mid-call-bound.ts`).
 * Ticket 392's (`spin-past-bound.ts`): `spin`, a turn of `rounds` rounds of pure arithmetic that never awaits;
 * `spinTo`, one turn that never awaits, spinning until the clock reads `until` (an absolute deadline, so a second
 * evaluation ends at the same time; a spin sized by calibrated rounds ran 14.6 s of a 70 s target under the suite's
 * load, s392b); and `steps`, one call of `steps` turns, each a spin ended by the clock at an absolute deadline (`start +
 * first + k * step`) and each after the first begun by a timer's answer, its result the longest turn it measured (ms).
 * `spinTo` and `steps` are the two handlers of this file handler-purity.mjs lets read the clock.
 */
import { Schema } from "effect"
import { Actor, Call, Method, Timer } from "shem"

/** The tags of `sbrun.go`'s invocations that ran in this process. */
export const log = { ran: [] as Array<string> }

export const Run = Actor.define("sbrun", { make: { k: Schema.String }, methods: { go: { argument: { tag: Schema.String }, result: Schema.String }, hang: { argument: {}, result: Schema.String }, spin: { argument: { rounds: Schema.Number }, result: Schema.Number }, spinTo: { argument: { until: Schema.Number }, result: Schema.Number }, steps: { argument: { start: Schema.Number, first: Schema.Number, step: Schema.Number, steps: Schema.Number }, result: Schema.Number } } })
/** `rounds` rounds of a million steps of arithmetic, pure. */
const spinRounds = (rounds: number): number => {
  let x = 0
  for (let n = 0; n < rounds; n++) for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003
  return x
}
/** Rounds until the clock reads `until` (one read a round): the time it stopped. */
const spinUntil = (until: number): number => {
  let now = Date.now()
  while (now < until) { if (spinRounds(1) < 0) return -1; now = Date.now() }
  return now
}
/** `sbrun.spinTo` (its own constant, so handler-purity.mjs's exemption names this handler alone). */
const runSpinTo = Method.implement(Run.methods.spinTo)({
  on: { start: ({ argument, succeed }) => [succeed(spinUntil(argument.until))] }
})
/** `sbrun.steps` (its own constant, so handler-purity.mjs's exemption names this handler alone). */
const runSteps = Method.implement(Run.methods.steps)({
  state: Schema.Struct({ turn: Schema.Number, longest: Schema.Number }),
  calls: { t: Call.one(Timer.Sleep) },
  on: {
    start: ({ argument, request, succeed }) => {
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
export const run = Actor.implement(Run)({
  methods: {
    go: Method.implement(Run.methods.go)({
      on: { start: ({ argument, succeed }) => { log.ran.push(argument.tag); return [succeed(argument.tag)] } }
    }),
    hang: Method.implement(Run.methods.hang)({ on: { start: () => [] } }),
    spin: ({ argument, succeed }) => [succeed(spinRounds(argument.rounds) < 0 ? -1 : argument.rounds)],
    spinTo: runSpinTo,
    steps: runSteps
  }
})

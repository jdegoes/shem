/**
 * Policies for invocations, with core semantics that providers implement
 * as deeply as they can (decision 136):
 *
 * - **Timeout**: stop waiting. On a call from Effect code, Effect's own
 *   `Effect.timeout` interrupts the invocation (a provider that cannot
 *   cancel running work still stops waiting); on a function implementation,
 *   `timeout` ends an invocation that runs too long as interrupted.
 * - **Retry**: an Effect `Schedule`. Each attempt is a fresh invocation with
 *   a key derived from the original's, so a server deduplicating by
 *   idempotency key sees attempts as distinct. `Policy.retry(schedule)` for
 *   calls; `retry` on a function implementation for its own failures.
 *   Golem can convert its configured schedules into Effect's.
 *
 * Budgets (`Budget`) and permissions (`Actor.requirements`) are separate
 * capabilities.
 */
import { Duration, Effect, Option, Schedule } from "effect"
import { refuseUnknownKeys } from "./internal/function.js"
import { refuseNonObject, refuseValue, shown } from "./internal/options.js"
import { IdempotencyKey, derive, fresh } from "./Idempotency.js"

/** Options of a function implementation's policy, for failures of type `E`. */
export interface Options<E = unknown> {
  /** End an invocation that runs longer as interrupted. */
  readonly timeout?: Duration.Input
  /** Retry failures on this schedule, each attempt with a derived key (it
   *  sees the failure, of the function's error type; it must not fail or
   *  need services itself). */
  readonly retry?: Schedule.Schedule<unknown, E>
}

/**
 * Refuse a policy that is not one: a key it does not read (a misspelled `timeout`), or a `timeout` that is no
 * duration of zero or more (NaN, a negative number, a malformed string, null, an object that is neither a Duration nor
 * a DurationObject; a DurationObject whose field is NaN, or whose whole is negative),
 * which `apply` read as no time at all or died on at each call (adversarial pass 102); options that are no object
 * (`apply` read a string or null as no policy), or a `retry` that is no `Schedule` (a count, Effect's
 * `{ times }`, null: ignored, or dying at each call; adversarial pass 109).
 */
export const check = (where: string, options: unknown): void => {
  refuseNonObject(where, options)
  refuseUnknownKeys(where, options, ["timeout", "retry"])
  refuseValue(where, "retry", (options as Options | undefined)?.retry, Schedule.isSchedule, "a Schedule (Schedule.recurs(3), say)")
  const t = (options as Options | undefined)?.timeout
  if (t === undefined) return
  const plainObject = typeof t === "object" && t !== null && !Array.isArray(t) && !Duration.isDuration(t)
  // (a DurationObject, `{ seconds: 1 }`, is a duration's input: refused as any object before, and a key it does not
  // read, `{ millis: 20 }`, read by Effect as no time at all; adversarial pass 109)
  const d = typeof t === "number" && Number.isNaN(t) ? undefined : Option.getOrUndefined(Duration.fromInput(t as Duration.Input))
  const negative = d === undefined || Duration.toMillis(d) < 0 || Number.isNaN(Duration.toMillis(d))
  if (plainObject) {
    refuseUnknownKeys(`${where}: timeout`, t, DURATION_FIELDS)
    // (a field may be Infinity, as a number timeout may: Effect reads `{ seconds: Infinity }` as no time limit, as it reads
    // `Infinity`; refused as "not a finite count", adversarial pass 125)
    // (and a field may be negative where the whole is not: `{ seconds: 2, milliseconds: -500 }` is 1.5 seconds, as the
    // tuple `[2, -500000000]` is, which was taken; refused as "not a count of zero or more", adversarial pass 126. A
    // negative field is named only when the whole is negative too)
    for (const [k, x] of Object.entries(t as Record<string, unknown>)) if (x !== undefined && (typeof x !== "number" || Number.isNaN(x) || (negative && x < 0)))
      throw new Error(`${where}: the timeout's ${k} ${String(x)} is not a count of zero or more`)
  }
  if (negative) throw new Error(`${where}: the timeout ${typeof t === "string" ? JSON.stringify(t) : shown(t)} is not a duration (of zero or more)`)
}
/** The fields of Effect's `DurationObject`. */
const DURATION_FIELDS = ["weeks", "days", "hours", "minutes", "seconds", "milliseconds", "microseconds", "nanoseconds"]

/** Apply a policy to one invocation's Effect (providers and implementations). */
export const apply = <A, E, R>(self: Effect.Effect<A, E, R>, options: Options<E>): Effect.Effect<A, E, R> => {
  let attempted = self
  if (options.retry) attempted = retry(options.retry)(attempted)
  if (options.timeout !== undefined) attempted = Effect.flatMap(Effect.timeoutOption(attempted, options.timeout), (o) => o._tag === "Some" ? Effect.succeed(o.value) : Effect.interrupt)
  return attempted
}

/**
 * Retry a call on a schedule, each attempt with a key derived from the
 * call's key (or a fresh one) and the attempt number:
 *
 *     yield* c.charge({ cents: 5 }).pipe(Policy.retry(Schedule.recurs(3)))
 */
// (a schedule that is none is refused when given, and a call that is no Effect, a stream given untyped, when the
// policy is applied: it died at its first element with a TypeError, adversarial pass 109)
export const retry = <Out, In = unknown, SE = never, SR = never>(schedule: Schedule.Schedule<Out, In, SE, SR>) => {
  if (!Schedule.isSchedule(schedule)) throw new Error(`Policy.retry: ${shown(schedule)} is not a Schedule (Schedule.recurs(3), say)`)
  return <A, E extends In, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E | SE, R | SR> => {
    if (!Effect.isEffect(self)) throw new Error("Policy.retry: the call streams; a policy applies to calls that answer one value (retrying a stream would repeat elements its caller has seen): bound a stream with a timer")
    return Effect.flatMap(Effect.service(IdempotencyKey), (key) => {
      const base = key ?? fresh()
      let attempt = 0
      const once = Effect.suspend(() => {
        const n = attempt++
        return Effect.provideService(self, IdempotencyKey, n === 0 ? base : derive(base, "retry", n - 1))
      })
      return Effect.retry(once, schedule)
    })
  }
}

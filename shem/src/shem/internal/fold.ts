/**
 * The common shape of a function that receives: fold what the caller sends
 * into a state until the function has heard enough. A caller sends no end
 * of input (spec §4.3), so the step decides when: it answers the next
 * state, or `Cause.Done(result)` to end the call with that result.
 */
import { Cause, Effect } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"

/** A receiving implementation: `Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n)`. */
export const fold = <S, A, R>(initial: S, step: (state: S, element: A) => S | Cause.Done<R>): Channel.Channel<never, never, R, A, unknown, unknown> =>
  Ch.fromTransform((input: Pull.Pull<A, unknown, unknown>) => Effect.sync(() => {
    let state = initial
    const next: Effect.Effect<never, Cause.Done<R>> = Effect.flatMap(
      // the input has no end of its own (and no errors a caller can send): whatever ends it is a defect
      Effect.orDie(input as Effect.Effect<A, unknown>),
      (a) => Effect.suspend(() => {
        const s = step(state, a)
        if (Cause.isDone(s)) return Effect.fail(s as Cause.Done<R>)
        state = s
        return next
      }))
    return next
  }))

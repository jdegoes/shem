/**
 * The counts kept current from an events stream (ticket 432, decision 1136): each batch of wires a view already
 * receives says whether an actor was created (an `init` wire), and the counts (`COUNTS`) are invalidated, so the
 * sidebar's, the header's and Overview's counts read again. Coalesced: at most one invalidation, so one listing,
 * per `COUNTS_FOLLOW_MS`, the last create in a window counted at its end. Only where the provider's listing wakes
 * nothing and has no cap (`countsFollowStream`, cost.ts's traits); elsewhere nothing is invalidated, and the counts
 * keep their refresh and say their age.
 *
 * One follower for each view that holds a stream: Events (ticket 432), and the Actors list's arrivals (ticket 433).
 * Host-free.
 */
import { Effect, Queue, type Scope, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { countsFollowStream } from "./cost.ts"
import type { ShemEvent } from "./domain.ts"
import { COUNTS, type Provider } from "./live.ts"

/** The shortest time between two count reads a stream causes. */
export const COUNTS_FOLLOW_MS = 2_000

/** A batch's tap: what to run on each batch of wires the view receives. Its coalescing fiber lives in the scope. */
export const countsFollower = (provider: Provider): Effect.Effect<(events: ReadonlyArray<ShemEvent>) => Effect.Effect<void>, never, Reactivity.Reactivity | Scope.Scope> =>
  Effect.gen(function*() {
    if (!countsFollowStream(provider)) return () => Effect.void
    const reactivity = yield* Reactivity.Reactivity
    // (a create waiting is one element; more while it waits change nothing; the throttle lets one through per window)
    const waiting = yield* Queue.sliding<void>(1)
    yield* Stream.fromQueue(waiting).pipe(
      Stream.throttle({ cost: () => 1, units: 1, duration: `${COUNTS_FOLLOW_MS} millis` }),
      // (a read counts every create before it: one still waiting is cleared, as the throttle holds the next it pulled)
      Stream.runForEach(() => Queue.clear(waiting).pipe(Effect.andThen(reactivity.invalidate([COUNTS])))),
      Effect.forkScoped
    )
    return (events) => events.some((e) => e.wire === "init") ? Queue.offer(waiting, undefined).pipe(Effect.asVoid) : Effect.void
  })

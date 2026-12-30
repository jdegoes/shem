// A settle that waits for real I/O (ticket 396). `TestHost.settle`, which every Play step runs, gives a pending fetch
// or Command three quiet macrotasks and then returns with it still in flight ("Drive work that outlasts the macrotask
// grace from the test"). A fetch to a real `shem dev` outlasts that on a slower machine (CI's runners): the step's
// `expect` then reads the frame drawn before the answer ("0 actors, Loading actors…") and fails at once. This waits on
// the readiness signal itself: settle, and again, until no fetch or Command is in flight on the host.
import { Effect } from "effect"
import { TestHost } from "effect/ui/testing"

/** Settles until nothing is in flight on the host's trees; dies naming what still is after `ms`. A pending lazy load
 *  is settle's own to wait for. */
export const settledIo = (ms = 30_000) => Effect.gen(function*() {
  const host = yield* TestHost.TestHost
  for (const end = Date.now() + ms; ;) {
    yield* TestHost.settle
    const flying = host.pending().filter((p) => p._tag !== "Load")
    if (flying.length === 0) return
    if (Date.now() > end) return yield* Effect.die(new Error(`still in flight after ${ms} ms: ${JSON.stringify(flying)}`))
    // (the answer arrives on the network, outside the test scheduler: a real wait for it, then settle again)
    yield* Effect.sleep("10 millis")
  }
})

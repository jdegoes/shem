// A settle that waits for real I/O (ticket 396). `TestHost.settle`, which every Play step runs, gives a pending fetch
// or Command three quiet macrotasks and then returns with it still in flight ("Drive work that outlasts the macrotask
// grace from the test"). A fetch to a real `shem dev` outlasts that on a slower machine (CI's runners): the step's
// `expect` then reads the frame drawn before the answer ("0 actors, Loading actors…") and fails at once. This waits on
// the readiness signal itself: settle, and again, until no fetch or Command is in flight on the host.
//
// `overIo` (ticket 416) makes that the only way a play over real I/O reads: the play it returns has settled its first
// reads, each of its steps waits for the I/O it started, and a read while a fetch or Command is still in flight dies
// naming it. Tests over the fixture make their plays through it (test/unit/plays-over-io.test.ts checks), so a check
// can no longer read a screen drawn before Shem answered. `$SHEM_CONSOLE_LATE_MS` holds every fetch that long first,
// as a slow runner answers: a read that would race then finds its fetch in flight every time.
import { Effect } from "effect"
import { TestHost } from "effect/ui/testing"

const lateMs = Number(process.env.SHEM_CONSOLE_LATE_MS ?? 0)
if (lateMs > 0) {
  const real = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    new Promise((go) => setTimeout(go, lateMs)).then(() => real(input, init))) as typeof globalThis.fetch
}

/** What is in flight on the host's trees, less a lazy load (settle's own to wait for). */
const flying = (host: TestHost.TestHost) => host.pending().filter((p) => p._tag !== "Load")

/** Settles until nothing is in flight on the host's trees; dies naming what still is after `ms`. A pending lazy load
 *  is settle's own to wait for. */
export const settledIo = (ms = 30_000) => Effect.gen(function*() {
  const host = yield* TestHost.TestHost
  for (const end = Date.now() + ms; ;) {
    yield* TestHost.settle
    const left = flying(host)
    if (left.length === 0) return
    if (Date.now() > end) return yield* Effect.die(new Error(`still in flight after ${ms} ms: ${JSON.stringify(left)}`))
    // (the answer arrives on the network, outside the test scheduler: a real wait for it, then settle again)
    yield* Effect.sleep("10 millis")
  }
})

/** Dies when a fetch or Command is still in flight: the read it guards would see a screen drawn before the answer. */
const unsettled = Effect.gen(function*() {
  const left = flying(yield* TestHost.TestHost)
  if (left.length > 0) return yield* Effect.die(new Error(`a read before its I/O settled (ticket 416); in flight: ${JSON.stringify(left)}`))
})

const readers = new Set<PropertyKey>(["expect", "expectMount", "expectIgnored"])

/** Every Effect `value`'s methods return, and its methods' objects' (an `expect`'s matchers), run after `before`. */
const prefixed = <A extends object>(value: A, before: Effect.Effect<void, never, any>): A => new Proxy(value, {
  get(target, key, receiver) {
    const v = Reflect.get(target, key, receiver)
    if (typeof v !== "function") return v
    return (...args: Array<unknown>) => {
      const r = v.apply(target, args)
      return Effect.isEffect(r) ? Effect.andThen(before, r) : typeof r === "object" && r !== null ? prefixed(r, before) : r
    }
  }
})

const raw = Symbol("the play under the guard")

/** The play, its reads guarded (`unsettled`) and its steps each followed by `settledIo`. */
export const guarded = <P extends object>(play: P, settle = true): P => new Proxy(play, {
  get(target, key, receiver) {
    if (key === raw) return target
    const v = Reflect.get(target, key, receiver)
    if (typeof v !== "function") return v
    if (readers.has(key)) return (...args: Array<unknown>) => {
      const r = v.apply(target, args)
      return Effect.isEffect(r) ? Effect.andThen(unsettled, r) : prefixed(r, unsettled)
    }
    return (...args: Array<unknown>) => {
      const r = v.apply(target, args)
      return settle && Effect.isEffect(r) ? Effect.tap(r, () => settledIo()) : r
    }
  }
})

// (`$SHEM_CONSOLE_PLAY_AUDIT=1`, with a late fetch: the plays settle only where their tests do, so the guard names every
//  read that waits on nothing; ticket 416's sweep)
const audit = process.env.SHEM_CONSOLE_PLAY_AUDIT === "1"

/** A play over real I/O: made, its first reads settled (dying after `ms`, as `settledIo`), and `guarded`. With
 *  `first: "in-flight"` the first reads are left in flight, for a check of the loading frame through `inFlight`. */
export const overIo = <A extends object, E, R>(make: Effect.Effect<A, E, R>, options: { readonly ms?: number; readonly first?: "settled" | "in-flight" } = {}) =>
  make.pipe(Effect.tap(() => audit || options.first === "in-flight" ? Effect.void : settledIo(options.ms)), Effect.map((play) => guarded(play, !audit)))

/** The play under `overIo`'s guard: its steps do not settle and its reads see what is drawn while I/O is in flight
 *  (a loading or connecting frame, which is UI too). Hold the fetch (a late one) so the frame is there to read. */
export const inFlight = <P extends object>(play: P): P => (play as Record<typeof raw, P | undefined>)[raw] ?? play

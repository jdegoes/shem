/**
 * Property suite: a function's table of calls by key on a durable provider (decision 815, ticket 118), on
 * memory-durable and SQLite. Each case is one call of a function by an actor (`ftcaller`'s `go`, under a key given to
 * its submission, so the call is one per key, scoped by the caller), driven through one interleaving of sends,
 * duplicates, evictions and crashes (`test/function-table-app.ts`), and its outcome read back: what the caller heard
 * (its stored table's kept answer), and what the function did (its runs entered, begun and ended).
 *
 * Every case must keep the law:
 * - at most one committed (ended) run per key, and for a function unsafe to repeat at most one run begun per key;
 * - a duplicate of a key the table holds hears the kept end, without a run (attached while it runs, or after the end,
 *   by the provider's resend after a restart, or after a crash between the table's record and the end's send);
 * - a resend of a key evicted from the table, first sent at or below its watermark, is `Unconfirmed` and runs nothing;
 * - a crash before the run or mid-run: a function safe to repeat runs again, and its caller hears that run's end; one
 *   unsafe to repeat is `Unconfirmed`, its start recorded before it began, and never begins a second time.
 *
 * Its cases are rows of shapes (decision 289): the store (memory-durable, SQLite), the function (safe, unsafe to
 * repeat) and the interleaving (a send; a duplicate while it runs; one after the end; one after its eviction; a crash
 * before the run; mid-run; between the record and the send), every combination once (the fast variant: each shape
 * once). Prints `ok - <name>` or `not ok - <name>` with the failing rows, then the coverage line.
 *
 * Environment: `SHEM_PROPERTY_SEED` (./common.ts), `SHEM_PROPERTY_FAST` (./shapes-core.ts).
 */
import { Effect, Fiber } from "effect"
import { Fn, Idempotency } from "../../src/shem/index.js"
import type { Process, StoreName } from "../function-table-app.js"
import {
  afterEnd, answered, attach, callerEntry, counts, describe, dyingAfterEnd, FtSafe, FtUnsafe, holdRuns, holdStarts, inProcess, open, put, release, reset, start, storeOf, submit, until
} from "../function-table-app.js"
import type { Failure } from "./common.js"
import { fail, finish } from "./common.js"
import type { Row } from "./shapes.js"
import { Coverage, combinations, dimension, shapePass } from "./shapes.js"

const stores = dimension("store", ["memory-durable", "SQLite"] as const)
const replays = dimension("replay", ["safe", "unsafe"] as const)
const interleavings = dimension("interleaving", ["send", "duplicate while running", "duplicate after end", "duplicate after eviction",
  "crash before run", "crash mid-run", "crash between record and send"] as const)

interface Case { readonly store: StoreName; readonly replay: "safe" | "unsafe"; readonly interleaving: string; readonly x: number }
const toCase = (row: Row, i: number): Case => ({ store: row.store as StoreName, replay: row.replay as "safe" | "unsafe", interleaving: row.interleaving!, x: 1000 + i })

const settled = (store: Parameters<typeof callerEntry>[0], k: string) => () => {
  const s = JSON.parse(callerEntry(store, k)[1]) as { outgoing: object; incoming: object }
  return Object.keys(s.outgoing).length === 0 && Object.keys(s.incoming).length === 0
}
const of = (list: ReadonlyArray<string>, fn: string, x: number) => list.filter((b) => b === `${fn}:${x}`).length

/** One case: its outcome (what the caller heard), and the law's verdict on it. */
const scenario = (c: Case): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  reset()
  const store = yield* storeOf(c.store)
  const fn = c.replay, x = c.x, k = `p${x}`, key = `g${x}`
  const go = { x, fn } as const
  const procs: Array<Process> = []
  const begin = (s = store, bounds?: { count: number }) => Effect.tap(start(s, bounds), (p) => Effect.sync(() => { procs.push(p) }))
  yield* Effect.addFinalizer(() => Effect.forEach(procs, (p) => p.close, { discard: true }))
  let heard: string | undefined, expected: string | undefined
  switch (c.interleaving) {
    case "send": {
      const p = yield* begin()
      heard = yield* attach(p, yield* submit(p, k, go, key))
      expected = `v:v:${x}:1`
      break
    }
    case "duplicate while running": {
      const p = yield* begin()
      holdRuns()
      const call = Effect.map(Effect.exit(inProcess(p, Idempotency.withIdempotencyKey(Fn.client(fn === "safe" ? FtSafe : FtUnsafe)({ x }) as Effect.Effect<string>, key))), describe)
      const a = yield* Effect.forkChild(call)
      yield* until(() => counts.begun.length === 1, "the run")
      const b = yield* Effect.forkChild(call)
      yield* Effect.sleep(30)
      release()
      const [ea, eb] = [yield* Fiber.join(a), yield* Fiber.join(b)]
      if (ea !== eb) return fail(`the duplicate heard ${eb}, the call ${ea}`)
      heard = `v:${ea}`
      expected = `v:v:${x}:1`
      break
    }
    case "duplicate after end":
    case "duplicate after eviction": {
      const evict = c.interleaving === "duplicate after eviction"
      holdRuns()
      let p = yield* begin(store, evict ? { count: 1 } : undefined)
      const r = yield* submit(p, k, go, key)
      yield* until(() => counts.begun.length === 1, "the run")
      const [id, pending] = callerEntry(store, k)
      release()
      yield* until(settled(store, k), "the end")
      const first = yield* attach(p, r)
      if (first !== `v:v:${x}:1`) return fail(`the call heard ${first}`)
      if (evict) yield* attach(p, yield* submit(p, k, { x: x + 500, fn }, `${key}-later`))
      yield* p.close
      put(store, id, pending)
      p = yield* begin(store, evict ? { count: 1 } : undefined)
      yield* until(settled(store, k), "the resend's end")
      heard = answered(store, k, key)
      expected = evict ? "v:u:Unconfirmed" : first
      break
    }
    case "crash before run":
    case "crash mid-run": {
      const before = c.interleaving === "crash before run"
      if (before) holdStarts(); else holdRuns()
      let p = yield* begin()
      const r = yield* submit(p, k, go, key)
      yield* until(() => (before ? counts.entered : counts.begun).length === 1, before ? "the run entered" : "the run")
      yield* p.close
      open(); release()
      p = yield* begin()
      yield* until(settled(store, k), "the resend's end")
      heard = yield* attach(p, r)
      // (safe: run again, its caller hearing that run; unsafe: its start was recorded, so Unconfirmed)
      expected = fn === "unsafe" ? "v:u:Unconfirmed" : `v:v:${x}:${before ? 1 : 2}`
      break
    }
    case "crash between record and send": {
      const log: Array<string> = []
      const dying = dyingAfterEnd(store, log)
      holdRuns()
      let p = yield* begin(dying)
      const r = yield* submit(p, k, go, key)
      yield* until(() => counts.begun.length === 1, "the run")
      release()
      yield* until(() => dying.dead(), "the store's death")
      yield* Effect.sleep(30)
      yield* p.close
      if (!log[0]?.startsWith("last ~fntable/")) return fail(`the first write after the run's end is not its table's: ${log.join("; ")}`)
      afterEnd.armed = false
      p = yield* begin()
      yield* until(settled(store, k), "the resend's end")
      heard = yield* attach(p, r)
      expected = `v:v:${x}:1`
      break
    }
  }
  const name = fn === "safe" ? "safe" : "unsafe"
  if (of(counts.ended, name, x) > 1) return fail(`${of(counts.ended, name, x)} committed runs of one key`)
  if (fn === "unsafe" && of(counts.begun, name, x) > 1) return fail(`${of(counts.begun, name, x)} runs begun of one key unsafe to repeat`)
  if (heard !== expected) return fail(`the caller heard ${heard}, not ${expected} (runs begun ${counts.begun.join(" ")}, ended ${counts.ended.join(" ")})`)
  return undefined
})).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`died: ${String(cause).split("\n").slice(0, 4).join(" ")}`))))

finish(Effect.gen(function* () {
  const dims = [stores, replays, interleavings]
  const coverage = new Coverage("function-table", dims)
  yield* shapePass("a function's table runs each key at most once (an unsafe one begun at most once), answers a duplicate its kept end or Unconfirmed, and records each end before it is sent", coverage,
    combinations(dims), toCase, scenario)
  coverage.report()
}) as Effect.Effect<void>)

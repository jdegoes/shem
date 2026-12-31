/**
 * Ticket 408: an actor's call triggered at a time is kept at exactly that time. T67-CL1 once listed a call given
 * `05:16:32.439Z` at `.440Z`: the provider's `trigger` read the clock twice, once to turn the time into a delay and
 * once to turn the delay back into a time, so a millisecond tick between the two reads moved the time by one.
 * - T408-1: with `Date.now` stepping one millisecond on every read (so every pair of reads sees a tick), each call
 *   triggered at a time is kept, in Shem's timer record that the listing reads (`~timer/<id>`, its `at`), at exactly
 *   `at.getTime()`. The times are planted at second, minute, hour and day carries (…59.999 and …00.000), at
 *   `…xxx.5` given to `new Date` (a JavaScript date holds whole milliseconds: what is kept is that date's own
 *   time), and at an ordinary millisecond. Before the fix each was kept 1 ms late.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Layer, Logger, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

const Counter = Actor.define("t408counter", { make: { k: Schema.String }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }) },
  on: { start: () => ({ state: 0 }) }
})

const memoryStore = () => {
  const m = new Map<string, string>()
  let clients: string | undefined
  const store: ShemProvider.Store["Service"] = {
    save: (k, v) => Effect.sync(() => { m.set(k, v) }),
    load: (k) => m.get(k),
    ids: () => [...m.keys()],
    remove: (k) => Effect.sync(() => { m.delete(k) }),
    swap: (k, e, n) => Effect.sync(() => { if (m.get(k) !== e) return false; if (n === undefined) m.delete(k); else m.set(k, n); return true }),
    saveClients: (j) => Effect.sync(() => { clients = j }),
    loadClients: () => clients
  }
  return { m, store }
}

/** Times a year ahead of the real clock, at carries and boundaries (each a whole millisecond, as a date holds). */
const planted = (): ReadonlyArray<readonly [string, Date]> => {
  const y = new Date().getUTCFullYear() + 1
  return [
    ["a second's carry, before", new Date(Date.UTC(y, 2, 3, 4, 5, 6, 999))],
    ["a second's carry, after", new Date(Date.UTC(y, 2, 3, 4, 5, 7, 0))],
    ["a minute's carry", new Date(Date.UTC(y, 2, 3, 4, 59, 59, 999))],
    ["an hour's carry", new Date(Date.UTC(y, 2, 3, 23, 59, 59, 999))],
    ["a day's carry, after", new Date(Date.UTC(y, 2, 4, 0, 0, 0, 0))],
    ["…438.5 given", new Date(Date.UTC(y, 2, 3, 5, 16, 32, 438) + 0.5)],
    ["…439.5 given", new Date(Date.UTC(y, 2, 3, 5, 16, 32, 439) + 0.5)],
    ["an ordinary millisecond (T67-CL1's .439)", new Date(Date.UTC(y, 2, 3, 5, 16, 32, 439))]
  ]
}

let failed = false
const t408 = Effect.scoped(Effect.gen(function* () {
  const { m, store } = memoryStore()
  const ctx = yield* Layer.build(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(Logger.layer([]))))
  const c = Actor.client(Counter)({ k: "one" })
  assert.equal(yield* Effect.provide(c.add({ by: 0 }), ctx), 0)
  const wrong: Array<string> = []
  const real = Date.now
  for (const [what, at] of planted()) {
    const before = new Set([...m.keys()].filter((k) => k.startsWith("~timer/")))
    // (every read of the clock one millisecond after the last: a tick between any two reads)
    let now = real()
    Date.now = () => ++now
    yield* Effect.provide(c.add.triggerAt(at, { by: 1 }), ctx).pipe(Effect.ensuring(Effect.sync(() => { Date.now = real })))
    const fresh = [...m.keys()].filter((k) => k.startsWith("~timer/") && !before.has(k))
    if (fresh.length !== 1) { wrong.push(`${what}: ${fresh.length} timer records made, not one`); continue }
    const kept = (JSON.parse(m.get(fresh[0]!)!) as { readonly at: number }).at
    if (kept !== at.getTime()) wrong.push(`${what}: given ${at.toISOString()}, kept ${new Date(kept).toISOString()} (${kept - at.getTime()} ms off)`)
  }
  assert.deepEqual(wrong, [], `calls triggered at a time not kept at it: ${wrong.join("; ")}`)
}))

const name = "T408-1 an actor's call triggered at a time is kept at exactly that time, the clock ticking between its reads (second, minute, hour and day carries; ….5 given)"
const exit = await Effect.runPromiseExit(t408)
if (exit._tag === "Success") console.log(`ok - ${name}`)
else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
process.exit(failed ? 1 : 0)

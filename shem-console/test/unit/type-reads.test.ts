// Ticket 570 (decision 1299): the list's and the counts' reads of the connection's types, each type's first page read
// TYPES_AT_ONCE (8) at a time. What they keep is as when each type waited for the one before: the serial loops of
// main before 570 are kept here, verbatim but for their names, as the model, and both readers are run against it over
// every shape of the types' sizes, failures and the list's limit, with a check that each equivalence class was met.
// Then what the concurrency itself may and may not do: at most 8 reads in flight, a stop wasting at most the rest
// of its batch, and an interrupted reader interrupting its reads.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { ActorListMessage, LoadActors, MAX_ROWS, PAGE } from "../../src/core/actor-list.ts"
import { ShemClient, type ShemClientShape, TYPES_AT_ONCE } from "../../src/core/client.ts"
import { type ActorPage, type ActorRow, ShemError } from "../../src/core/domain.ts"
import { ActorCounts, MAX_COUNTED } from "../../src/core/frame.ts"
import { clientOf } from "./harness.ts"

/** A type in a fake world: how many actors it has, and where its listing fails, if it does: on its first page, or
 *  on a later one (its words name the type and the page). */
interface TypeShape { readonly n: number; readonly fails?: "first" | "later" }

/** A client over `world` whose listings page by index, `limit` at a time, recording each read and the most reads in
 *  flight at once; `delay` makes each read take that long (live time), `hang` makes every read wait for ever. */
const fake = (world: Readonly<Record<string, TypeShape>>, options: { delay?: number; hang?: boolean } = {}) => {
  const reads: Array<{ type: string; after: string | null; limit: number }> = []
  let inFlight = 0, most = 0, interrupted = 0
  const page = (type: string, limit: number, after: string | null): Effect.Effect<ActorPage, ShemError> => Effect.suspend(() => {
    const t = world[type]!
    if ((t.fails === "first" && after === null) || (t.fails === "later" && after !== null))
      return Effect.fail(new ShemError({ kind: "refused", status: 500, message: `${type} failed at ${after ?? "its first page"}` }))
    const from = after === null ? 0 : Number(after), to = Math.min(t.n, from + limit)
    return Effect.succeed({ actor: type, actors: Array.from({ length: to - from }, (_, i) => ({ key: `create:${type}-${from + i}` })), next: to < t.n ? String(to) : null })
  })
  const client: ShemClientShape = {
    ...clientOf({ types: Object.keys(world) }),
    actors: (type, { limit, after }) => Effect.suspend(() => {
      reads.push({ type, after, limit })
      inFlight++; most = Math.max(most, inFlight)
      const wait = options.hang === true ? Effect.never : options.delay === undefined ? Effect.void : Effect.sleep(options.delay)
      return wait.pipe(Effect.andThen(page(type, limit, after)), Effect.onInterrupt(() => Effect.sync(() => { interrupted++ })),
        Effect.ensuring(Effect.sync(() => { inFlight-- })))
    })
  }
  return { client, reads, most: () => most, inFlight: () => inFlight, interrupted: () => interrupted }
}

// ---------------------------------------------------------------- the model: main's serial loops before ticket 570

/** LoadActors' read as it was: each type after the one before. */
const serialList = (client: ShemClientShape, limit: number | undefined) => Effect.gen(function*() {
  const most = Math.min(MAX_ROWS, limit ?? MAX_ROWS)
  const rows: Array<ActorRow> = []
  const unread: Record<string, string> = {}
  let more = false, first: ShemError | undefined
  for (const type of client.connection.types) {
    if (rows.length >= most) { more = true; break }
    const read = yield* Effect.gen(function*() {
      const mine: Array<ActorRow> = []
      let after: string | null = null
      do {
        const page: ActorPage = yield* client.actors(type, { limit: Math.min(PAGE, most - rows.length - mine.length), after })
        for (const a of page.actors) mine.push({ type, ...a })
        after = page.next
      } while (after !== null && rows.length + mine.length < most)
      return { mine, more: after !== null }
    }).pipe(Effect.result)
    if (read._tag === "Failure") { unread[type] = read.failure.message; first ??= read.failure; continue }
    rows.push(...read.success.mine)
    if (read.success.more) more = true
  }
  if (first !== undefined && Object.keys(unread).length === client.connection.types.length) return ActorListMessage.FailedLoad({ message: first.message })
  return ActorListMessage.LoadedActors({ rows, more, ...(Object.keys(unread).length === 0 ? {} : { unread }) })
})

/** ActorCounts' read as it was (the cost notice's early answer aside: the fake's connection names no provider). */
const serialCounts = (client: ShemClientShape) => Effect.gen(function*() {
  const byType: Record<string, number> = {}
  const unread: Record<string, string> = {}
  let total = 0, capped = false, first: ShemError | undefined
  for (const type of client.connection.types) {
    const counted = yield* Effect.gen(function*() {
      let after: string | null = null, n = 0
      do {
        const page: ActorPage = yield* client.actors(type, { limit: 1000, after })
        n += page.actors.length
        after = page.next
      } while (after !== null && total + n < MAX_COUNTED)
      return { n, more: after !== null }
    }).pipe(Effect.result)
    if (counted._tag === "Failure") { unread[type] = counted.failure.message; first ??= counted.failure; continue }
    byType[type] = counted.success.n
    total += counted.success.n
    if (counted.success.more) { capped = true; break }
  }
  if (first !== undefined && Object.keys(unread).length === client.connection.types.length) return { failed: first.message }
  return { byType, capped, unsupported: null, ...(Object.keys(unread).length === 0 ? {} : { unread }) }
})

// ---------------------------------------------------------------- the readers as the console runs them

const listOf = (client: ShemClientShape, limit: number | undefined) =>
  Effect.gen(function*() { return yield* ((yield* LoadActors) as unknown as (a: { limit?: number }) => Effect.Effect<unknown>)(limit === undefined ? {} : { limit }) })
    .pipe(Effect.provide(LoadActors.layer.pipe(Layer.provide(Layer.succeed(ShemClient, client)))))
const countsOf = (client: ShemClientShape) =>
  Effect.gen(function*() { return yield* ((yield* ActorCounts) as unknown as (a: { generation: number }) => Effect.Effect<Record<string, unknown>, string>)({ generation: 0 }) })
    .pipe(Effect.provide(ActorCounts.layer.pipe(Layer.provide(Layer.succeed(ShemClient, client)))),
      // (the counts' time of reading is the clock's, not the read's: left out of the comparison)
      Effect.map(({ countedAt: _, ...rest }) => rest), Effect.catch((failed: string) => Effect.succeed({ failed })))

// ---------------------------------------------------------------- the shapes

/** A type's sizes, by class: none, a few, a page less one, a page, a page and one, several pages, the caps and past
 *  them. */
const SIZES = [0, 2, PAGE - 1, PAGE, PAGE + 1, 2 * PAGE + 500, MAX_ROWS, MAX_ROWS + 1] as const
const FAILS = [undefined, "first", "later"] as const
/** The list's limits: none (MAX_ROWS), one row, under a page, a page, over one, and the cap. */
const LIMITS = [undefined, 1, 500, PAGE, PAGE + 500, MAX_ROWS] as const
const shapesOf = (): ReadonlyArray<ReadonlyArray<TypeShape>> => {
  const one = SIZES.flatMap((n) => FAILS.map((fails) => (fails === undefined ? { n } : { n, fails })))
  const out: Array<ReadonlyArray<TypeShape>> = one.map((t) => [t])
  // (two types: every pair of classes)
  for (const a of one) for (const b of one) out.push([a, b])
  // (three and nine types: a fixed walk through the classes, each class in each place, so a later type's failure
  //  past a cap, and a first batch's end, are met)
  for (let k = 0; k < one.length; k++) out.push([one[k]!, one[(k * 5 + 3) % one.length]!, one[(k * 7 + 1) % one.length]!])
  for (let k = 0; k < one.length; k++) out.push(Array.from({ length: 9 }, (_, i) => one[(k + i * 4) % one.length]!))
  return out
}
const worldOf = (shape: ReadonlyArray<TypeShape>) => Object.fromEntries(shape.map((t, i) => [`t${i}`, t]))

describe("the types read 8 at a time keep what reading them one after another kept (ticket 570)", () => {
  it.effect("LoadActors: the same rows, more and unread, or the same failure, over every shape and limit", () =>
    Effect.gen(function*() {
      const met = new Set<string>()
      for (const shape of shapesOf()) for (const limit of LIMITS) {
        const world = worldOf(shape)
        const want = yield* serialList(fake(world).client, limit), got = yield* listOf(fake(world).client, limit)
        assert.deepStrictEqual(got, want, `${JSON.stringify(shape)}, limit ${limit}`)
        const w = want as { _tag: string; more?: boolean; unread?: object; rows?: ReadonlyArray<unknown> }
        met.add(w._tag)
        if (w.more === true) met.add("more"); else if (w._tag === "LoadedActors") met.add("all")
        if (w.unread !== undefined) met.add("unread")
        if (w.rows !== undefined && w.rows.length === Math.min(MAX_ROWS, limit ?? MAX_ROWS) && w.more === true) met.add("cut at the limit")
        if (shape.length > 1 && w.more === true && shape.slice(1).some((t) => t.fails !== undefined) && w.unread === undefined) met.add("a failure past the stop, not read")
      }
      assert.deepStrictEqual([...met].sort(), ["FailedLoad", "LoadedActors", "a failure past the stop, not read", "all", "cut at the limit", "more", "unread"])
    }), 600_000)

  it.effect("ActorCounts: the same counts, capped and unread, or the same failure, over every shape", () =>
    Effect.gen(function*() {
      const met = new Set<string>()
      for (const shape of shapesOf()) {
        const world = worldOf(shape)
        const want = yield* serialCounts(fake(world).client), got = yield* countsOf(fake(world).client)
        assert.deepStrictEqual(got, want, JSON.stringify(shape))
        const w = want as { failed?: string; capped?: boolean; unread?: object; byType?: Record<string, number> }
        met.add(w.failed !== undefined ? "failed" : w.capped === true ? "capped" : "counted")
        if (w.unread !== undefined) met.add("unread")
        if (w.capped === true && Object.keys(w.byType!).length < shape.length) met.add("types past the cap, not counted")
      }
      assert.deepStrictEqual([...met].sort(), ["capped", "counted", "failed", "types past the cap, not counted", "unread"])
    }), 600_000)
})

describe("the types' reads at once, bounded (ticket 570)", () => {
  const twenty = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`t${i}`, { n: 2 }]))

  it.live("at most TYPES_AT_ONCE (8) reads in flight, and 8 reached, for the list and for the counts", () =>
    Effect.gen(function*() {
      assert.strictEqual(TYPES_AT_ONCE, 8)
      const list = fake(twenty, { delay: 20 })
      yield* listOf(list.client, undefined)
      assert.strictEqual(list.most(), TYPES_AT_ONCE, "the list")
      assert.strictEqual(list.reads.length, 20)
      const counts = fake(twenty, { delay: 20 })
      yield* countsOf(counts.client)
      assert.strictEqual(counts.most(), TYPES_AT_ONCE, "the counts")
      assert.strictEqual(counts.reads.length, 20)
    }))

  it.effect("a read that stops early wastes at most the rest of its batch: 7 first pages, never the next batch", () =>
    Effect.gen(function*() {
      // (the first type alone passes the counts' cap: the serial read counted it and stopped)
      const world = { ...twenty, t0: { n: MAX_COUNTED + 1 } }
      const counts = fake(world)
      const got = yield* countsOf(counts.client)
      assert.strictEqual((got as { capped: boolean }).capped, true)
      const firsts = counts.reads.filter((r) => r.after === null).map((r) => r.type)
      assert.deepStrictEqual(firsts, Array.from({ length: TYPES_AT_ONCE }, (_, i) => `t${i}`), "the first batch only")
      // (the list the same, at its row cap)
      const list = fake({ ...twenty, t0: { n: MAX_ROWS + 1 } })
      yield* listOf(list.client, undefined)
      assert.deepStrictEqual(list.reads.filter((r) => r.after === null).map((r) => r.type), Array.from({ length: TYPES_AT_ONCE }, (_, i) => `t${i}`))
    }))

  it.live("an interrupted reader interrupts its reads in flight: none is left running", () =>
    Effect.gen(function*() {
      for (const read of ["list", "counts"] as const) {
        const f = fake(twenty, { hang: true })
        const fiber = yield* Effect.forkChild(read === "list" ? listOf(f.client, undefined) : countsOf(f.client))
        while (f.inFlight() < TYPES_AT_ONCE) yield* Effect.sleep(1)
        yield* Fiber.interrupt(fiber)
        assert.strictEqual(f.interrupted(), TYPES_AT_ONCE, `${read}: each read in flight interrupted`)
        assert.strictEqual(f.inFlight(), 0, `${read}: none left running`)
      }
    }))
})

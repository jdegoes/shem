// The unit tier's harness (ticket 330's first cut): a `ShemClient` test Layer fed from data, so a test states its
// world as pages, actors and an event source, and the core's Logic runs over it under `TestHost`. Generators for
// the domain enumerate their classes (decision 916: not random-uniform), with a coverage check.
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { InspectActor } from "../../src/core/actor-detail.ts"
import { LoadActors } from "../../src/core/actor-list.ts"
import { ShemClient, type ShemClientShape } from "../../src/core/client.ts"
import type { ActorDetail, ActorRow, ShemEvent } from "../../src/core/domain.ts"
import { ShemError } from "../../src/core/domain.ts"

export interface World {
  readonly types: ReadonlyArray<string>
  readonly rows?: ReadonlyArray<ActorRow>
  readonly details?: ReadonlyArray<ActorDetail>
  /** The events stream: what `events` serves (a test's queue, or a stream). */
  readonly events?: Stream.Stream<ShemEvent>
}

export const clientOf = (world: World): ShemClientShape => ({
  connection: { url: "http://test.invalid", types: world.types },
  actors: (type, { limit, after }) => {
    const all = (world.rows ?? []).filter((r) => r.type === type).sort((a, b) => (a.key < b.key ? -1 : 1))
    const from = after === null ? 0 : all.findIndex((r) => r.key > after)
    const page = from < 0 ? [] : all.slice(from, from + limit)
    const next = from >= 0 && from + limit < all.length ? page[page.length - 1]!.key : null
    return Effect.succeed({ actor: type, actors: page.map(({ type: _, ...rest }) => rest), next })
  },
  inspect: (type, key) => {
    const d = (world.details ?? []).find((x) => x.actor === type && x.key === key)
    return d === undefined
      ? Effect.fail(new ShemError({ kind: "not-found", status: 404, message: `no actor "${type}" with key "${key}"` }))
      : Effect.succeed(d)
  },
  events: (scope) => (world.events ?? Stream.never).pipe(
    Stream.filter((e) => (scope.actor === undefined || e.actor === scope.actor) && (scope.key === undefined || e.key === scope.key))
  )
})

/** The core's Commands and Queries over the world, with an Atom registry. */
export const worldLayer = (world: World) =>
  Layer.mergeAll(LoadActors.layer, InspectActor.layer).pipe(
    Layer.provideMerge(Layer.succeed(ShemClient, clientOf(world))),
    Layer.provideMerge(AtomRegistry.layer)
  )

/** An event source a test feeds: `offer` a batch, and the stream emits it. */
export const eventSource = Effect.gen(function*() {
  const queue = yield* Queue.unbounded<ShemEvent>()
  return { stream: Stream.fromQueue(queue), offer: (events: ReadonlyArray<ShemEvent>) => Queue.offerAll(queue, events) }
})

// ---------------------------------------------------------------- data

export const row = (type: string, key: string, active?: string, turn?: number): ActorRow =>
  ({ type, key, ...(active === undefined ? {} : { active }), ...(turn === undefined ? {} : { turn }) })

export const event = (n: number, over: Partial<ShemEvent> = {}): ShemEvent => ({
  at: new Date(Date.UTC(2026, 11, 30, 10, 0, 0, n)).toISOString(),
  actor: "counter", key: `create:${String(n).padStart(4, "0")}`, wire: "invoke", method: "add", handle: `c-${n}`, ...over
})

export const detail = (type: string, key: string, state: Schema.Json, turn = 1): ActorDetail =>
  ({ actor: type, key, turn, readable: true, state, mode: null, calls: [], serving: [], timers: [], outbox: [] })

/** `n` rows of `types`, last activity spread over a day, newest first by index. */
export const rows = (n: number, types: ReadonlyArray<string> = ["counter", "cart"]): ReadonlyArray<ActorRow> =>
  Array.from({ length: n }, (_, i) =>
    row(types[i % types.length]!, `create:${String(i).padStart(6, "0")}`, new Date(Date.UTC(2026, 11, 30) - i * 60_000).toISOString(), i % 50))

// ---------------------------------------------------------------- generators, by class

/** The classes of an actor page a list can be given: none, one, a page, and pages with ties and repeats. */
export const PAGE_CLASSES = ["empty", "one", "many", "same-activity", "no-activity", "repeats-shown"] as const
export type PageClass = typeof PAGE_CLASSES[number]

/** A page of each class from a seed: deterministic, bounded (at most 12 rows), every class reachable. */
export const pageOf = (cls: PageClass, seed: number): ReadonlyArray<ActorRow> => {
  const k = (i: number) => `create:${String((seed * 7 + i) % 40).padStart(3, "0")}`
  const t = (i: number) => new Date(Date.UTC(2026, 11, 30, 0, (seed + i) % 60)).toISOString()
  switch (cls) {
    case "empty": return []
    case "one": return [row("counter", k(0), t(0), 1)]
    case "many": return Array.from({ length: 2 + (seed % 10) }, (_, i) => row(i % 2 === 0 ? "counter" : "cart", k(i), t(i), i))
    case "same-activity": return Array.from({ length: 3 }, (_, i) => row("counter", k(i), t(0), i))
    case "no-activity": return Array.from({ length: 3 }, (_, i) => row("cart", k(i)))
    case "repeats-shown": return [row("counter", "create:000", t(0)), row("counter", "create:000", t(1))]
  }
}

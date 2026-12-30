// The unit tier's generators (ticket 330): one per domain Schema, each enumerating every equivalence class of what
// it generates to a bounded depth and breadth, never random-uniform (decision 916). A generator names its classes,
// builds a value of a class from a seed, and says which class a value is in, so a coverage check reads the values
// themselves: a generator that drops a class (its `of` answers another class's value) fails `coverage`.
//
// `arbitrary(gen)` gives an `effect/Arbitrary` for `Story.check` and `Story.explore` (`messages`, `commands`);
// `enumerate(gen)` gives every class at `breadth` seeds, for tests that walk them all.
import { Arbitrary, Effect, Exit, Schema } from "effect"
import { Component } from "effect/ui"
import type { ConnectionState } from "../../src/core/atoms.ts"
import { ActorDetail, ActorId, ActorRow, ShemError, ShemEvent } from "../../src/core/domain.ts"

export interface Gen<C extends string, A> {
  readonly name: string
  readonly classes: ReadonlyArray<C>
  /** A value of class `cls`, built from `seed` (deterministic; bounded in size). */
  readonly of: (cls: C, seed: number) => A
  /** The class `value` is in, read from the value itself. */
  readonly classOf: (value: A) => C
  /** The Schema every generated value must decode with, when it has one. */
  readonly schema?: Schema.Codec<A, any> | undefined
}

/** Seeds: 0 to 999, so values stay small and a failing seed is easy to read. */
export const Seed = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }))

/** Every class at seeds `0` to `breadth - 1`. */
export const enumerate = <C extends string, A>(gen: Gen<C, A>, breadth = 4): ReadonlyArray<A> =>
  gen.classes.flatMap((cls) => Array.from({ length: breadth }, (_, seed) => gen.of(cls, seed)))

/** The classes none of `values` is in. */
export const missing = <C extends string, A>(gen: Gen<C, A>, values: Iterable<A>): ReadonlyArray<C> => {
  const seen = new Set<C>()
  for (const v of values) seen.add(gen.classOf(v))
  return gen.classes.filter((c) => !seen.has(c))
}

/** Throws, naming the classes, unless `values` reach every class of `gen`. */
export const coverage = <C extends string, A>(gen: Gen<C, A>, values: Iterable<A>): void => {
  const gone = missing(gen, values)
  if (gone.length > 0) throw new Error(`${gen.name}: the class(es) ${gone.join(", ")} were never generated`)
}

/** An Arbitrary over `gen`: a class and a seed, both from Schemas so they shrink; each value it makes is recorded in
 *  `seen` (when given), so a test checks its coverage after the run. */
export const arbitrary = <C extends string, A>(gen: Gen<C, A>, seen?: Array<A>): Arbitrary.Arbitrary<A> =>
  Arbitrary.map(Arbitrary.schema(Schema.Tuple([Schema.Literals(gen.classes as ReadonlyArray<C> as [C, ...Array<C>]), Seed])), ([cls, seed]) => {
    const value = gen.of(cls, seed)
    seen?.push(value)
    return value
  })

/** `gen` with class `drop` answered by `instead`'s value: the mutant the coverage check must catch. */
export const dropping = <C extends string, A>(gen: Gen<C, A>, drop: C, instead: C): Gen<C, A> =>
  ({ ...gen, name: `${gen.name} without ${drop}`, of: (cls, seed) => gen.of(cls === drop ? instead : cls, seed) })

const pad = (n: number, w = 4) => String(n).padStart(w, "0")
const at = (seed: number, i = 0) => new Date(Date.UTC(2026, 11, 30, 10, (seed + i) % 60, seed % 60)).toISOString()

// ---------------------------------------------------------------- actor refs

export const ACTOR_REF_CLASSES = ["create", "arg", "singleton", "wide", "long", "reserved"] as const
export const actorRefs: Gen<typeof ACTOR_REF_CLASSES[number], ActorId> = {
  name: "actor refs",
  classes: ACTOR_REF_CLASSES,
  schema: ActorId,
  of: (cls, seed) => {
    const type = ["counter", "cart", "order"][seed % 3]!
    switch (cls) {
      case "create": return { type, key: `create:${pad(seed, 6)}` }
      case "arg": return { type, key: `arg:${JSON.stringify({ id: `o-${pad(seed, 5)}` })}` }
      case "singleton": return { type, key: "null" }
      case "wide": return { type, key: `arg:"店舗${seed}🛒"` }
      case "long": return { type, key: `create:${"k".repeat(48)}${seed}` }
      case "reserved": return { type, key: `arg:"a/b?c#d %${seed} 'e'"` }
    }
  },
  classOf: ({ key }) =>
    key === "null" ? "singleton"
      : /[^\u0000-\u007f]/.test(key) ? "wide"
      : /[/?#% ']/.test(key) ? "reserved"
      : key.length > 40 ? "long"
      : key.startsWith("arg:") ? "arg"
      : "create"
}

// ---------------------------------------------------------------- connection statuses

export const STATUS_CLASSES = ["connecting", "connected", "lost-with-reason", "lost-bare"] as const
export const statuses: Gen<typeof STATUS_CLASSES[number], ConnectionState> = {
  name: "connection statuses",
  classes: STATUS_CLASSES,
  of: (cls, seed) =>
    cls === "connecting" ? { state: "connecting", message: null }
      : cls === "connected" ? { state: "connected", message: null }
      : cls === "lost-with-reason" ? { state: "lost", message: `http://127.0.0.1:${7400 + seed}: connection refused` }
      : { state: "lost", message: null },
  classOf: (s) => s.state === "lost" ? (s.message === null ? "lost-bare" : "lost-with-reason") : s.state
}

// ---------------------------------------------------------------- turns

export const TURN_CLASSES = ["none", "first", "small", "large"] as const
export const turns: Gen<typeof TURN_CLASSES[number], number | undefined> = {
  name: "turns",
  classes: TURN_CLASSES,
  of: (cls, seed) => cls === "none" ? undefined : cls === "first" ? 0 : cls === "small" ? 1 + (seed % 99) : 1_000_000 + seed,
  classOf: (t) => t === undefined ? "none" : t === 0 ? "first" : t < 1_000_000 ? "small" : "large"
}

// ---------------------------------------------------------------- events

export const EVENT_CLASSES = ["init", "invoke", "call", "element", "end-result", "end-error", "end-defect", "end-interrupted", "to-caller"] as const
export const events: Gen<typeof EVENT_CLASSES[number], ShemEvent> = {
  name: "events",
  classes: EVENT_CLASSES,
  schema: ShemEvent,
  of: (cls, seed) => {
    const base = { at: at(seed), actor: ["counter", "cart"][seed % 2]!, key: `create:${pad(seed % 40, 6)}` }
    switch (cls) {
      case "init": return { ...base, wire: "init" }
      case "invoke": return { ...base, wire: "invoke", method: "add", handle: `c-${seed}` }
      case "call": return { ...base, wire: "call", method: "put", handle: `c-${seed}` }
      case "element": return { ...base, wire: "element", handle: `c-${seed}` }
      case "to-caller": return { ...base, wire: "end", handle: `c-${seed}`, end: "result", toCaller: true }
      default: return { ...base, wire: "end", handle: `c-${seed}`, end: cls.slice("end-".length) }
    }
  },
  classOf: (e) => e.wire !== "end" ? e.wire : e.toCaller === true ? "to-caller" : (`end-${e.end}` as typeof EVENT_CLASSES[number])
}

// ---------------------------------------------------------------- actor details

export const DETAIL_CLASSES = ["plain", "object-state", "null-state", "nested-mode", "unreadable", "busy"] as const
export const details: Gen<typeof DETAIL_CLASSES[number], ActorDetail> = {
  name: "actor details",
  classes: DETAIL_CLASSES,
  schema: ActorDetail,
  of: (cls, seed) => {
    const base: ActorDetail = { actor: "counter", key: `create:${pad(seed, 6)}`, turn: seed % 50, readable: true, state: seed, mode: null, calls: [], serving: [], timers: [], outbox: [] }
    switch (cls) {
      case "plain": return base
      case "object-state": return { ...base, actor: "cart", state: { owner: `owner-${seed}`, lines: Array.from({ length: seed % 4 }, (_, i) => ({ sku: `sku-${i}`, qty: i + 1 })) } }
      case "null-state": return { ...base, state: null }
      case "nested-mode": return { ...base, mode: { name: "awaiting-payment", state: null, mode: { name: "charging", state: { tries: seed % 3 } } } }
      case "unreadable": return { ...base, readable: false, reason: "its state no longer decodes", state: null }
      case "busy": return { ...base, calls: [{ handle: `c-${seed}` }], timers: [{ name: "pickup" }], outbox: [{ to: "payment" }] }
    }
  },
  classOf: (d) =>
    !d.readable ? "unreadable"
      : d.mode !== null && d.mode.mode !== undefined && d.mode.mode !== null ? "nested-mode"
      : d.calls.length + d.timers.length + d.outbox.length > 0 ? "busy"
      : d.state === null ? "null-state"
      : typeof d.state === "object" ? "object-state"
      : "plain"
}

// ---------------------------------------------------------------- actor pages (the list's world)

export const row = (type: string, key: string, active?: string, turn?: number): ActorRow =>
  ({ type, key, ...(active === undefined ? {} : { active }), ...(turn === undefined ? {} : { turn }) })

/** The classes of an actor page a list can be given: none, one, a page, and pages with ties and repeats. */
export const PAGE_CLASSES = ["empty", "one", "many", "same-activity", "no-activity", "repeats-shown"] as const
export type PageClass = typeof PAGE_CLASSES[number]

export const pages: Gen<PageClass, ReadonlyArray<ActorRow>> = {
  name: "actor pages",
  classes: PAGE_CLASSES,
  of: (cls, seed) => {
    const k = (i: number) => `create:${String((seed * 7 + i) % 40).padStart(3, "0")}`
    const t = (i: number) => new Date(Date.UTC(2026, 11, 30, 0, (seed + i) % 60)).toISOString()
    switch (cls) {
      case "empty": return []
      case "one": return [row("counter", k(0), t(0), 1)]
      // (two rows at least, of both types: a page that is one row would be the class above)
      case "many": return Array.from({ length: 2 + (seed % 10) }, (_, i) => row(i % 2 === 0 ? "counter" : "cart", `create:${String(seed * 13 + i).padStart(5, "0")}`, t(i), i))
      case "same-activity": return Array.from({ length: 3 }, (_, i) => row("counter", k(i), t(0), i))
      case "no-activity": return Array.from({ length: 3 }, (_, i) => row("cart", k(i)))
      case "repeats-shown": return [row("counter", "create:000", t(0)), row("counter", "create:000", t(1))]
    }
  },
  classOf: (rows) => {
    if (rows.length === 0) return "empty"
    if (rows.length === 1) return "one"
    const ids = new Set(rows.map((r) => `${r.type}/${r.key}`))
    if (ids.size < rows.length) return "repeats-shown"
    if (rows.every((r) => r.active === undefined && r.created === undefined)) return "no-activity"
    if (rows.length === 3 && new Set(rows.map((r) => r.active)).size === 1) return "same-activity"
    return "many"
  }
}

/** A page of each class from a seed (the first slice's tests name it so). */
export const pageOf = (cls: PageClass, seed: number) => pages.of(cls, seed)

// ---------------------------------------------------------------- outcomes of the client's calls

/** What a call to Shem can come to: an answer, each typed failure, an interruption, a slow answer. */
export const OUTCOME_CLASSES = ["success", "unreachable", "refused", "unsupported", "not-found", "bad-answer", "interrupted", "slow"] as const
export type Outcome = typeof OUTCOME_CLASSES[number]
export const outcomes: Gen<Outcome, Outcome> = {
  name: "outcomes",
  classes: OUTCOME_CLASSES,
  of: (cls) => cls,
  classOf: (o) => o
}

/** The failure an outcome is, as the client reports it; `undefined` for success, slow and interrupted. */
export const failureOf = (outcome: Outcome): ShemError | undefined => {
  switch (outcome) {
    case "unreachable": return new ShemError({ kind: "unreachable", status: null, message: "http://test.invalid: connection refused" })
    case "refused": return new ShemError({ kind: "refused", status: 403, message: "not authorized" })
    case "unsupported": return new ShemError({ kind: "unsupported", status: 501, message: "this provider does not serve it" })
    case "not-found": return new ShemError({ kind: "not-found", status: 404, message: "no such actor" })
    case "bad-answer": return new ShemError({ kind: "bad-answer", status: 200, message: "not JSON: <html>" })
    default: return undefined
  }
}

/**
 * What a Command's real implementation yields for each outcome, read once by running it (`run`, the Command's
 * handler over a client answering with that outcome): its message, or `Component.noop` when it was interrupted (an
 * interrupted Command delivers nothing). `Story.check` then settles the Command with these, so the outcome classes
 * reach the Logic as the real Command would bring them.
 */
export const commandResults = <M>(run: (outcome: Outcome) => Effect.Effect<M>) =>
  Effect.forEach(OUTCOME_CLASSES, (outcome) =>
    Effect.map(Effect.exit(run(outcome)), (exit) => [outcome, Exit.isSuccess(exit) ? exit.value : Component.noop] as const)
  ).pipe(Effect.map((pairs) => new Map<Outcome, M | typeof Component.noop>(pairs)))

/** An Arbitrary of a Command's results by outcome class, recording each outcome drawn in `seen`. */
export const resultsArbitrary = <M>(results: ReadonlyMap<Outcome, M>, seen: Array<Outcome>) =>
  Arbitrary.map(arbitrary(outcomes, seen), (o) => results.get(o)!)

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
import { Screen } from "../../src/core/console.ts"
import { Write } from "../../src/core/dialogs.ts"
import {
  ActorDetail, ActorId, ActorPage, ActorRef, ActorRow, Cancelled, ConnectionInfo, Created, End, EventScope, Receipt, ShemError, ShemEvent,
  TimerCancelled, TimerRef, Turn
} from "../../src/core/domain.ts"
import { Route } from "../../src/core/routes.ts"
import type { JobEvent, JobState } from "../../src/web/sessions.ts"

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

// ---------------------------------------------------------------- ticket 190: the core's other domain Schemas

const KEYS = (seed: number) => actorRefs.of(ACTOR_REF_CLASSES[seed % ACTOR_REF_CLASSES.length]!, seed).key
const NAMES = (seed: number) => ["local", "prod", "staging-eu", "a b/c?d#e%f"][seed % 4]!

export const TURN_VALUE_CLASSES = ["zero", "small", "large"] as const
export const turnValues: Gen<typeof TURN_VALUE_CLASSES[number], number> = {
  name: "turn values",
  classes: TURN_VALUE_CLASSES,
  schema: Turn,
  of: (cls, seed) => cls === "zero" ? 0 : cls === "small" ? 1 + (seed % 999) : 2 ** 31 + seed,
  classOf: (t) => t === 0 ? "zero" : t < 1000 ? "small" : "large"
}

export const REF_CLASSES = ACTOR_REF_CLASSES
export const refsOn: Gen<typeof REF_CLASSES[number], ActorRef> = {
  name: "actor refs on a connection",
  classes: REF_CLASSES,
  schema: ActorRef,
  of: (cls, seed) => ({ connection: NAMES(seed), ...actorRefs.of(cls, seed) }),
  classOf: (r) => actorRefs.classOf(r)
}

export const END_CLASSES = ["result-number", "result-object", "result-null", "error", "defect", "interrupted"] as const
export const ends: Gen<typeof END_CLASSES[number], End> = {
  name: "ends",
  classes: END_CLASSES,
  schema: End,
  of: (cls, seed) =>
    cls === "result-number" ? { result: seed } : cls === "result-object" ? { result: { lines: seed % 5, owner: `owner-${seed}` } }
      : cls === "result-null" ? { result: null } : cls === "error" ? { error: { _tag: "OutOfStock", sku: `sku-${seed}` } }
      : cls === "defect" ? { defect: `Error: boom ${seed}` } : { interrupted: true },
  classOf: (e) =>
    "result" in e ? (e.result === null ? "result-null" : typeof e.result === "object" ? "result-object" : "result-number")
      : "error" in e ? "error" : "defect" in e ? "defect" : "interrupted"
}

export const RECEIPT_CLASSES = ["create-key", "arg-key", "reserved-key"] as const
const keyClass = (key: string) => /[/?#% ']/.test(key) ? "reserved-key" as const : key.startsWith("arg:") ? "arg-key" as const : "create-key" as const
const keyOfClass = (cls: typeof RECEIPT_CLASSES[number], seed: number) =>
  actorRefs.of(cls === "create-key" ? "create" : cls === "arg-key" ? "arg" : "reserved", seed).key
export const receipts: Gen<typeof RECEIPT_CLASSES[number], Receipt> = {
  name: "receipts",
  classes: RECEIPT_CLASSES,
  schema: Receipt,
  of: (cls, seed) => ({ actor: { actor: "counter", key: keyOfClass(cls, seed) }, method: "add", handle: `c-${pad(seed, 8)}-0000` }),
  classOf: (r) => keyClass(r.actor.key)
}
export const timerRefs: Gen<typeof RECEIPT_CLASSES[number], TimerRef> = {
  name: "timer references",
  classes: RECEIPT_CLASSES,
  schema: TimerRef,
  of: (cls, seed) => ({ actor: { actor: "order", key: keyOfClass(cls, seed) }, method: "pay", timer: `t-${pad(seed, 8)}-0000` }),
  classOf: (t) => keyClass(t.actor.key)
}

export const CREATED_CLASSES = ["short", "long"] as const
export const createds: Gen<typeof CREATED_CLASSES[number], Created> = {
  name: "created answers",
  classes: CREATED_CLASSES,
  schema: Created,
  of: (cls, seed) => ({ key: cls === "short" ? `create:${pad(seed, 6)}` : `create:${pad(seed, 8)}-1d2e-5f60-7a8b-${"c".repeat(12)}` }),
  classOf: (c) => c.key.length > 20 ? "long" : "short"
}

export const CANCELLED_CLASSES = ["interrupted", "ended-result", "ended-error", "bare"] as const
export const cancelleds: Gen<typeof CANCELLED_CLASSES[number], Cancelled> = {
  name: "cancel answers",
  classes: CANCELLED_CLASSES,
  schema: Cancelled,
  of: (cls, seed) =>
    cls === "interrupted" ? { cancelled: true, end: { interrupted: true } } : cls === "ended-result" ? { cancelled: false, end: { result: seed } }
      : cls === "ended-error" ? { cancelled: false, end: { error: `refused ${seed}` } } : { cancelled: false },
  classOf: (c) => c.end === undefined ? "bare" : c.cancelled ? "interrupted" : "result" in c.end ? "ended-result" : "ended-error"
}

export const TIMER_CANCELLED_CLASSES = ["dropped", "not-pending"] as const
export const timerCancelleds: Gen<typeof TIMER_CANCELLED_CLASSES[number], TimerCancelled> = {
  name: "timer cancel answers",
  classes: TIMER_CANCELLED_CLASSES,
  schema: TimerCancelled,
  of: (cls) => ({ cancelled: cls === "dropped" }),
  classOf: (t) => t.cancelled ? "dropped" : "not-pending"
}

export const CONNECTION_CLASSES = ["local", "named", "production", "no-types", "reserved-name"] as const
export const connections: Gen<typeof CONNECTION_CLASSES[number], ConnectionInfo> = {
  name: "connections",
  classes: CONNECTION_CLASSES,
  schema: ConnectionInfo,
  of: (cls, seed) => {
    const base = { name: "local", url: `http://127.0.0.1:${7400 + seed}`, types: ["counter", "cart", "order"], production: false }
    switch (cls) {
      case "local": return base
      case "named": return { ...base, name: `staging-${seed}`, url: `https://staging-${seed}.example.com` }
      case "production": return { ...base, name: "prod", url: "https://shop.example.com", production: true }
      case "no-types": return { ...base, types: [] }
      case "reserved-name": return { ...base, name: `eu/1 ?#%${seed}` }
    }
  },
  classOf: (c) => c.production ? "production" : c.types.length === 0 ? "no-types" : /[/?#% ]/.test(c.name) ? "reserved-name" : c.name === "local" ? "local" : "named"
}

export const ROUTE_CLASSES = ["list", "events", "actor-state", "actor-events", "reserved-key", "reserved-connection"] as const
export const routes: Gen<typeof ROUTE_CLASSES[number], Route> = {
  name: "routes",
  classes: ROUTE_CLASSES,
  schema: Route,
  of: (cls, seed) => {
    const connection = ["local", "prod", "staging-eu"][seed % 3]!
    const type = ["counter", "cart", "order"][seed % 3]!
    const plainKey = actorRefs.of(seed % 2 === 0 ? "create" : "arg", seed).key
    switch (cls) {
      case "list": return { connection, screen: Screen.Actors() }
      case "events": return { connection, screen: Screen.Events() }
      case "actor-state": return { connection, screen: Screen.Actor({ type, key: plainKey }) }
      case "actor-events": return { connection, screen: Screen.Actor({ type, key: plainKey, tab: "events" }) }
      case "reserved-key": return { connection, screen: Screen.Actor({ type, key: actorRefs.of(seed % 2 === 0 ? "reserved" : "wide", seed).key, ...(seed % 3 === 0 ? { tab: "events" as const } : {}) }) }
      case "reserved-connection": return { connection: NAMES(3) + seed, screen: seed % 2 === 0 ? Screen.Events() : Screen.Actor({ type, key: plainKey }) }
    }
  },
  classOf: (r) =>
    /[/?#% ]/.test(r.connection) ? "reserved-connection"
      : r.screen._tag === "Actors" ? "list" : r.screen._tag === "Events" ? "events"
      : /[^\u0000-\u007f]|[/?#% ']/.test(r.screen.key) ? "reserved-key"
      : r.screen.tab === "events" ? "actor-events" : "actor-state"
}

export const WRITE_CLASSES = ["create", "call", "submit", "cancel", "cancel-timer"] as const
export const writes: Gen<typeof WRITE_CLASSES[number], Write> = {
  name: "writes",
  classes: WRITE_CLASSES,
  schema: Write as unknown as Schema.Codec<Write, any>,
  of: (cls, seed) => {
    const type = ["counter", "cart", "order"][seed % 3]!
    const key = KEYS(seed)
    switch (cls) {
      case "create": return Write.Create({ type, argument: seed % 2 === 0 ? { start: seed } : { owner: `it's ${seed}` } })
      case "call": return Write.Call({ type, key, method: "add", argument: { by: seed } })
      case "submit": return Write.Submit({ type, key, method: "put", argument: { sku: `sku $${seed}`, qty: 1 } })
      case "cancel": return Write.Cancel({ receipt: receipts.of(RECEIPT_CLASSES[seed % 3]!, seed) })
      case "cancel-timer": return Write.CancelTimer({ timer: timerRefs.of(RECEIPT_CLASSES[seed % 3]!, seed) })
    }
  },
  classOf: (w) => w._tag === "CancelTimer" ? "cancel-timer" : (w._tag.toLowerCase() as typeof WRITE_CLASSES[number])
}

export const ERROR_CLASSES = ["unreachable", "refused", "unsupported", "not-found", "bad-answer"] as const
export const errors: Gen<typeof ERROR_CLASSES[number], ShemError> = {
  name: "Shem errors",
  classes: ERROR_CLASSES,
  schema: ShemError as unknown as Schema.Codec<ShemError, any>,
  of: (cls, seed) => new ShemError({ kind: cls, status: cls === "unreachable" ? null : 400 + (seed % 100), message: `${cls} ${seed}` }),
  classOf: (e) => e.kind
}

export const SCOPE_CLASSES = ["all", "type", "actor"] as const
export const scopes: Gen<typeof SCOPE_CLASSES[number], EventScope> = {
  name: "event scopes",
  classes: SCOPE_CLASSES,
  schema: EventScope,
  of: (cls, seed) => cls === "all" ? {} : cls === "type" ? { actor: "counter" } : { actor: "cart", key: KEYS(seed) },
  classOf: (s) => s.key !== undefined ? "actor" : s.actor !== undefined ? "type" : "all"
}

export const ACTOR_PAGE_CLASSES = ["empty-last", "last", "with-next"] as const
export const actorPages: Gen<typeof ACTOR_PAGE_CLASSES[number], ActorPage> = {
  name: "actor pages as Shem answers them",
  classes: ACTOR_PAGE_CLASSES,
  schema: ActorPage,
  of: (cls, seed) => {
    const rows = cls === "empty-last" ? [] : pages.of("many", seed).map(({ type: _, ...r }) => r)
    return { actor: "counter", actors: rows, next: cls === "with-next" ? rows[rows.length - 1]!.key : null }
  },
  classOf: (p) => p.next !== null ? "with-next" : p.actors.length === 0 ? "empty-last" : "last"
}



// ---------------------------------------------------------------- job events (ticket 191's job watch)

/** The saved connections the job generator's events fall on, and one it never saves. */
export const JOB_SAVED = ["local", "prod", "staging-eu"] as const
export const JOB_UNSAVED = "elsewhere-unsaved"
const JOB_STATES = ["queued", "running", "paused", "done", "failed", "cancelled"] as const
/** A job event's class: its state, and whether it is on a saved connection. */
export const JOB_EVENT_CLASSES = [...JOB_STATES.map((s) => `${s}-saved` as const), ...JOB_STATES.map((s) => `${s}-unsaved` as const)] as const
export const jobEvents: Gen<typeof JOB_EVENT_CLASSES[number], JobEvent> = {
  name: "job events",
  classes: JOB_EVENT_CLASSES,
  of: (cls, seed) => {
    const [state, where] = cls.split("-") as [JobState, "saved" | "unsaved"]
    return { connection: where === "saved" ? JOB_SAVED[seed % JOB_SAVED.length]! : JOB_UNSAVED, job: `job-${seed % 3}`, state, at: at(seed) }
  },
  classOf: (e) => `${e.state}-${(JOB_SAVED as ReadonlyArray<string>).includes(e.connection) ? "saved" : "unsaved"}` as typeof JOB_EVENT_CLASSES[number]
}

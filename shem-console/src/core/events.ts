/**
 * Events, the live tail (guide §5.3, C10, ticket 221): the Events screen's Logic, shared by both hosts (#365 mounts
 * it in the terminal). It is the one tail of event-tail.ts (#189), composed: its messages, its reducer and its
 * batches carry the wires in, and this adds what the screen shows around them.
 *
 * - **The cap.** The newest `EVENTS_CAP` (1 000) wires are kept; the screen says how many arrived in the last minute
 *   beside them ("showing 1 000 of 1 920 in the last minute (cap)") and the rate ("32 wires/s"), counted by the
 *   wires' own times, over the last `WINDOW_S` seconds (decision 1131).
 * - **The filter.** The query language over the wires' own fields (`EVENT_FIELDS`: type, key, wire, method, handle,
 *   end), run here over the wires kept: a changed filter applies at once to all of them, and to each one that
 *   arrives (decision 1132).
 * - **Where no stream is served.** Golem and Cloudflare answer the stream with 501: the screen says so, with what to
 *   use instead, and reads nothing more (a Golem inspect wakes its agent, decision 514; a Cloudflare listing wakes
 *   every object, C11). Elsewhere (Cluster, an older Shem's 404) it lists the first `WATCH_MAX` actors and polls
 *   their `inspect` within C11's budget (`pollPlan`), each change of turn a row (decision 1133).
 */
import { Clock, Effect, Schedule, Schema, Stream } from "effect"
import type { Reactivity } from "effect/reactivity"
import { Component, Subscription, UiSchema } from "effect/ui"
import { measured } from "./actor-list.ts"
import { followed, following, ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import { pollsForEvents, traitsOf } from "./cost.ts"
import { type ActorId, ShemEvent, type ShemError } from "./domain.ts"
import { BATCH_MAX, BATCH_MS, EventTailEvents, EventTailMessage, eventTailInit, EventTailModel, reduce as reduceTail } from "./event-tail.ts"
import { countsFollower } from "./counts-follow.ts"
import { BUDGET, type Budget, pollPlan, Provider } from "./live.ts"
import { timeOf, windowOf } from "./layout.ts"
import { type Field, parse, type Query, runnable, type Term, type Value } from "./query.ts"
import { type Head, type Table, tailScreen } from "./screens.ts"
import { Shown, telling } from "./hints.ts"

/** The newest wires kept and shown. */
export const EVENTS_CAP = 1_000
/** The window the count and the rate are over, in seconds. */
export const WINDOW_S = 60
/** The most actors polled where no stream is served: C11's 60 reads a minute at its longest interval, one each. */
export const WATCH_MAX = 60

const row = { from: "row" } as const
/** The fields the Events filter takes: a wire's own (`type` is its actor's type). */
export const EVENT_FIELDS: ReadonlyArray<Field> = [
  { name: "type", ops: [":"], values: { kind: "word" }, source: row },
  { name: "key", ops: [":", "~"], values: { kind: "word" }, source: row },
  { name: "wire", ops: [":"], values: { kind: "one-of", values: ["init", "invoke", "call", "element", "end"] }, source: row },
  { name: "method", ops: [":"], values: { kind: "word" }, source: row },
  { name: "handle", ops: [":", "~"], values: { kind: "word" }, source: row },
  { name: "end", ops: [":"], values: { kind: "one-of", values: ["result", "error", "defect", "interrupted"] }, source: row }
]

const word = (v: Value) => (v._tag === "Text" ? v.text : v._tag === "Number" ? String(v.value) : `${v.amount}${v.unit}`)

/** A field of a wire, or of a polled change (`wire`, `method`, `handle` and `end` are none on a change). */
interface Subject { readonly actor: string; readonly key: string; readonly wire?: string | undefined; readonly method?: string | undefined; readonly handle?: string | undefined; readonly end?: string | undefined }

const one = (t: Term, v: Value, s: Subject): boolean => {
  const w = word(v)
  switch (t.field) {
    case "type": return s.actor === w
    case "key": return t.op === "~" ? s.key.includes(w) : s.key.startsWith(w)
    case "wire": return s.wire === w
    case "method": return s.method === w
    case "handle": return s.handle !== undefined && (t.op === "~" ? s.handle.includes(w) : s.handle === w)
    case "end": return s.end === w
  }
  return true
}

/** Whether `s` matches `q`: every term, each by any of its values, a `-` term by none of them. */
export const matchesEvent = (q: Query, s: Subject): boolean => q.terms.every((t) => t.values.some((v) => one(t, v, s)) !== t.negated)

/** The query a filter's text runs: what parses of it (up to an error, as the actor lists keep). */
export const filterOf = (text: string, types?: ReadonlyArray<string>) => runnable(parse(text, { fields: EVENT_FIELDS, types }))

// ---------------------------------------------------------------- how the screen follows

/** A change of turn a poll saw. */
export const Change = Schema.Struct({ at: Schema.String, actor: Schema.String, key: Schema.String, from: Schema.Number, to: Schema.Number })
export type Change = typeof Change.Type

/** How the screen follows, once it knows: the stream is none of these (`null`). */
export const Follow = UiSchema.TaggedEnum({
  /** Polling `inspect` of `watched` actors every `everyMs` (`more`: the provider holds more than were watched;
   *  `missing`: what an older Shem answered, where `GET /?events` is no route, a 404, and `null` on a 501). */
  Polling: { provider: Provider, everyMs: Schema.Number, watched: Schema.Number, more: Schema.Boolean, missing: Schema.NullOr(Schema.String) },
  /** No stream, and nothing read in its place (Golem, Cloudflare). */
  Unsupported: { provider: Provider }
})
export type Follow = typeof Follow.Type

export const EventsMessage = UiSchema.TaggedEnum({
  // (the tail's own, event-tail.ts's EventTailMessage, which its reducer takes)
  ReceivedEvents: { events: Schema.Array(ShemEvent) },
  LostStream: { message: Schema.String },
  ToggledPause: {},
  MovedCursor: { by: Schema.Number },
  MovedToEdge: { edge: Schema.Literals(["first", "last"]) },
  RequestedOpen: {},
  ChangedViewport: { rows: Schema.Number },
  /** The web's card, as the browser measured it (ticket 441): its width, the cells' `ch`, or the headers' (ticket
   *  439), in CSS pixels. */
  MeasuredCard: { width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) },
  // (the screen's)
  ChangedFilter: { text: Schema.String },
  Followed: { follow: Follow },
  Polled: { changes: Schema.Array(Change) },
  /** The clock, once a second: the window moves on while nothing arrives. */
  Ticked: { now: Schema.Number }
})
export type EventsMessage = typeof EventsMessage.Type

export const EventsModel = Schema.Struct({
  /** The tail (event-tail.ts): the wires the filter matches of the kept, its pause, cursor and held. */
  tail: EventTailModel,
  /** The newest `EVENTS_CAP` wires that arrived, matched or not, newest first: what a changed filter runs over. */
  kept: Schema.Array(ShemEvent),
  /** Every wire that arrived since the screen opened, matched or not. */
  arrived: Schema.Number,
  /** Wires that arrived since the tail paused (`kept`'s first of them are held): 0 while live. */
  sincePause: Schema.Number,
  /** Arrivals a second over the window: `[second, n]`, oldest first. */
  buckets: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
  /** The first second anything arrived: the rate's span until the window is full. */
  first: Schema.NullOr(Schema.Number),
  /** The latest second seen, by the clock or a wire. */
  now: Schema.Number,
  filter: Schema.String,
  follow: Schema.NullOr(Follow),
  /** Changes a poll saw, newest first. */
  changes: Schema.Array(Change),
  /** The web's card as measured (ticket 441), what `fitCard` fits the columns to; absent in the terminal. */
  card: Schema.optional(Schema.Struct({ width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }))
})
export type EventsModel = typeof EventsModel.Type

export const eventsInit = (viewport = 20): EventsModel =>
  ({ tail: eventTailInit(viewport), kept: [], arrived: 0, sincePause: 0, buckets: [], first: null, now: 0, filter: "", follow: null, changes: [] })

const secondOf = (at: string) => {
  const t = Date.parse(at)
  return Number.isNaN(t) ? null : Math.floor(t / 1000)
}

/** `buckets` with `arrived` counted and everything before the last `WINDOW_S` seconds to `now` dropped. */
const counted = (buckets: EventsModel["buckets"], arrived: ReadonlyArray<number>, now: number): EventsModel["buckets"] => {
  const by = new Map<number, number>(buckets.map(([s, n]) => [s, n]))
  for (const s of arrived) by.set(s, (by.get(s) ?? 0) + 1)
  return [...by.entries()].filter(([s]) => s > now - WINDOW_S).sort(([a], [b]) => a - b)
}

const capped = (tail: EventTailModel): EventTailModel =>
  tail.rows.length <= EVENTS_CAP ? tail : { ...tail, rows: tail.rows.slice(0, EVENTS_CAP), cursor: Math.min(tail.cursor, EVENTS_CAP - 1) }

export const reduce = (model: EventsModel, message: EventsMessage, types?: ReadonlyArray<string>): EventsModel => {
  switch (message._tag) {
    case "ReceivedEvents": {
      if (message.events.length === 0) return model
      const q = filterOf(model.filter, types)
      const seconds = message.events.flatMap((e) => { const s = secondOf(e.at); return s === null ? [] : [s] })
      const now = Math.max(model.now, ...seconds)
      const tail = capped(reduceTail(model.tail, EventTailMessage.ReceivedEvents({ events: message.events.filter((e) => matchesEvent(q, e)) })))
      return {
        ...model, tail: { ...tail, error: null },
        kept: [...message.events.slice(-EVENTS_CAP).reverse(), ...model.kept].slice(0, EVENTS_CAP), arrived: model.arrived + message.events.length,
        sincePause: model.tail.paused ? model.sincePause + message.events.length : 0,
        buckets: counted(model.buckets, seconds, now), first: model.first ?? (seconds.length === 0 ? null : Math.min(...seconds)), now
      }
    }
    case "ToggledPause": case "MovedCursor": case "MovedToEdge": {
      const tail = capped(reduceTail(model.tail, message))
      return { ...model, tail, sincePause: tail.paused ? model.sincePause : 0 }
    }
    case "MeasuredCard":
      return { ...model, card: measured(model.card, message) }
    case "LostStream": case "RequestedOpen": case "ChangedViewport":
      return { ...model, tail: reduceTail(model.tail, message) }
    case "ChangedFilter": {
      const q = filterOf(message.text, types)
      const held = Math.min(model.sincePause, model.kept.length)
      return {
        ...model, filter: message.text,
        tail: {
          ...model.tail, cursor: 0,
          rows: model.kept.slice(held).filter((e) => matchesEvent(q, e)),
          held: model.kept.slice(0, held).filter((e) => matchesEvent(q, e)).reverse()
        }
      }
    }
    case "Followed":
      return { ...model, follow: message.follow }
    case "Polled":
      return message.changes.length === 0 ? model : { ...model, changes: [...[...message.changes].reverse(), ...model.changes].slice(0, EVENTS_CAP) }
    case "Ticked": {
      const now = Math.max(model.now, Math.floor(message.now / 1000))
      return now === model.now ? model : { ...model, now, buckets: counted(model.buckets, [], now) }
    }
  }
}

/** The wires that arrived in the window, and the rate: those over the seconds the window spans so far. */
export const rateOf = (model: EventsModel): { readonly inWindow: number; readonly perSecond: number } => {
  const inWindow = model.buckets.reduce((n, [, k]) => n + k, 0)
  const span = model.first === null ? WINDOW_S : Math.max(1, Math.min(WINDOW_S, model.now - model.first + 1))
  return { inWindow, perSecond: Math.round(inWindow / span) }
}

// ---------------------------------------------------------------- the streams

/** The first `WATCH_MAX` actors listed, type by type in the connection's order. */
const watchList = Effect.gen(function*() {
  const client = yield* ShemClient
  const watched: Array<ActorId> = []
  let more = false
  for (const type of client.connection.types) {
    if (watched.length >= WATCH_MAX) { more = true; break }
    const page = yield* client.actors(type, { limit: WATCH_MAX - watched.length, after: null }).pipe(Effect.orElseSucceed(() => null))
    if (page === null) continue
    watched.push(...page.actors.map((a) => ({ type, key: a.key })))
    if (page.next !== null) more = true
  }
  return { watched, more }
})

/** `watched` polled with `inspect` every `everyMs`: each pass's changes of turn, from the first read on. */
export const pollTurns = (watched: ReadonlyArray<ActorId>, everyMs: number): Stream.Stream<EventsMessage, never, ShemClient> =>
  Stream.unwrap(Effect.gen(function*() {
    const client = yield* ShemClient
    const seen = new Map<string, number>()
    const pass = Effect.gen(function*() {
      const changes: Array<Change> = []
      for (const a of watched) {
        const turn = yield* client.inspect(a.type, a.key).pipe(Effect.map((d) => d.turn), Effect.orElseSucceed(() => null))
        if (turn === null) continue
        const id = `${a.type}/${a.key}`, before = seen.get(id)
        seen.set(id, turn)
        if (before !== undefined && before !== turn) changes.push({ at: new Date(yield* Clock.currentTimeMillis).toISOString(), actor: a.type, key: a.key, from: before, to: turn })
      }
      return EventsMessage.Polled({ changes })
    })
    return Stream.concat(Stream.fromEffect(pass), Stream.fromSchedule(Schedule.spaced(everyMs)).pipe(Stream.mapEffect(() => pass)))
  }))

/**
 * What the Events screen follows on a connection whose provider is `provider`: the stream, in batches; where it is
 * not served (501, or 404 on an older Shem), the unsupported state on Golem and Cloudflare, and elsewhere a poll of
 * the actors listed within `budget`.
 */
export const follow = (provider: Provider, budget: Budget = BUDGET): Stream.Stream<EventsMessage, never, ShemClient | Reactivity.Reactivity> => {
  const fallback = (e: ShemError): Stream.Stream<EventsMessage, never, ShemClient> => {
    const missing = e.kind === "not-found" ? e.message : null
    // (no poll where its reads would wake every object or apply queued work: the provider's traits, decision 984)
    if (!pollsForEvents(provider)) return Stream.make(EventsMessage.Followed({ follow: Follow.Unsupported({ provider }) }))
    return Stream.unwrap(Effect.gen(function*() {
      const { watched, more } = yield* watchList
      const plan = pollPlan(watched.length, budget)
      // (WATCH_MAX fits the budget at its longest interval: a plan refused is a budget smaller than C11's)
      if (plan._tag === "Refused") return Stream.make(EventsMessage.LostStream({ message: copy.events.refused(plan.readsPerMinute, plan.budget) }))
      return Stream.concat(
        Stream.make(EventsMessage.Followed({ follow: Follow.Polling({ provider, everyMs: plan.everyMs, watched: watched.length, more, missing }) })),
        watched.length === 0 ? Stream.empty : pollTurns(watched, plan.everyMs))
    }))
  }
  return Stream.unwrap(Effect.gen(function*() {
    // (ticket 432, decision 1136: an actor created, an `init` wire, has the counts read again, at most once in 2 s,
    //  where the provider's listing is cheap; so the sidebar's counts follow this stream while Events is live)
    const counted = yield* countsFollower(provider)
    return following({}, (events) => events.pipe(Stream.groupedWithin(BATCH_MAX, `${BATCH_MS} millis`), Stream.tap(counted)))
  })).pipe(
    // (a lost stream is said, and the stream parked until a refresh asks it again: ticket 575)
    Stream.map(followed({
      Heard: (events): EventsMessage => EventsMessage.ReceivedEvents({ events }),
      Lost: (message): EventsMessage => EventsMessage.LostStream({ message })
    })),
    Stream.catch((e: ShemError) => e.kind === "unsupported" || e.kind === "not-found" ? fallback(e) : Stream.make(EventsMessage.LostStream({ message: e.message })))
  )
}

// ---------------------------------------------------------------- the screen

const EVENT_IDS = ["time", "actor", "wire", "method", "handle", "end"] as const
/** The most cells each column takes: the time `12:34:56.789`, the wire `element`, an end `✗ interrupted`; the actor
 *  takes the rest of the card, and fitting counts it at no more than 24; a longer method or handle is cut with …. */
export const EVENT_WANT_MAX: Readonly<Record<typeof EVENT_IDS[number], number>> = { time: 12, actor: 24, wire: 7, method: 16, handle: 16, end: 13 }

/**
 * The tail's columns as heads (ticket 432), for a host that fits them to its room with 422's `fitHeads` and names
 * what went with `hiddenNote`: the time, the actor and the wire always stay (the actor takes the rest, cut with …);
 * when narrow the handle goes first, then the method, then the end. Each `want` is the widest of its head and the
 * cells drawn, in characters, at most `EVENT_WANT_MAX`, so no column keeps room another needs.
 */
export const eventHeads = (rows: ReadonlyArray<{ readonly cells: ReadonlyArray<string> }>): ReadonlyArray<Head> =>
  EVENT_IDS.map((id, i): Head => {
    const label = copy.tail.columns[i]!
    const widest = rows.reduce((w, r) => Math.max(w, [...(r.cells[i] ?? "")].length), label.length)
    return {
      id, label, sort: null, order: "none", path: null, want: Math.min(EVENT_WANT_MAX[id], widest),
      drop: ({ time: null, actor: null, wire: null, method: 2, handle: 1, end: 3 })[id]
    }
  })

export interface EventsScreen {
  /** The tail's table (`tailScreen`'s), or the changes polled. */
  readonly table: Table
  /** The table's columns, which a host fits to its room (`fitHeads`); a row's cells follow them. */
  readonly heads: ReadonlyArray<Head>
  readonly paused: boolean
  /** "● live" or "○ paused"; none where nothing streams. */
  readonly live: string | null
  /** "32 wires/s", while it streams. */
  readonly rate: string | null
  /** "12 new since", while paused. */
  readonly held: string | null
  /** "showing 1 000 of 1 920 in the last minute (cap)". */
  readonly count: string | null
  /** "40 match", while a filter is given. */
  readonly match: string | null
  /** The filter's error, at the token in error. */
  readonly filterError: string | null
  /** How it follows where no stream is served: the unsupported state (`table` none), or the poll. */
  readonly notice: { readonly title: string; readonly text: string; readonly unsupported: boolean } | null
  /** The waiting, failed or empty state, in place of the table. */
  readonly placeholder: string | null
  readonly keys: ReadonlyArray<readonly [string, string]>
}

const changeCells = (c: Change): ReadonlyArray<string> =>
  [timeOf(c.at), `${c.actor} ${c.key}`, copy.events.polledWire, copy.none, copy.none, copy.events.polledEnd(c.from, c.to)]

export const eventsScreen = (model: EventsModel, types?: ReadonlyArray<string>): EventsScreen => {
  const parsed = parse(model.filter, { fields: EVENT_FIELDS, types })
  const filterError = parsed._tag === "Invalid" ? parsed.error.message : null
  const filtered = model.filter.trim() !== ""
  const f = model.follow
  if (f !== null && f._tag === "Unsupported") {
    // (the words for a provider whose inspect applies queued work, else for one whose listing wakes every object: its
    //  traits, never its name, decision 984)
    const notice = traitsOf(f.provider).inspectAsks
      ? { title: copy.events.unsupported.golem.title, text: copy.events.unsupported.golem.text, unsupported: true }
      : { title: copy.events.unsupported.cloudflare.title, text: copy.events.unsupported.cloudflare.text, unsupported: true }
    return {
      table: { columns: copy.tail.columns, rows: [], start: 0, total: 0 }, heads: eventHeads([]), paused: false, live: null, rate: null, held: null, count: null, match: null,
      filterError, notice, placeholder: null, keys: [["esc", "back"]]
    }
  }
  if (f !== null && f._tag === "Polling") {
    const q = runnable(parsed)
    const shown = model.changes.filter((c) => matchesEvent(q, c))
    const { start, end } = windowOf(shown.length, 0, model.tail.viewport)
    const name = copy.events.providers[f.provider]
    const rows = shown.slice(start, end).map((c, i) => ({ id: `${c.at}/${c.actor}/${c.key}/${c.to}/${start + i}`, cells: changeCells(c), selected: false, tone: null }))
    return {
      table: { columns: copy.tail.columns, start, total: shown.length, rows },
      heads: eventHeads(rows), paused: false, live: null, rate: null, held: null, count: null, match: filtered ? copy.events.match(shown.length) : null, filterError,
      // (an older Shem's 404 says the route is missing, in its own words; a provider's 501, that it serves no stream)
      notice: f.missing !== null
        ? { title: copy.events.polling.noRoute, text: copy.events.polling.noRouteText(f.missing, f.watched, Math.round(f.everyMs / 1000), f.more), unsupported: false }
        : { title: copy.events.polling.title(name), text: copy.events.polling.text(name, f.watched, Math.round(f.everyMs / 1000), f.more), unsupported: false },
      placeholder: model.tail.error !== null ? copy.failed(model.tail.error) : shown.length === 0 ? (filtered && model.changes.length > 0 ? copy.events.noMatch : copy.events.polling.waiting) : null,
      keys: [["esc", "back"]]
    }
  }
  const tail = tailScreen(model.tail)
  const { inWindow, perSecond } = rateOf(model)
  const paused = model.tail.paused
  return {
    table: tail.table, heads: eventHeads(tail.table.rows), paused, live: tail.live,
    rate: model.first === null ? null : copy.events.rate(perSecond),
    held: paused && model.tail.held.length > 0 ? copy.events.newSince(model.tail.held.length) : null,
    // (drawn from the start, `showing 0 of 0` before the first wire, as the terminal's tail draws its count)
    count: copy.events.showing(model.tail.rows.length, inWindow, model.kept.length >= EVENTS_CAP && inWindow > EVENTS_CAP),
    match: filtered ? copy.events.match(model.tail.rows.length) : null,
    filterError, notice: null,
    placeholder: model.tail.error !== null ? copy.failed(model.tail.error) : model.tail.rows.length > 0 ? null : filtered && model.kept.length > 0 ? copy.events.noMatch : copy.tail.waiting,
    keys: tail.keys
  }
}

export const EventsLogic = Component.define({
  name: "Events",
  /** `live`: follow the connection (off in a test that sends the messages itself); `active`: the keys and the clock. */
  props: Schema.Struct({ provider: Provider, types: Schema.Array(Schema.String), live: Schema.Boolean, active: Schema.Boolean, rows: Schema.Number, width: Schema.Number,
    /** Whether the host draws key hints from what the list shows: it is told `Shown` (ticket 475). */
    tells: Schema.optional(Schema.Boolean) }),
  model: EventsModel,
  message: EventsMessage,
  events: EventTailEvents
}).logic({
  init: ($) => eventsInit($.props.rows),
  onPropsChange: (props, previous) => props.rows !== previous.rows ? EventsMessage.ChangedViewport({ rows: props.rows }) : undefined,
  // (what the screen shows told to the frame as it changes, where the host draws its key hints: ticket 475)
  update: ($, message) => telling($, (() => {
    const next = reduce($.model, message, $.props.types)
    if (message._tag === "RequestedOpen") {
      const r = $.model.tail.rows[$.model.tail.cursor]
      return r === undefined ? next : $.set(next).emit(EventTailEvents.Opened({ type: r.actor, key: r.key }))
    }
    return next.tail.paused !== $.model.tail.paused ? $.set(next).emit(EventTailEvents.Paused({ paused: next.tail.paused })) : next
  })(), (m) => ({ rows: m.tail.rows.length }), (s) => EventTailEvents.Shown(s)),
  // (the stream, and the clock; the stream's Subscription lives while the screen does, so a filter changes no read)
  subscriptions: ({ props }) => [
    props.live && Subscription.make("follow", [props.provider], ([provider]) => follow(provider)),
    props.active && Subscription.make("clock", Stream.fromSchedule(Schedule.spaced("1 second")).pipe(
      Stream.mapEffect(() => Clock.currentTimeMillis), Stream.map((now) => EventsMessage.Ticked({ now }))))
  ]
})

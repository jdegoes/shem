/**
 * The actor list (guide §3, C5): every live actor of every type the application defines, by last activity, newest
 * first. Its rows come from `GET /<actor>` (the `LoadActors` Command); actors created while it is shown arrive from
 * the events stream (a Subscription the core owns) and wait behind "N new · show", so the cursor holds on its row
 * (guide, Focus and Esc: "a list keeps its order while the cursor has moved; new rows wait"; decision 757).
 *
 * The cursor is kept by identity (`type` and `key`), never only by index, so rows shown above it never move it off
 * its actor.
 *
 * Ticket 200 makes it the Actors screen's list:
 *
 * - **Its view** (`ListView`, screen.ts): a query (C6, query.ts) run here over the rows loaded, saying where it ran;
 *   state paths added as columns; a sort by a column (last activity, newest first, by default). A change of view is
 *   told to the frame (`ChangedView`), so the address, a link and a saved view carry it.
 * - **Paging:** `limit` rows at most are read (`PAGE_ROWS` at a time, `RequestedMore` for the next), up to `MAX_ROWS`.
 * - **Marks:** `Space` marks the focused row; a write key acts on the marked rows, else on the focused one, else
 *   (`c` with no row) opens New actor, each told to the frame (`RequestedWrite`), which opens its dialog; `d` on two
 *   marked rows of one type compares them (`Compared`). "All N matching" needs the provider to run the query (S10,
 *   #251): until then the list says "load all to act".
 * - **The cost notice** (C11, cost.ts): where a listing wakes actors (Cloudflare) the list asks before its first read,
 *   saying how many requests it makes, and reads again only by hand.
 * - **Saved views** (C7, saved-views.ts): `Save view` names the list's view and keeps it; `Copy link` copies its link.
 */
import { Duration, Effect, Schema, Stream } from "effect"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { firstPages, followed, following, RefreshStreams, ShemClient } from "./client.ts"
import { copy } from "./copy.ts"
import { costOf, traitsOf } from "./cost.ts"
import { countsFollower } from "./counts-follow.ts"
import { ActorId, ActorRow, type ActorPage, type ShemError } from "./domain.ts"
import { lastActivity } from "./layout.ts"
import { invalidations, Provider, typeKey } from "./live.ts"
import { evaluate, isStatePath, needs, parse, runnable, type Subject } from "./query.ts"
import { Shown, telling } from "./hints.ts"
import { linkOf } from "./routes.ts"
import { CopyText, nameProblem, SaveView } from "./saved-views.ts"
import { DEFAULT_SORT, ListView, Screen, Sort, SortColumn, viewOf, withView } from "./screen.ts"

/** What a write key asks for: each opens its dialog (#208 to #217), on the marked rows, else the focused one;
 *  `invoke` with no row is New actor. */
export const WriteAction = Schema.Literals(["retry", "rewind", "edit", "fork", "hold", "cancel", "invoke"])
export type WriteAction = typeof WriteAction.Type

/** An actor's state and mode, read with `inspect` for a query's state terms and the state columns. */
export const Detail = Schema.Struct({ state: Schema.Json, mode: Schema.NullOr(Schema.String) })
export type Detail = typeof Detail.Type

/** Each type whose listing failed while the others' read, with the server's words (ticket 520): a type that fails
 *  never hides another type's actors. */
export const Unread = Schema.Record(Schema.String, Schema.String)
export type Unread = typeof Unread.Type

export const ActorListMessage = UiSchema.TaggedEnum({
  RequestedLoad: {},
  /** R: the user's refresh, which reads the list as `RequestedLoad` does and asks a spent events stream again
   *  (ticket 575). A write's invalidation reads again without it. */
  RequestedRefresh: {},
  LoadedActors: { rows: Schema.Array(ActorRow), more: Schema.optional(Schema.Boolean), unread: Schema.optional(Unread) },
  FailedLoad: { message: Schema.String },
  ArrivedActors: { rows: Schema.Array(ActorRow) },
  MovedCursor: { by: Schema.Number },
  MovedToEdge: { edge: Schema.Literals(["first", "last"]) },
  RequestedShowNew: {},
  RequestedOpen: {},
  ChangedViewport: { rows: Schema.Number },
  /** The web's card, as the browser measured it (ticket 441): its width, the cells' `ch`, or the headers' (ticket
   *  439), in CSS pixels. */
  MeasuredCard: { width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) },
  // (ticket 200)
  ChangedQuery: { text: Schema.String },
  SortedBy: { by: SortColumn },
  AddedColumn: { path: Schema.String },
  RemovedColumn: { path: Schema.String },
  AppliedView: { view: Schema.optional(ListView) },
  ToggledMark: {},
  ClearedMarks: {},
  RequestedCompare: {},
  RequestedWrite: { action: WriteAction },
  RequestedAll: {},
  RequestedMore: {},
  LoadedDetails: { details: Schema.Record(Schema.String, Detail) },
  AcceptedCost: {},
  DeclinedCost: {},
  OpenedSave: {},
  ChangedSaveName: { text: Schema.String },
  SubmittedSave: {},
  ClosedSave: {},
  SavedView: { name: Schema.String },
  FailedSave: { message: Schema.String },
  RequestedCopyLink: {},
  CopiedLink: {},
  FailedCopy: { message: Schema.String }
})
export type ActorListMessage = typeof ActorListMessage.Type

export const ActorListEvents = UiSchema.TaggedEnum({
  Opened: { type: Schema.String, key: Schema.String },
  /** `d` on two marked rows of one type: the frame shows them side by side. */
  Compared: { type: Schema.String, key: Schema.String, other: Schema.String },
  /** The list's view changed: the frame's address carries it. */
  ChangedView: { view: Schema.optional(ListView) },
  /** A write key: its dialog, for these actors (none: New actor). */
  RequestedWrite: { action: WriteAction, actors: Schema.Array(ActorId) },
  /** What the list shows, for the frame's key hints (ticket 475): told only where the host asks (`tells`). */
  Shown: Shown.fields
})

/** Whether the list read, asks before it reads (the cost notice), or was told not now. */
export const Gate = Schema.Literals(["open", "ask", "held"])
export type Gate = typeof Gate.Type

export const ActorListModel = Schema.Struct({
  rows: Schema.Array(ActorRow),
  pending: Schema.Array(ActorRow),
  /** The row the cursor is on, by identity; `null` before the first rows. */
  cursor: Schema.NullOr(Schema.Struct({ type: Schema.String, key: Schema.String })),
  loaded: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** The types the last read could not list, each with the server's words (ticket 520); absent or empty: none. */
  unread: Schema.optional(Unread),
  viewport: Schema.Number,
  /** The one type shown (the sidebar's type beneath Actors), else every type. */
  only: Schema.optional(Schema.String),
  // (ticket 200: absent in a model from before it, each with its default)
  query: Schema.optional(Schema.String),
  columns: Schema.optional(Schema.Array(Schema.String)),
  sort: Schema.optional(Sort),
  marked: Schema.optional(Schema.Array(ActorId)),
  details: Schema.optional(Schema.Record(Schema.String, Detail)),
  /** The most rows read; `more` when the types hold more. */
  limit: Schema.optional(Schema.Number),
  more: Schema.optional(Schema.Boolean),
  gate: Schema.optional(Gate),
  provider: Schema.optional(Provider),
  /** How many types it reads (the cost notice counts a request a type at least). */
  types: Schema.optional(Schema.Number),
  /** The name typed for Save view while its field is open, else absent. */
  saving: Schema.optional(Schema.NullOr(Schema.String)),
  /** The list's last word (a key that could not act, a view saved), cleared by the next key that acts. */
  note: Schema.optional(Schema.NullOr(Schema.String)),
  /** The web's card as measured (ticket 441), what `fitCard` fits the columns to; absent in the terminal. */
  card: Schema.optional(Schema.Struct({ width: Schema.optional(Schema.Number), ch: Schema.optional(Schema.Number), head: Schema.optional(Schema.Number) }))
})
export type ActorListModel = typeof ActorListModel.Type

/** Every type's actors, a page of `PAGE` at a time, up to `MAX_ROWS` in all. */
export const PAGE = 1000
export const MAX_ROWS = 10_000
/** The rows read at first, and how many more each `RequestedMore` reads. */
export const PAGE_ROWS = 1000
/** The most actors inspected for a query's state terms or the state columns. */
export const DETAIL_ROWS = 200

export class LoadActors extends Command.Service<LoadActors>()("shem-console/LoadActors", {
  args: { limit: Schema.optional(Schema.Number) },
  success: ActorListMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ limit }) =>
      Effect.gen(function*() {
        const most = Math.min(MAX_ROWS, limit ?? MAX_ROWS)
        const rows: Array<ActorRow> = []
        const unread: Record<string, string> = {}
        let more = false, first: ShemError | undefined
        // (ticket 570: the types' first pages 8 at a time, taken in the connection's order as when each waited for
        //  the one before: each type's first page is asked for as much as the cap allows, cut to the room left, and
        //  its later pages read in turn)
        const types = client.connection.types
        const firstPage = firstPages(types, (type) => client.actors(type, { limit: Math.min(PAGE, most), after: null }))
        for (const [i, type] of types.entries()) {
          if (rows.length >= most) { more = true; break }
          const room = most - rows.length
          // (ticket 520: each type is read on its own, and one that fails is named with the server's words, never
          //  hiding another type's actors; only a read where every type failed fails the list)
          const read = yield* Effect.gen(function*() {
            const f = yield* firstPage(i)
            if (f._tag === "Failure") return yield* Effect.fail(f.failure)
            // (more than the room left: the read of the room alone would have said there was more)
            if (f.success.actors.length > room) return { mine: f.success.actors.slice(0, room).map((a) => ({ type, ...a })), more: true }
            const mine: Array<ActorRow> = f.success.actors.map((a) => ({ type, ...a }))
            let after = f.success.next
            while (after !== null && mine.length < room) {
              const page: ActorPage = yield* client.actors(type, { limit: Math.min(PAGE, room - mine.length), after })
              for (const a of page.actors) mine.push({ type, ...a })
              after = page.next
            }
            return { mine, more: after !== null }
          }).pipe(Effect.result)
          if (read._tag === "Failure") { unread[type] = read.failure.message; first ??= read.failure; continue }
          rows.push(...read.success.mine)
          if (read.success.more) more = true
        }
        if (first !== undefined && Object.keys(unread).length === client.connection.types.length) return ActorListMessage.FailedLoad({ message: first.message })
        return ActorListMessage.LoadedActors({ rows, more, ...(Object.keys(unread).length === 0 ? {} : { unread }) })
      })
  }))
}

/** The state and mode of `actors`, a few at a time; an actor that cannot be read is left out. */
export class InspectRows extends Command.Service<InspectRows>()("shem-console/InspectRows", {
  args: { actors: Schema.Array(ActorId) },
  success: ActorListMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ actors }) => Effect.forEach(actors, (a) =>
      client.inspect(a.type, a.key).pipe(
        Effect.map((d) => [idOf(a), { state: d.state, mode: d.mode?.name ?? null }] as const),
        Effect.catch(() => Effect.succeed(undefined))), { concurrency: 8 }).pipe(
      Effect.map((got) => ActorListMessage.LoadedDetails({ details: Object.fromEntries(got.filter((x) => x !== undefined)) })))
  }))
}

const same = (a: { readonly type: string; readonly key: string }, b: { readonly type: string; readonly key: string }) =>
  a.type === b.type && a.key === b.key
export const idOf = (a: { readonly type: string; readonly key: string }) => `${a.type}\u0000${a.key}`

/** Last activity first, then type, then key: the order the list loads in. */
export const ordered = (rows: ReadonlyArray<ActorRow>): ReadonlyArray<ActorRow> =>
  [...rows].sort((a, b) => {
    const x = lastActivity(a) ?? "", y = lastActivity(b) ?? ""
    return x !== y ? (x < y ? 1 : -1) : a.type !== b.type ? (a.type < b.type ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })

/** `rows` sorted as `sort` says, ties by the load's order (last activity, then type, then key). */
export const sorted = (rows: ReadonlyArray<ActorRow>, sort: Sort = DEFAULT_SORT): ReadonlyArray<ActorRow> => {
  const base = ordered(rows)
  if (sort.by === "activity" && sort.desc) return base
  const rank = new Map(base.map((r, i) => [idOf(r), i]))
  const value = (r: ActorRow): string | number => sort.by === "activity" ? lastActivity(r) ?? "" : sort.by === "turn" ? r.turn ?? 0 : r[sort.by]
  return [...base].sort((a, b) => {
    const x = value(a), y = value(b)
    const c = x === y ? 0 : x < y ? -1 : 1
    return c !== 0 ? (sort.desc ? -c : c) : rank.get(idOf(a))! - rank.get(idOf(b))!
  })
}

/** `rows` with each actor once: its newest row kept (a page read while the actor moved can name it twice). */
export const unique = (rows: ReadonlyArray<ActorRow>): ReadonlyArray<ActorRow> => {
  const seen = new Set<string>()
  return ordered(rows).filter((r) => {
    const id = idOf(r)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** The list's view as its model holds it, its defaults left out. */
export const listViewOf = (model: ActorListModel): ListView | undefined =>
  viewOf({ q: model.query ?? "", cols: model.columns ?? [], sort: model.sort ?? DEFAULT_SORT })

/** The query as it runs: the text up to an error, as the query bar shows it (C6). */
const queryOf = (model: ActorListModel) => runnable(parse(model.query ?? ""))

/** Whether the list reads its actors' state: a query's state or mode term, or a state column. */
export const needsDetail = (model: ActorListModel): boolean =>
  needs(queryOf(model)).detail || (model.columns ?? []).length > 0

/** Whether this provider's list may inspect its rows: not where an inspect wakes the actor (C11: on Golem it also
 *  applies its queued update; on Cloudflare each wakes its object). */
export const inspectsHere = (model: ActorListModel): boolean => !traitsOf(model.provider).inspectWakes

/** The rows shown: the rows loaded that match the query, in the view's sort. */
export const visible = (model: ActorListModel): ReadonlyArray<ActorRow> => {
  const q = queryOf(model)
  const rows = q.terms.length === 0 ? model.rows : (() => {
    const details = model.details ?? {}
    const subjects: ReadonlyArray<Subject & { readonly row: ActorRow }> = model.rows.map((r) => {
      const d = details[idOf(r)]
      return { type: r.type, key: r.key, turn: r.turn, active: r.active, created: r.created, ...(d === undefined ? {} : { detail: d }), row: r }
    })
    return evaluate(q, subjects, Date.now()).rows.map((s) => (s as typeof subjects[number]).row)
  })()
  return sorted(rows, model.sort ?? DEFAULT_SORT)
}

/** The cursor's index in the rows shown: 0 when it has none, or when its row is not shown. */
export const cursorIndex = (model: ActorListModel): number => {
  const c = model.cursor
  if (c === null) return 0
  const i = visible(model).findIndex((r) => same(r, c))
  return i < 0 ? 0 : i
}

const at = (rows: ReadonlyArray<ActorRow>, i: number) => {
  const r = rows[Math.min(Math.max(0, i), rows.length - 1)]
  return r === undefined ? null : { type: r.type, key: r.key }
}

/** The cursor kept on its actor if it is still shown, else on the first row shown. */
const kept = (model: ActorListModel): ActorListModel => {
  const rows = visible(model), c = model.cursor
  return { ...model, cursor: c !== null && rows.some((r) => same(r, c)) ? c : at(rows, 0) }
}

/** The row the cursor is on, if any row is shown. */
export const focused = (model: ActorListModel): ActorRow | undefined => {
  const rows = visible(model), c = model.cursor
  return c === null ? undefined : rows.find((r) => same(r, c))
}

/** The events stream's `init` wires, as rows: the actors created while the list is shown, a batch at a time. Each
 *  batch also goes to Events' counts follower (ticket 433, decision 1136's, from 432): where `provider`'s listing is
 *  cheap, a create has the counts read again, so the sidebar's follow the stream the list reads, no second one. */
export const arrivals = (provider: Provider) => Stream.unwrap(Effect.gen(function*() {
  const counted = yield* countsFollower(provider)
  return following({}, (events) => events.pipe(Stream.groupedWithin(256, "50 millis"), Stream.tap(counted)))
})).pipe(
  // (a lost stream says nothing more here: the list keeps what it has, and the tail says the stream was lost)
  Stream.map(followed({
    Heard: (events) => events.filter((e) => e.wire === "init").map((e): ActorRow => ({ type: e.actor, key: e.key, active: e.at })),
    Lost: (): ReadonlyArray<ActorRow> => []
  })),
  Stream.filter((rows) => rows.length > 0),
  Stream.map((rows) => ActorListMessage.ArrivedActors({ rows })),
  // (a lost stream says nothing more here: the list keeps what it has, and the tail says the stream was lost)
  Stream.catch(() => Stream.empty)
)

/** A write through the core to any type's actors (live.ts): the list reads again, its rows shown updated where they
 *  are, new ones waiting behind "N new" with the cursor held. */
export const written = Stream.unwrap(Effect.gen(function*() { return invalidations((yield* ShemClient).connection.types.map(typeKey)) })).pipe(
  Stream.debounce(Duration.millis(100)),
  Stream.map(() => ActorListMessage.RequestedLoad())
)

export const ActorListDef = {
  name: "ActorList",
  props: Schema.Struct({
    active: Schema.Boolean, rows: Schema.Number, width: Schema.Number,
    /** The one type it shows (else every type). */
    type: Schema.optional(Schema.String),
    /** Whether a host shows it (else it stays mounted, hidden, under what it opened); `active` when absent. */
    shown: Schema.optional(Schema.Boolean),
    /** Whether it stands beside an actor's detail, where it keeps its compact columns (decisions 1014, 1016). */
    beside: Schema.optional(Schema.Boolean),
    /** The view it opens with, and each one a link moves it to (ticket 200). */
    view: Schema.optional(ListView),
    /** The connection's provider, where known: the cost notice and what the list may read (C11). */
    provider: Schema.optional(Provider),
    /** The connection's name and its actor types, for a saved view, a link and the cost notice. */
    connection: Schema.optional(Schema.String),
    types: Schema.optional(Schema.Array(Schema.String)),
    /** Where a copied link points (the web page's origin); a bare path when absent (`shem console <link>`). */
    origin: Schema.optional(Schema.String),
    /** Settings' remap of single keys (C39; keys.ts's `KeyMap`), which the list's own keys follow like the frame's. */
    keymap: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
    /** Whether the host draws key hints from what the list shows: it is told `Shown` (ticket 475). */
    tells: Schema.optional(Schema.Boolean)
  }),
  model: ActorListModel,
  message: ActorListMessage,
  events: ActorListEvents
} as const

export const actorListInit = (viewport = 20, only?: string, view?: ListView, provider?: Provider, types = 1): ActorListModel => ({
  rows: [], pending: [], cursor: null, loaded: false, error: null, viewport, ...(only === undefined ? {} : { only }),
  query: view?.q ?? "", columns: [...(view?.cols ?? [])], sort: view?.sort ?? DEFAULT_SORT, marked: [], details: {},
  limit: PAGE_ROWS, more: false, gate: costOf("list", { provider: provider ?? "unknown", types: only === undefined ? types : 1 }).ask ? "ask" : "open",
  ...(provider === undefined ? {} : { provider }), types: only === undefined ? Math.max(1, types) : 1, saving: null, note: null
})

/** `rows` of the type the list shows (all, when it shows every type). */
const shownOf = (model: ActorListModel, rows: ReadonlyArray<ActorRow>): ReadonlyArray<ActorRow> =>
  model.only === undefined ? rows : rows.filter((r) => r.type === model.only)

/** The types the list shows that its last read could not list, in the connection's order of reading, each with the
 *  server's words (ticket 520): only the one type shown, where the list shows one. */
export const unreadOf = (model: ActorListModel): ReadonlyArray<readonly [type: string, message: string]> =>
  Object.entries(model.unread ?? {}).filter(([type]) => model.only === undefined || type === model.only)

const toggled = (marked: ReadonlyArray<ActorId>, a: ActorId): ReadonlyArray<ActorId> =>
  marked.some((m) => same(m, a)) ? marked.filter((m) => !same(m, a)) : [...marked, { type: a.type, key: a.key }]

/** A card's measures with a new one (ticket 441): a size of 0 (a hidden card) keeps the last. */
export const measured = (card: { readonly width?: number | undefined; readonly ch?: number | undefined; readonly head?: number | undefined } | undefined, m: { readonly width?: number | undefined; readonly ch?: number | undefined; readonly head?: number | undefined }) => ({
  ...card,
  ...(m.width !== undefined && m.width > 0 ? { width: m.width } : {}),
  ...(m.ch !== undefined && m.ch > 0 ? { ch: m.ch } : {}),
  ...(m.head !== undefined && m.head > 0 ? { head: m.head } : {})
})

/** The list's rules, host-free: the same transitions on the web and in the terminal. */
export const reduce = (model: ActorListModel, message: ActorListMessage): ActorListModel => {
  if ((message._tag === "LoadedActors" || message._tag === "ArrivedActors") && model.only !== undefined)
    message = { ...message, rows: shownOf(model, message.rows) }
  // (a key that acts clears the list's last word)
  const m: ActorListModel = message._tag === "LoadedActors" || message._tag === "ArrivedActors" || message._tag === "LoadedDetails" || message._tag === "ChangedViewport" || message._tag === "MeasuredCard" ? model : { ...model, note: null }
  switch (message._tag) {
    case "LoadedActors": {
      if (!m.loaded) {
        const rows = unique(message.rows)
        // (arrivals heard before the first page are pending only if the page does not have them)
        const shown = new Set(rows.map(idOf))
        const pending = m.pending.filter((r) => !shown.has(idOf(r)))
        return kept({ ...m, rows, pending, loaded: true, error: null, unread: message.unread ?? {}, more: message.more ?? false })
      }
      // (a reload: rows already shown are updated where they are; new ones wait)
      const page = unique(message.rows)
      const byId = new Map(page.map((r) => [idOf(r), r]))
      const rows = m.rows.map((r) => byId.get(idOf(r)) ?? r)
      const known = new Set([...m.rows, ...m.pending].map(idOf))
      const fresh = page.filter((r) => !known.has(idOf(r)))
      return kept({ ...m, rows, pending: [...m.pending, ...fresh], error: null, unread: message.unread ?? {}, more: message.more ?? false })
    }
    case "FailedLoad":
      return { ...m, loaded: true, error: message.message }
    case "ArrivedActors": {
      const known = new Set([...m.rows, ...m.pending].map(idOf))
      const fresh: Array<ActorRow> = []
      for (const r of message.rows) {
        const id = idOf(r)
        if (!known.has(id)) { known.add(id); fresh.push(r) }
      }
      return fresh.length === 0 ? m : { ...m, pending: [...m.pending, ...fresh] }
    }
    case "MovedCursor": {
      const rows = visible(m)
      return rows.length === 0 ? m : { ...m, cursor: at(rows, cursorIndex(m) + message.by) }
    }
    case "MovedToEdge": {
      const rows = visible(m)
      return rows.length === 0 ? m : { ...m, cursor: at(rows, message.edge === "first" ? 0 : rows.length - 1) }
    }
    case "RequestedShowNew": {
      if (m.pending.length === 0) return m
      return kept({ ...m, rows: ordered([...m.rows, ...m.pending]), pending: [] })
    }
    case "ChangedViewport":
      return { ...m, viewport: Math.max(1, Math.floor(message.rows)) }
    case "MeasuredCard":
      return { ...m, card: measured(m.card, message) }
    case "ChangedQuery":
      return kept({ ...m, query: message.text })
    case "SortedBy": {
      const s = m.sort ?? DEFAULT_SORT
      // (a column chosen again turns its order; a new one starts as its natural order: activity and turn largest first)
      const sort = s.by === message.by ? { by: s.by, desc: !s.desc } : { by: message.by, desc: message.by === "activity" || message.by === "turn" }
      return kept({ ...m, sort })
    }
    case "AddedColumn": {
      const path = message.path.trim()
      if (!isStatePath(path)) return { ...m, note: copy.list.notAPath(path) }
      return (m.columns ?? []).includes(path) ? m : { ...m, columns: [...(m.columns ?? []), path] }
    }
    case "RemovedColumn":
      return { ...m, columns: (m.columns ?? []).filter((c) => c !== message.path) }
    case "AppliedView":
      return kept({ ...m, query: message.view?.q ?? "", columns: [...(message.view?.cols ?? [])], sort: message.view?.sort ?? DEFAULT_SORT })
    case "ToggledMark": {
      const f = focused(m)
      return f === undefined ? m : { ...m, marked: toggled(m.marked ?? [], f) }
    }
    case "ClearedMarks":
      return { ...m, marked: [] }
    case "RequestedCompare": {
      const marked = m.marked ?? []
      if (marked.length !== 2) return { ...m, note: copy.list.compareTwo }
      if (marked[0]!.type !== marked[1]!.type) return { ...m, note: copy.list.compareOneType }
      return m
    }
    case "RequestedWrite":
      return (m.marked ?? []).length === 0 && focused(m) === undefined && message.action !== "invoke" ? { ...m, note: copy.list.noRow } : m
    case "RequestedAll":
      // (the provider runs no query yet, S10 #251: the bulk targets only what is loaded and marked)
      return { ...m, note: copy.list.loadAllToAct }
    case "RequestedMore":
      return m.more === true ? { ...m, limit: Math.min(MAX_ROWS, (m.limit ?? PAGE_ROWS) + PAGE_ROWS) } : m
    case "LoadedDetails":
      return kept({ ...m, details: { ...(m.details ?? {}), ...message.details } })
    case "AcceptedCost":
      return { ...m, gate: "open" }
    case "DeclinedCost":
      return { ...m, gate: "held" }
    case "OpenedSave":
      return { ...m, saving: m.saving ?? "" }
    case "ChangedSaveName":
      return m.saving === null || m.saving === undefined ? m : { ...m, saving: message.text }
    case "SubmittedSave": {
      if (m.saving === null || m.saving === undefined) return m
      const problem = nameProblem(m.saving)
      return problem === null ? m : { ...m, note: problem }
    }
    case "ClosedSave":
      return { ...m, saving: null }
    case "SavedView":
      return { ...m, saving: null, note: copy.views.saved(message.name) }
    case "FailedSave":
      return { ...m, note: copy.views.failed(message.message) }
    case "CopiedLink":
      return { ...m, note: copy.views.copied }
    case "FailedCopy":
      return { ...m, note: copy.views.copyFailed(message.message) }
    case "RequestedLoad":
    case "RequestedRefresh":
    case "RequestedOpen":
    case "RequestedCopyLink":
      return m
  }
}

/** The list screen this list is, with its view: what a saved view and a link name. */
export const screenOf = (model: ActorListModel): Screen =>
  withView(model.only === undefined ? Screen.Actors({}) : Screen.ActorsOfType({ type: model.only }), listViewOf(model))

/** The actors still to inspect for the view: the first `DETAIL_ROWS` loaded, less those read. */
export const toInspect = (model: ActorListModel): ReadonlyArray<ActorId> => {
  if (!needsDetail(model) || !inspectsHere(model)) return []
  const have = model.details ?? {}
  return model.rows.slice(0, DETAIL_ROWS).filter((r) => have[idOf(r)] === undefined).map((r) => ({ type: r.type, key: r.key }))
}

/** What the list shows, for the frame's key hints: the rows drawn, and the arrivals `n` would show (ticket 475). */
export const listShown = (model: ActorListModel): Shown => ({ rows: visible(model).length, fresh: model.pending.length })

const VIEW_CHANGES = new Set(["ChangedQuery", "SortedBy", "AddedColumn", "RemovedColumn"])

/** The actor list as a host-free `Logic`: a host adds its view (`Html.component(ActorListLogic)`,
 *  `OpenTui.component(ActorListLogic)`). Live arrivals run only while the list is the screen shown (`active`). */
export const ActorListLogic = Component.define(ActorListDef).logic({
  init: ($) => {
    const model = actorListInit($.props.rows, $.props.type, $.props.view, $.props.provider, $.props.types?.length ?? 1)
    return model.gate === "open" ? $.set(model).run(LoadActors.make({ limit: model.limit })) : model
  },
  onPropsChange: (props, previous) =>
    JSON.stringify(viewOf(props.view)) !== JSON.stringify(viewOf(previous.view)) ? ActorListMessage.AppliedView(props.view === undefined ? {} : { view: props.view })
      : props.rows !== previous.rows ? ActorListMessage.ChangedViewport({ rows: props.rows }) : undefined,
  // (what the list shows told to the frame as it changes, where the host draws its key hints: ticket 475)
  update: ($, message) => telling($, (() => {
    const before = $.model
    const next = reduce(before, message)
    // (the state the view needs, read once the rows are there)
    const inspect = (m: ActorListModel) => {
      const want = m.loaded ? toInspect(m) : []
      return want.length === 0 ? null : InspectRows.make({ actors: want })
    }
    const viewChanged = VIEW_CHANGES.has(message._tag) && JSON.stringify(listViewOf(next)) !== JSON.stringify(listViewOf(before))
    const told = (m: ActorListModel) => {
      const v = listViewOf(m)
      return ActorListEvents.ChangedView(v === undefined ? {} : { view: v })
    }
    switch (message._tag) {
      case "RequestedLoad":
        // (R reads by hand: where the list asks first, R is the answer)
        return $.set({ ...next, gate: "open" }).run(LoadActors.make({ limit: next.limit }))
      case "RequestedRefresh":
        // (and a spent events stream is asked again: ticket 575)
        return $.set({ ...next, gate: "open" }).run(LoadActors.make({ limit: next.limit })).run(RefreshStreams.make())
      case "AcceptedCost":
        return $.set(next).run(LoadActors.make({ limit: next.limit }))
      case "RequestedMore":
        return next.limit === before.limit ? next : $.set(next).run(LoadActors.make({ limit: next.limit }))
      case "LoadedActors": {
        const c = inspect(next)
        return c === null ? next : $.set(next).run(c)
      }
      case "RequestedOpen": {
        const c = focused(before)
        return c === undefined ? next : $.set(next).emit(ActorListEvents.Opened({ type: c.type, key: c.key }))
      }
      case "RequestedCompare": {
        const marked = before.marked ?? []
        return next.note === null && marked.length === 2
          ? $.set(next).emit(ActorListEvents.Compared({ type: marked[0]!.type, key: marked[0]!.key, other: marked[1]!.key }))
          : next
      }
      case "RequestedWrite": {
        const marked = before.marked ?? [], f = focused(before)
        const actors = marked.length > 0 ? marked : f === undefined ? [] : [{ type: f.type, key: f.key }]
        return next.note !== null ? next : $.set(next).emit(ActorListEvents.RequestedWrite({ action: message.action, actors }))
      }
      case "SubmittedSave": {
        if (next.note !== null || before.saving === null || before.saving === undefined) return next
        const view = { name: before.saving.trim(), connection: $.props.connection ?? "local", screen: screenOf(before) }
        return $.set(next).run(Command.map(SaveView.make({ view }), (r) =>
          r._tag === "FailedViews" ? ActorListMessage.FailedSave({ message: r.message }) : ActorListMessage.SavedView({ name: view.name })))
      }
      case "RequestedCopyLink": {
        const link = linkOf({ connection: $.props.connection ?? "local", screen: screenOf(before) })
        return $.set(next).run(Command.map(CopyText.make({ text: `${$.props.origin ?? ""}${link}` }), (r) =>
          r._tag === "Copied" ? ActorListMessage.CopiedLink() : ActorListMessage.FailedCopy({ message: r.message })))
      }
      default: {
        const c = VIEW_CHANGES.has(message._tag) || message._tag === "AppliedView" ? inspect(next) : null
        const withRead = c === null ? $.set(next) : $.set(next).run(c)
        return viewChanged ? withRead.emit(told(next)) : c === null ? next : withRead
      }
    }
  })(), listShown, (s) => ActorListEvents.Shown(s)),
  subscriptions: ({ props, model }) => {
    // (where a listing wakes actors, the list reads again only by hand, C11)
    const live = props.active && model.gate !== "ask" && model.gate !== "held"
    const byHand = costOf("list", { provider: model.provider ?? "unknown", types: 1 }).continuous === false
    const provider = model.provider ?? "unknown"
    return [live && Subscription.make(`arrivals:${provider}`, arrivals(provider)), live && !byHand && Subscription.make("written", written)]
  }
})

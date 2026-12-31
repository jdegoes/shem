/**
 * The actor list (guide §3, C5): every live actor of every type the application defines, by last activity, newest
 * first. Its rows come from `GET /<actor>` (the `LoadActors` Command); actors created while it is shown arrive from
 * the events stream (a Subscription the core owns) and wait behind "N new · show", so the cursor holds on its row
 * (guide, Focus and Esc: "a list keeps its order while the cursor has moved; new rows wait").
 *
 * The cursor is kept by identity (`type` and `key`), never only by index, so rows shown above it never move it off
 * its actor.
 */
import { Duration, Effect, Schema, Stream } from "effect"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { ActorRow, type ActorPage, type ShemError } from "./domain.ts"
import { lastActivity } from "./layout.ts"
import { invalidations, typeKey } from "./live.ts"

export const ActorListMessage = UiSchema.TaggedEnum({
  RequestedLoad: {},
  LoadedActors: { rows: Schema.Array(ActorRow) },
  FailedLoad: { message: Schema.String },
  ArrivedActors: { rows: Schema.Array(ActorRow) },
  MovedCursor: { by: Schema.Number },
  MovedToEdge: { edge: Schema.Literals(["first", "last"]) },
  RequestedShowNew: {},
  RequestedOpen: {},
  ChangedViewport: { rows: Schema.Number }
})
export type ActorListMessage = typeof ActorListMessage.Type

export const ActorListEvents = UiSchema.TaggedEnum({ Opened: { type: Schema.String, key: Schema.String } })

export const ActorListModel = Schema.Struct({
  rows: Schema.Array(ActorRow),
  pending: Schema.Array(ActorRow),
  /** The row the cursor is on, by identity; `null` before the first rows. */
  cursor: Schema.NullOr(Schema.Struct({ type: Schema.String, key: Schema.String })),
  loaded: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  viewport: Schema.Number,
  /** The one type shown (the sidebar's type beneath Actors), else every type. */
  only: Schema.optional(Schema.String)
})
export type ActorListModel = typeof ActorListModel.Type

/** Every type's actors, a page of `PAGE` at a time, up to `MAX_ROWS` in all. */
export const PAGE = 1000
export const MAX_ROWS = 10_000

export class LoadActors extends Command.Service<LoadActors>()("shem-console/LoadActors", {
  success: ActorListMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return () =>
      Effect.gen(function*() {
        const rows: Array<ActorRow> = []
        for (const type of client.connection.types) {
          let after: string | null = null
          do {
            const page: ActorPage = yield* client.actors(type, { limit: PAGE, after })
            for (const a of page.actors) rows.push({ type, ...a })
            after = page.next
          } while (after !== null && rows.length < MAX_ROWS)
          if (rows.length >= MAX_ROWS) break
        }
        return ActorListMessage.LoadedActors({ rows })
      }).pipe(Effect.catch((e: ShemError) => Effect.succeed(ActorListMessage.FailedLoad({ message: e.message }))))
  }))
}

const same = (a: { readonly type: string; readonly key: string }, b: { readonly type: string; readonly key: string }) =>
  a.type === b.type && a.key === b.key

/** Last activity first, then type, then key: the order the list shows. */
export const ordered = (rows: ReadonlyArray<ActorRow>): ReadonlyArray<ActorRow> =>
  [...rows].sort((a, b) => {
    const x = lastActivity(a) ?? "", y = lastActivity(b) ?? ""
    return x !== y ? (x < y ? 1 : -1) : a.type !== b.type ? (a.type < b.type ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })

/** `rows` with each actor once: its newest row kept (a page read while the actor moved can name it twice). */
export const unique = (rows: ReadonlyArray<ActorRow>): ReadonlyArray<ActorRow> => {
  const seen = new Set<string>()
  return ordered(rows).filter((r) => {
    const id = `${r.type}\u0000${r.key}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** The cursor's index in `rows`: 0 when it has none, or when its row has gone. */
export const cursorIndex = (model: ActorListModel): number => {
  const c = model.cursor
  if (c === null) return 0
  const i = model.rows.findIndex((r) => same(r, c))
  return i < 0 ? 0 : i
}

const at = (rows: ReadonlyArray<ActorRow>, i: number) => {
  const r = rows[Math.min(Math.max(0, i), rows.length - 1)]
  return r === undefined ? null : { type: r.type, key: r.key }
}

/** The events stream's `init` wires, as rows: the actors created while the list is shown, a batch at a time. */
export const arrivals = Stream.unwrap(Effect.gen(function*() { return (yield* ShemClient).events({}) })).pipe(
  Stream.filter((e) => e.wire === "init"),
  Stream.map((e): ActorRow => ({ type: e.actor, key: e.key, active: e.at })),
  Stream.groupedWithin(256, "50 millis"),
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
    shown: Schema.optional(Schema.Boolean)
  }),
  model: ActorListModel,
  message: ActorListMessage,
  events: ActorListEvents
} as const

export const actorListInit = (viewport = 20, only?: string): ActorListModel =>
  ({ rows: [], pending: [], cursor: null, loaded: false, error: null, viewport, ...(only === undefined ? {} : { only }) })

/** `rows` of the type the list shows (all, when it shows every type). */
const shownOf = (model: ActorListModel, rows: ReadonlyArray<ActorRow>): ReadonlyArray<ActorRow> =>
  model.only === undefined ? rows : rows.filter((r) => r.type === model.only)

/** The list's rules, host-free: the same transitions on the web and in the terminal. */
export const reduce = (model: ActorListModel, message: ActorListMessage): ActorListModel => {
  if ((message._tag === "LoadedActors" || message._tag === "ArrivedActors") && model.only !== undefined)
    message = { ...message, rows: shownOf(model, message.rows) }
  switch (message._tag) {
    case "LoadedActors": {
      if (!model.loaded) {
        const rows = unique(message.rows)
        // (arrivals heard before the first page are pending only if the page does not have them)
        const shown = new Set(rows.map((r) => `${r.type}\u0000${r.key}`))
        const pending = model.pending.filter((r) => !shown.has(`${r.type}\u0000${r.key}`))
        return { ...model, rows, pending, loaded: true, error: null, cursor: at(rows, 0) }
      }
      // (a reload: rows already shown are updated where they are; new ones wait)
      const page = unique(message.rows)
      const byId = new Map(page.map((r) => [`${r.type}\u0000${r.key}`, r]))
      const rows = model.rows.map((r) => byId.get(`${r.type}\u0000${r.key}`) ?? r)
      const known = new Set([...model.rows, ...model.pending].map((r) => `${r.type}\u0000${r.key}`))
      const fresh = page.filter((r) => !known.has(`${r.type}\u0000${r.key}`))
      return { ...model, rows, pending: [...model.pending, ...fresh], error: null }
    }
    case "FailedLoad":
      return { ...model, loaded: true, error: message.message }
    case "ArrivedActors": {
      const known = new Set([...model.rows, ...model.pending].map((r) => `${r.type}\u0000${r.key}`))
      const fresh: Array<ActorRow> = []
      for (const r of message.rows) {
        const id = `${r.type}\u0000${r.key}`
        if (!known.has(id)) { known.add(id); fresh.push(r) }
      }
      return fresh.length === 0 ? model : { ...model, pending: [...model.pending, ...fresh] }
    }
    case "MovedCursor":
      return model.rows.length === 0 ? model : { ...model, cursor: at(model.rows, cursorIndex(model) + message.by) }
    case "MovedToEdge":
      return model.rows.length === 0 ? model : { ...model, cursor: at(model.rows, message.edge === "first" ? 0 : model.rows.length - 1) }
    case "RequestedShowNew": {
      if (model.pending.length === 0) return model
      const rows = ordered([...model.rows, ...model.pending])
      return { ...model, rows, pending: [], cursor: model.cursor ?? at(rows, 0) }
    }
    case "ChangedViewport":
      return { ...model, viewport: Math.max(1, Math.floor(message.rows)) }
    case "RequestedLoad":
    case "RequestedOpen":
      return model
  }
}

/** The actor list as a host-free `Logic`: a host adds its view (`Html.component(ActorListLogic)`,
 *  `OpenTui.component(ActorListLogic)`). Live arrivals run only while the list is the screen shown (`active`). */
export const ActorListLogic = Component.define(ActorListDef).logic({
  init: ($) => $.set(actorListInit($.props.rows, $.props.type)).run(LoadActors.make()),
  onPropsChange: (props, previous) => props.rows !== previous.rows ? ActorListMessage.ChangedViewport({ rows: props.rows }) : undefined,
  update: ($, message) => {
    const next = reduce($.model, message)
    switch (message._tag) {
      case "RequestedLoad":
        return $.set(next).run(LoadActors.make())
      case "RequestedOpen": {
        const c = $.model.cursor
        return c === null || $.model.rows.length === 0 ? next : $.set(next).emit(ActorListEvents.Opened(c))
      }
      default:
        return next
    }
  },
  subscriptions: ({ props }) => [props.active && Subscription.make("arrivals", arrivals), props.active && Subscription.make("written", written)]
})

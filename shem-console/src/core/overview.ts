/**
 * Overview (C4, ticket 198): the connection at a glance, host-free. Its cards, as data, each from its own source and
 * each failing alone:
 * - **By type**, from the frame's `ActorCounts` Query (one read serves the sidebar and Overview): each type's count;
 *   loading, failed, past the cap, or the provider's refusal (Golem past 10 000 agents answers 501 with `instead`)
 *   said in the card, never a sample's number. No actors at all is the empty case, with the call that makes one.
 * - **Status**: not served. Shem serves no actor status yet (#250), so the counts are today's `actors` counts only.
 * - **Checks firing**: absent and marked so until the checks engine (#277).
 * - **Recent defects**: the last ten defects the events stream has delivered since Overview opened (Shem keeps no
 *   turn journal on `shem dev`, #240, so none from before), newest first; a row opens its actor. A crash ends its
 *   call interrupted (decision 636), and an `end` wire carries no cause, so a call ended `interrupted` is listed
 *   with one ended `defect`, each with its end word.
 * - **Version**: not served until Shem serves each actor's code revision (#258).
 * - **Restart** (C31), offered on a connection on loopback, which is where `shem serve` and `shem dev` run: a
 *   confirmation, then `POST /.shem/restart`, its answer said; a connection whose answer lacks the restart route's
 *   mark is said not to be a serve or dev.
 *
 * Staging never shows another connection's values: every value is read on the connection Overview is mounted on,
 * and a change of connection drops what was heard on the one before.
 */
import { Effect, Schema, Stream } from "effect"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { WriteAction } from "./actor-list.ts"
import { followed, following, RefreshStreams, ShemClient } from "./client.ts"
import { commandLine } from "./commands.ts"
import { copy } from "./copy.ts"
import type { ShemError } from "./domain.ts"
import { ActorCounts, type Counts } from "./frame.ts"
import type { Tone } from "./tokens.ts"
import { Shown, telling } from "./hints.ts"

/** The recent defects kept. */
export const RECENT = 10

export const Defect = Schema.Struct({
  at: Schema.String, actor: Schema.String, key: Schema.String, method: Schema.NullOr(Schema.String),
  /** How the call ended: `defect`, or `interrupted` (how a crash ends its call). */
  end: Schema.Literals(["defect", "interrupted"])
})
export type Defect = typeof Defect.Type

export const RestartState = Schema.Struct({
  state: Schema.Literals(["idle", "confirm", "running", "done", "failed"]),
  ms: Schema.NullOr(Schema.Number),
  message: Schema.NullOr(Schema.String)
})
export type RestartState = typeof RestartState.Type
const IDLE: RestartState = { state: "idle", ms: null, message: null }

export const OverviewMessage = UiSchema.TaggedEnum({
  /** A defect the events stream delivered (an `end` wire whose tag is `defect`), on the connection it was heard on. */
  HeardDefect: { connection: Schema.String, defect: Defect },
  /** The events stream failed: the defects card says so, the other cards are untouched. */
  LostEvents: { message: Schema.String },
  /** The stream heard after it was lost (ticket 575): the note that it was lost goes. */
  HeardEvents: {},
  /** The props named another connection: what was heard on the one before is dropped. */
  ChangedConnection: { connection: Schema.String },
  MovedCursor: { by: Schema.Number },
  RequestedOpen: {},
  RequestedType: { type: Schema.String },
  RequestedRefresh: {},
  RequestedRestart: {},
  ConfirmedRestart: {},
  CancelledRestart: {},
  Restarted: { ms: Schema.NullOr(Schema.Number) },
  FailedRestart: { message: Schema.String }
})
export type OverviewMessage = typeof OverviewMessage.Type

export const OverviewEvents = UiSchema.TaggedEnum({
  Opened: { type: Schema.String, key: Schema.String },
  /** A type's row followed: that type's list. */
  OpenedType: { type: Schema.String },
  /** A write key on a recent defect (ticket 344, the terminal's): the frame opens its dialog or says why, as for a
   *  list's row (`ConsoleMessage.RequestedWrite`); `actors` is empty where no defect has the focus. */
  RequestedWrite: { action: WriteAction, actors: Schema.Array(Schema.Struct({ type: Schema.String, key: Schema.String })) },
  /** The recent defects shown, for the frame's key hints (ticket 475): told only where the host asks (`tells`). */
  Shown: Shown.fields
})

export const OverviewModel = Schema.Struct({
  connection: Schema.String,
  generation: Schema.Number,
  defects: Schema.Array(Defect),
  /** `null` while the events stream is heard; else why it is not. */
  eventsLost: Schema.NullOr(Schema.String),
  cursor: Schema.Number,
  restart: RestartState,
  /** The focus stop, in a host whose rows are its focus stops (the terminal's: its types, its defects and Restart,
   *  ticket 344); the first while absent. `cursor` stays the defect's, so `RequestedOpen` opens the defect shown. */
  stop: Schema.optional(Schema.Number)
})
export type OverviewModel = typeof OverviewModel.Type

export const overviewInit = (connection: string): OverviewModel =>
  ({ connection, generation: 0, defects: [], eventsLost: null, cursor: 0, restart: IDLE })

export const reduce = (model: OverviewModel, message: OverviewMessage): OverviewModel => {
  switch (message._tag) {
    case "HeardDefect":
      // (heard on another connection than the one shown: never this one's)
      if (message.connection !== model.connection) return model
      return { ...model, defects: [message.defect, ...model.defects].slice(0, RECENT), eventsLost: null }
    case "LostEvents":
      return { ...model, eventsLost: message.message }
    case "HeardEvents":
      return model.eventsLost === null ? model : { ...model, eventsLost: null }
    case "ChangedConnection":
      return message.connection === model.connection ? model : overviewInit(message.connection)
    case "MovedCursor":
      return model.defects.length === 0 ? model : { ...model, cursor: Math.min(model.defects.length - 1, Math.max(0, model.cursor + message.by)) }
    case "RequestedRefresh":
      return { ...model, generation: model.generation + 1 }
    case "RequestedRestart":
      return model.restart.state === "running" ? model : { ...model, restart: { state: "confirm", ms: null, message: null } }
    case "CancelledRestart":
      return model.restart.state === "confirm" ? { ...model, restart: IDLE } : model
    case "ConfirmedRestart":
      return model.restart.state === "confirm" ? { ...model, restart: { state: "running", ms: null, message: null } } : model
    case "Restarted":
      // (the application started again: its counts are read again)
      return { ...model, restart: { state: "done", ms: message.ms, message: null }, generation: model.generation + 1 }
    case "FailedRestart":
      return { ...model, restart: { state: "failed", ms: null, message: message.message } }
    case "RequestedOpen":
    case "RequestedType":
      return model
  }
}

/** The application behind `shem serve` or `dev` stopped and started again (C31). */
export class RestartApplication extends Command.Service<RestartApplication>()("shem-console/RestartApplication", {
  success: OverviewMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return () => client.restart().pipe(
      Effect.map((r) => OverviewMessage.Restarted({ ms: r.ms ?? null })),
      Effect.catch((e: ShemError) => Effect.succeed(OverviewMessage.FailedRestart({ message: e.message }))))
  }))
}

/** The defects the events stream delivers, each named with the method of the call it ended (the `invoke` before it). */
export const defectsOn = (connection: string) =>
  // (a stream asked again after it was lost: its first event says it is heard, which clears the note; ticket 575)
  following({}, (events, again) => events.pipe(
    Stream.mapAccum(() => ({ methods: new Map<string, string>(), heard: !again }), (round, e) => {
      const first = round.heard ? [] : [OverviewMessage.HeardEvents()]
      const next = { methods: round.methods, heard: true }
      const id = `${e.actor}\u0000${e.key}`
      if (e.wire === "invoke" && e.method !== undefined) round.methods.set(id, e.method)
      if (e.wire !== "end" || (e.end !== "defect" && e.end !== "interrupted")) return [next, first]
      const method = e.method ?? round.methods.get(id) ?? null
      return [next, [...first, OverviewMessage.HeardDefect({ connection, defect: { at: e.at, actor: e.actor, key: e.key, method, end: e.end } })]]
    }))).pipe(
    Stream.map(followed({ Heard: (m): OverviewMessage => m, Lost: (message): OverviewMessage => OverviewMessage.LostEvents({ message }) })),
    Stream.catch((e: ShemError) => Stream.make(OverviewMessage.LostEvents({ message: e.message })))
  )

/** Whether a connection is on loopback, where `shem serve` and `shem dev` run (a deployment never is). */
export const restartableOf = (url: string): boolean => {
  try {
    const host = new URL(url).hostname
    return host === "localhost" || host === "[::1]" || host === "::1" || /^127\./.test(host)
  } catch { return false }
}

export const OverviewLogic = Component.define({
  name: "Overview",
  props: Schema.Struct({
    connection: Schema.String,
    /** The connection's URL, as the user gave it (the restart command names it, never a credential). */
    url: Schema.String,
    /** The connection's actor types, from its module. */
    types: Schema.Array(Schema.String),
    active: Schema.Boolean,
    rows: Schema.Number,
    width: Schema.Number,
    /** Settings' remap of single keys (C39; keys.ts's `KeyMap`), which Overview's keys follow like the frame's. */
    keymap: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
    /** Whether the host draws key hints from what the list shows: it is told `Shown` (ticket 475). */
    tells: Schema.optional(Schema.Boolean)
  }),
  model: OverviewModel,
  message: OverviewMessage,
  events: OverviewEvents,
  queries: { counts: { query: ActorCounts, args: ({ model }) => ({ generation: model.generation }) } }
}).logic({
  init: ($) => overviewInit($.props.connection),
  onPropsChange: (props, previous) => props.connection !== previous.connection ? OverviewMessage.ChangedConnection({ connection: props.connection }) : undefined,
  // (the recent defects told to the frame as they change, where the host draws its key hints: ticket 475)
  update: ($, message) => telling($, (() => {
    const next = reduce($.model, message)
    switch (message._tag) {
      case "ConfirmedRestart":
        return next.restart.state === "running" && $.model.restart.state === "confirm" ? $.set(next).run(RestartApplication.make()) : next
      case "RequestedOpen": {
        const d = $.model.defects[$.model.cursor]
        return d === undefined ? next : $.set(next).emit(OverviewEvents.Opened({ type: d.actor, key: d.key }))
      }
      case "RequestedType":
        return $.set(next).emit(OverviewEvents.OpenedType({ type: message.type }))
      case "RequestedRefresh":
        // (R reads the counts again, and asks a spent events stream again: ticket 575)
        return $.set(next).run(RefreshStreams.make())
      default:
        return next
    }
  })(), (m) => ({ rows: m.defects.length }), (s) => OverviewEvents.Shown(s)),
  subscriptions: ({ props }) => [
    Subscription.make("defects", [props.connection], ([connection]) => defectsOn(connection))
  ]
})

// ---------------------------------------------------------------- the cards, as data

export interface TypeRow { readonly type: string; readonly count: string }
export interface Card {
  readonly id: "types" | "status" | "checks" | "defects" | "version" | "restart"
  readonly title: string
  /** What the card says in place of (or beside) its rows: loading, a failure, not served. */
  readonly note: string | null
  readonly tone: Tone | null
}
export interface OverviewScreen {
  readonly headline: string
  /** No actors at all: what to do about it (with the call that makes one). */
  readonly empty: string | null
  readonly types: Card & { readonly rows: ReadonlyArray<TypeRow> }
  readonly status: Card
  readonly checks: Card
  readonly defects: Card & { readonly columns: ReadonlyArray<string>; readonly rows: ReadonlyArray<Omit<Defect, "method" | "end"> & { readonly selected: boolean; readonly time: string; readonly method: string; readonly end: string }> }
  readonly version: Card
  readonly restart: (Card & { readonly state: RestartState["state"]; readonly command: string; readonly buttons: { readonly offer: string; readonly confirm: string; readonly cancel: string } }) | null
}

const O = copy.overview

/** The counts as the card shows them: each type's own, or what stands in for them. */
export const typesCard = (types: ReadonlyArray<string>, counts: Counts | "loading" | "failed", failure?: string): OverviewScreen["types"] => {
  const base = { id: "types" as const, title: O.types.title }
  if (counts === "loading") return { ...base, note: O.types.loading, tone: null, rows: [] }
  if (counts === "failed") return { ...base, note: O.types.failed(failure ?? copy.none), tone: "rose", rows: [] }
  if (counts.unsupported !== null) return { ...base, note: O.types.unsupported(counts.unsupported), tone: "gold", rows: types.map((type) => ({ type, count: copy.none })) }
  if (counts.capped) return { ...base, note: O.types.capped, tone: "gold", rows: types.map((type) => ({ type, count: copy.none })) }
  // (ticket 520: a type whose listing failed while the others' counted is "—", named with the server's words)
  const unread = counts.unread ?? {}
  const lacked = types.filter((type) => type in unread)
  return {
    ...base, note: lacked.length === 0 ? null : copy.list.unread(lacked.map((type) => [type, unread[type]!] as const)), tone: lacked.length === 0 ? null : "gold",
    rows: types.map((type) => ({ type, count: type in unread ? copy.none : String(counts.byType[type] ?? 0) }))
  }
}

export const overviewScreen = (input: {
  readonly model: OverviewModel
  readonly props: { readonly connection: string; readonly url: string; readonly types: ReadonlyArray<string> }
  readonly counts: Counts | "loading" | "failed"
  readonly failure?: string | undefined
}): OverviewScreen => {
  const { model, props, counts } = input
  // (values from the connection the Overview is mounted on only: a model of another connection's shows nothing)
  const ours = model.connection === props.connection
  const c: Counts | "loading" | "failed" = ours ? counts : "loading"
  const types = typesCard(props.types, c, input.failure)
  const total = typeof c === "object" && c.unsupported === null && !c.capped && Object.keys(c.unread ?? {}).length === 0 ? Object.values(c.byType).reduce((a, b) => a + b, 0) : null
  const defects = ours ? model.defects : []
  return {
    headline: O.headline(total === null ? copy.none : String(total), props.connection),
    empty: total === 0 ? O.empty(props.types[0] ?? "<type>") : null,
    types,
    status: { id: "status", title: O.status.title, note: O.status.notServed, tone: null },
    checks: { id: "checks", title: O.checks.title, note: O.checks.notServed, tone: null },
    defects: {
      id: "defects", title: O.defects.title, columns: O.defects.columns,
      note: model.eventsLost !== null && ours ? O.defects.lost(model.eventsLost) : defects.length === 0 ? O.defects.none : O.defects.since,
      tone: model.eventsLost !== null && ours ? "gold" : null,
      rows: defects.map((d, i) => ({ ...d, method: d.method ?? copy.none, end: copy.end(d.end), time: d.at.slice(11, 19), selected: i === model.cursor }))
    },
    version: { id: "version", title: O.version.title, note: O.version.notServed, tone: null },
    restart: restartableOf(props.url)
      ? {
        id: "restart", title: O.restart.title, state: model.restart.state, tone: model.restart.state === "failed" ? "rose" : model.restart.state === "done" ? "sage" : null,
        note: model.restart.state === "confirm" ? O.restart.confirm(props.connection)
          : model.restart.state === "running" ? O.restart.running
          : model.restart.state === "done" ? O.restart.done(model.restart.ms)
          : model.restart.state === "failed" ? O.restart.failed(model.restart.message ?? copy.none)
          : O.restart.offer,
        command: commandLine(["shem", "restart", "--url", props.url]),
        buttons: { offer: O.restart.button, confirm: O.restart.confirmButton, cancel: O.restart.cancel }
      }
      : null
  }
}

/** Overview's key hints, for each host's status bar. */
export const overviewHints = copy.keys.overview

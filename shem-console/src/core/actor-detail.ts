/**
 * The actor detail (guide §4, C12): one actor's header (type, key, turn, mode, whether its snapshot is readable)
 * and its tabs. The first slice's two are **State**, the state as its Schema encodes it, raw (§4.1's raw view), and
 * **Events**, the live tail of this actor alone. The state comes from `GET /<actor>/<key>` (the `InspectActor`
 * Query); each turn the actor ends (an `end` wire on its own events stream) reads it again, so the State tab follows
 * the actor live.
 *
 * Ticket 202 adds, for a host that asks (the web's, until #347 brings the terminal's):
 *
 * - **The guide's other tabs** (trouble.ts's `DetailTab`), held in `at`, with `tab` left at State: a host that reads
 *   only `tab` (the terminal's today) draws State for them.
 * - **Opening at its trouble** (`opensAtTrouble`): an actor opened with no tab named moves, once its `inspect` is
 *   read, to the tab and item its trouble opens at (trouble.ts's table), and tells the frame, whose link then names
 *   that tab. A tab named (a link's, a key's) is kept.
 * - **Opening on Golem** (`provider: "golem"`): an inspect wakes the agent and applies a queued update first
 *   (decision 514), so the detail asks before its first inspect (`gate`); the console cannot read the agent's
 *   revision and queued update without one until #261, so it asks on every Golem open (decision 1103).
 * - **The header's verbs**: the write keys, told to the frame (`RequestedWrite`), which opens each one's dialog once
 *   its ticket builds it; `y` copies the command that prints what the detail shows.
 */
import { Duration, Effect, Schema, Stream } from "effect"
import { Command, Component, Query, Subscription, UiSchema } from "effect/ui"
import { followed, following, RefreshStreams, ShemClient } from "./client.ts"
import { commandLine } from "./commands.ts"
import { ActorDetail, ShemError } from "./domain.ts"
import { actorKey, invalidations, Provider } from "./live.ts"
import { LoadSaved } from "./settings.ts"
import { traitsOf } from "./cost.ts"
import { CopyText } from "./saved-views.ts"
import { copy } from "./copy.ts"
import { Shown } from "./hints.ts"
import { ActorStatus, AnyTab, DetailTab, opensAt, Tab, tabPair, troubleOf, troublesOf } from "./trouble.ts"

export class InspectActor extends Query.Service<InspectActor>()("shem-console/InspectActor", {
  args: { type: Schema.String, key: Schema.String, generation: Schema.Number },
  success: ActorDetail,
  error: ShemError,
  staleTime: "1 second"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ type, key }) => client.inspect(type, key)
  }))
}

export { Tab }
/** The tabs, in the order their digit keys select them (`1` State, `2` Events). */
export const TABS: ReadonlyArray<Tab> = ["state", "events"]

/** The header's write verbs (guide §4): each opens its dialog (#208 to #217). */
export const DetailAction = Schema.Literals(["invoke", "retry", "rewind", "edit", "fork", "hold", "cancel"])
export type DetailAction = typeof DetailAction.Type

export const ActorDetailMessage = UiSchema.TaggedEnum({
  SelectedTab: { tab: Tab },
  RequestedRefresh: {},
  EndedTurn: {},
  Scrolled: { by: Schema.Number },
  ChangedViewport: { rows: Schema.Number },
  // (ticket 202)
  /** Any of the guide's tabs (the web's digits 1 to 9). */
  SelectedAnyTab: { tab: AnyTab },
  /** The inspect was read: the detail's trouble, from it and the status where one is served, at `now`. */
  ReadDetail: { detail: ActorDetail, status: Schema.optional(ActorStatus), now: Schema.Number },
  /** Golem: open the agent, though the inspect may apply a queued update. */
  AcceptedOpen: {},
  /** Golem: not now; back to where it came from (the frame's, as Esc). */
  DeclinedOpen: {},
  RequestedWrite: { action: DetailAction },
  RequestedCopy: {},
  Copied: {},
  FailedCopy: { message: Schema.String },
  // (ticket 206: what its Invocations tab tells it, passed on to the frame)
  /** A step of an invocation opened: the receiving actor's History. */
  OpenedStep: { type: Schema.String, key: Schema.String },
  /** What the Invocations tab shows, for the frame's key hints. */
  ShowedInvocations: Shown.fields,
  // (ticket 207: what its Modes, Timers, Outbox, Graph and Agent tabs tell it, passed on to the frame)
  /** A neighbour opened from Graph. */
  OpenedNeighbour: { type: Schema.String, key: Schema.String },
  /** `x` on Agent with prompts running: the Interrupt dialog, naming them and the calls they hold. */
  RequestedInterruptPrompt: { prompts: Schema.Array(Schema.String), tools: Schema.Array(Schema.String), spend: Schema.String }
})
export type ActorDetailMessage = typeof ActorDetailMessage.Type

/** What the detail tells its parent: the tab shown changed (so the frame's link names it, ticket 195); a write verb
 *  (the frame opens its dialog, ticket 202). */
export const ActorDetailEvents = UiSchema.TaggedEnum({
  ChangedTab: { tab: AnyTab }, RequestedWrite: { action: DetailAction }, Declined: {},
  // (ticket 206) a step's receiving actor, opened on its History; what the Invocations tab shows (only with `tells`)
  OpenedTurn: { type: Schema.String, key: Schema.String },
  Shown: Shown.fields,
  // (ticket 207) a Graph neighbour opened; the Agent tab's Interrupt asked for
  OpenedActor: { type: Schema.String, key: Schema.String },
  RequestedInterrupt: { prompts: Schema.Array(Schema.String), tools: Schema.Array(Schema.String), spend: Schema.String }
})

/** Whether the detail has read the actor, or asks first (Golem, where an inspect may apply a queued update). */
export const Gate = Schema.Literals(["ask", "open"])
export type Gate = typeof Gate.Type

export const ActorDetailModel = Schema.Struct({
  tab: Tab,
  /** Bumped by a refresh or a turn: the Query's args change, so it reads the actor again. */
  generation: Schema.Number,
  /** The first line of the state shown. */
  scroll: Schema.Number,
  viewport: Schema.Number,
  // (ticket 202: absent in a model from before it, each with its default)
  /** One of the guide's other tabs; `tab` is then State (trouble.ts's `tabPair`). */
  at: Schema.optional(DetailTab),
  /** Whether a tab was named (a link's, a key's, its trouble's once applied): it then opens at no trouble. */
  named: Schema.optional(Schema.Boolean),
  /** The item the tab opens at: an attempt's label, a timer, a receipt's handle. */
  focus: Schema.optional(Schema.String),
  gate: Schema.optional(Gate),
  /** The actor's status where Shem serves one (#250, #258); none today, so the header is "as inspected". */
  status: Schema.optional(ActorStatus),
  /** The detail's last word (a key that could not act, a command copied). */
  note: Schema.optional(Schema.NullOr(Schema.String))
})
export type ActorDetailModel = typeof ActorDetailModel.Type

/** The model's tab, as its two fields hold it. */
export const tabOf = (model: Pick<ActorDetailModel, "tab" | "at">): AnyTab => model.at ?? model.tab

const onTab = (model: ActorDetailModel, tab: AnyTab, focus?: string): ActorDetailModel => {
  const pair = tabPair(tab)
  const same = tabOf(model) === tab
  const { at: _, focus: __, ...rest } = model
  return {
    ...rest, tab: pair.tab, ...(pair.at === undefined ? {} : { at: pair.at }), named: true,
    scroll: same ? model.scroll : 0,
    ...(focus !== undefined ? { focus } : same && model.focus !== undefined ? { focus: model.focus } : {})
  }
}

export const reduce = (model: ActorDetailModel, message: ActorDetailMessage, opensAtTrouble = false): ActorDetailModel => {
  switch (message._tag) {
    case "SelectedTab":
    case "SelectedAnyTab":
      return tabOf(model) === message.tab ? { ...model, named: true } : onTab(model, message.tab)
    case "RequestedRefresh":
    case "EndedTurn":
      return { ...model, generation: model.generation + 1 }
    case "Scrolled":
      return { ...model, scroll: Math.max(0, model.scroll + message.by) }
    case "ChangedViewport":
      return { ...model, viewport: Math.max(1, Math.floor(message.rows)) }
    case "ReadDetail": {
      const withStatus = message.status === undefined ? model : { ...model, status: message.status }
      if (!opensAtTrouble || model.named === true) return withStatus
      const at = opensAt(troubleOf(troublesOf(message.detail, withStatus.status, message.now)))
      return onTab(withStatus, at.tab, at.item)
    }
    case "AcceptedOpen":
      return { ...model, gate: "open" }
    case "DeclinedOpen":
      return model
    case "RequestedWrite":
    case "RequestedCopy":
      return { ...model, note: null }
    case "OpenedStep":
    case "ShowedInvocations":
    case "OpenedNeighbour":
    case "RequestedInterruptPrompt":
      return model
    case "Copied":
      return { ...model, note: copy.actor.copied }
    case "FailedCopy":
      return { ...model, note: message.message }
  }
}

/** This actor's `end` wires: each one a turn it finished, so its state may have changed. */
export const turnsOf = (type: string, key: string) =>
  following({ actor: type, key }, (events) => events.pipe(
    Stream.filter((e) => e.wire === "end" && e.actor === type && e.key === key),
    Stream.debounce(Duration.millis(100)),
    Stream.map(() => ActorDetailMessage.EndedTurn()))).pipe(
    // (a lost stream says nothing here: the detail keeps what it read, and a refresh reads it again)
    Stream.flatMap(followed({ Heard: (m) => Stream.succeed(m), Lost: () => Stream.empty })),
    Stream.catch(() => Stream.empty)
  )

/** The command `y` copies: the one that prints what the detail shows (C37). */
export const inspectCommand = (type: string, key: string, url: string | undefined): string =>
  commandLine(["shem", "inspect", type, key, ...(url === undefined || url === "" ? [] : ["--url", url])])

export const ActorDetailLogic = Component.define({
  name: "ActorDetail",
  props: Schema.Struct({
    type: Schema.String, key: Schema.String, active: Schema.Boolean, rows: Schema.Number, width: Schema.Number,
    /** The tab it opens on (a deep link's `tab`), the State tab when none is named. */
    tab: Schema.optional(Tab),
    /** The web's: the window width, in px, at which the detail alone would have the room it has here (beside the
     *  list, its pane's), which the actions' fold is judged by (`FOLD_PX`, ticket 458); the window's own when absent. */
    foldPx: Schema.optional(Schema.Number),
    /** Why the Events tab is not served here (the capability map, C2), when it is not. */
    eventsOff: Schema.optional(Schema.NullOr(Schema.String)),
    // (ticket 202: what the web passes; the terminal, until #347, none of these)
    /** One of the guide's other tabs it opens on (a deep link's `tab`, held as `at`). */
    at: Schema.optional(DetailTab),
    /** Open at the actor's trouble when no tab is named (guide §4). */
    opensAtTrouble: Schema.optional(Schema.Boolean),
    /** The connection's provider: on Golem the detail asks before its first inspect. */
    provider: Schema.optional(Provider),
    /** The connection's URL, for the command `y` copies. */
    url: Schema.optional(Schema.String),
    /** Whether the host draws key hints from what the Invocations tab shows: it is told `Shown` (ticket 206). */
    tells: Schema.optional(Schema.Boolean)
  }),
  model: ActorDetailModel,
  message: ActorDetailMessage,
  events: ActorDetailEvents,
  queries: {
    detail: {
      query: InspectActor,
      // (Golem: no inspect until it is accepted, since it may apply a queued update)
      args: ({ props, model }) => model.gate === "ask" ? undefined : ({ type: props.type, key: props.key, generation: model.generation }),
      onChange: (result) => result._tag === "Success" ? ActorDetailMessage.ReadDetail({ detail: result.value, now: Date.now() }) : undefined
    },
    /** The project file's notes (C3, `web-51`): those on this actor and its type are shown in its header. */
    notes: { query: LoadSaved, args: () => ({ generation: 0 }) }
  }
}).logic({
  init: ($) => {
    const named = $.props.tab !== undefined || $.props.at !== undefined
    return {
      tab: $.props.at !== undefined ? "state" : $.props.tab ?? "state", generation: 0, scroll: 0, viewport: $.props.rows,
      ...($.props.at === undefined ? {} : { at: $.props.at }),
      ...(named ? { named: true } : {}),
      // (a provider whose inspect applies queued work asks first: its trait, never its name, decision 984)
      ...(traitsOf($.props.provider).inspectAsks ? { gate: "ask" as const } : {})
    }
  },
  onPropsChange: (props, previous) =>
    // (a link moved to another tab: the browser's back and forward)
    props.tab !== previous.tab || props.at !== previous.at ? ActorDetailMessage.SelectedAnyTab({ tab: props.at ?? props.tab ?? "state" })
      : props.rows !== previous.rows ? ActorDetailMessage.ChangedViewport({ rows: props.rows }) : undefined,
  update: ($, message) => {
    const next = reduce($.model, message, $.props.opensAtTrouble === true)
    const moved = tabOf(next) !== tabOf($.model)
    switch (message._tag) {
      case "SelectedTab":
        return moved ? $.set(next).emit(ActorDetailEvents.ChangedTab({ tab: tabOf(next) })) : next
      case "SelectedAnyTab":
      case "ReadDetail":
        return moved ? $.set(next).emit(ActorDetailEvents.ChangedTab({ tab: tabOf(next) })) : next
      case "AcceptedOpen":
        return next
      case "DeclinedOpen":
        return $.set(next).emit(ActorDetailEvents.Declined())
      case "RequestedWrite":
        return $.set(next).emit(ActorDetailEvents.RequestedWrite({ action: message.action }))
      case "OpenedStep":
        return $.set(next).emit(ActorDetailEvents.OpenedTurn({ type: message.type, key: message.key }))
      case "OpenedNeighbour":
        return $.set(next).emit(ActorDetailEvents.OpenedActor({ type: message.type, key: message.key }))
      case "RequestedInterruptPrompt":
        return $.set(next).emit(ActorDetailEvents.RequestedInterrupt({ prompts: message.prompts, tools: message.tools, spend: message.spend }))
      case "ShowedInvocations": {
        const { _tag: _, ...shown } = message
        return $.props.tells === true ? $.set(next).emit(ActorDetailEvents.Shown(shown)) : next
      }
      case "RequestedCopy":
        return $.set(next).run(Command.map(CopyText.make({ text: inspectCommand($.props.type, $.props.key, $.props.url) }), (r) =>
          r._tag === "Copied" ? ActorDetailMessage.Copied() : ActorDetailMessage.FailedCopy({ message: r.message })))
      case "RequestedRefresh":
        // (R reads the actor again, and asks a spent events stream again: ticket 575)
        return $.set(next).run(RefreshStreams.make())
      default:
        return next
    }
  },
  subscriptions: ({ props, model }) => {
    const live = props.active && model.gate !== "ask"
    return [
      live && (props.eventsOff ?? null) === null && Subscription.make("turns", [props.type, props.key], ([type, key]) => turnsOf(type, key)),
      // (a write through the core to this actor, or a poll that saw its turn move, live.ts: read it again)
      live && Subscription.make("written", [props.type, props.key], ([type, key]) =>
        invalidations([actorKey({ type, key })]).pipe(Stream.debounce(Duration.millis(100)), Stream.map(() => ActorDetailMessage.EndedTurn())))
    ]
  }
})

/**
 * The console's frame: a stack of screens (Enter in, Esc out, guide "Focus and Esc"), the `:` line that names a
 * view (`:actors`, `:events`, guide §9's aliases), the size the host reports, the connection it shows (by name), and
 * the connection's status (an Atom). Navigation lives here, in the core, rather than in a host's router, so Esc means
 * the same on both hosts; the first screens come from a deep link (`routes.ts`: the browser's address, the
 * terminal's argv), resolved to its connection by name (C7).
 *
 * Ticket 195 adds the frame's own state, both hosts': the sidebar (`Ctrl-\` collapses it), the agent panel (`a`), the
 * detail pane's width (`o` full width or split, its separator resized), the pause of what moves (`p`), the open menu
 * (the user menu, or `⋯` when narrow), the clock the live indicator and the last update read, and how the last
 * navigation is recorded in a browser's history (`history`: a view opened is pushed, Esc and a dialog replace).
 */
import { Effect, Schema, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Connection } from "./atoms.ts"
import { conn } from "./connections.ts"
import { copy } from "./copy.ts"
import { ConnectionInfo } from "./domain.ts"
import { ActorCounts, jobsAtom, JobsState, PANE, paneOf } from "./frame.ts"
import { Tab } from "./actor-detail.ts"
import { crumb } from "./layout.ts"
import { readLink } from "./routes.ts"
import { isFloor, ListView, Screen, withView } from "./screen.ts"
import { LoadViews, SavedViews, savedViewsAtom } from "./saved-views.ts"
import { WriteAction } from "./actor-list.ts"

export { isFloor, Screen } from "./screen.ts"

export const View = Schema.Literals(["actors", "events", "overview"])
export type View = typeof View.Type

export const Menu = Schema.Literals(["user", "more"])
export type Menu = typeof Menu.Type

/** The frame's panels, which `Tab` walks in a host that shows more than one at once (the terminal's split). */
export const Panel = Schema.Literals(["list", "detail", "agent"])
export type Panel = typeof Panel.Type

export const ConsoleMessage = UiSchema.TaggedEnum({
  OpenedActor: { type: Schema.String, key: Schema.String },
  /** `-`: back to the stack shown before the last change of screen (and `-` again returns). */
  RequestedPrevious: {},
  /** The keys given to a panel (`Tab`, in the terminal). */
  Focused: { panel: Panel },
  /** A view named (the palette, the sidebar): `type` narrows the actors to one type. */
  RequestedView: { view: View, type: Schema.optional(Schema.String) },
  RequestedBack: {},
  OpenedPalette: {},
  ChangedPalette: { text: Schema.String },
  SubmittedPalette: {},
  Resized: { width: Schema.Number, height: Schema.Number },
  /** The browser moved through its history (back, forward) to `link`: the frame shows that link's screen. */
  Navigated: { link: Schema.String },
  ToggledSidebar: {},
  ToggledAgent: {},
  /** `o`: the detail pane full width, or split again. */
  ToggledFull: {},
  /** The separator moved: the detail pane's share of the main area, by `by`. */
  ResizedPane: { by: Schema.Number },
  /** `p` on a screen whose own Logic does not pause (the list): its live updates held, or resumed. */
  ToggledPause: {},
  /** The screen shown said it paused or resumed (the tail's own `p`). */
  ChangedPause: { paused: Schema.Boolean },
  ToggledMenu: { menu: Menu },
  Ticked: { now: Schema.Number },
  /** The actor shown moved to another tab: the frame's link names it. */
  ChangedTab: { tab: Tab },
  /** The connection's jobs as the job service reports them (the `Jobs` Atom, which #266 writes). */
  HeardJobs: { jobs: JobsState },
  // (ticket 200)
  /** The list shown changed its view (query, columns, sort): its address carries it. */
  ChangedListView: { view: Schema.optional(ListView) },
  /** `d` on two marked rows: the first actor beside the other. */
  Compared: { type: Schema.String, key: Schema.String, other: Schema.String },
  /** A write key on the list: its dialog, for `n` actors (none: New actor). */
  RequestedWrite: { action: WriteAction, n: Schema.Number },
  /** A link followed (a saved view in the sidebar): its screen, as a view opened. */
  OpenedLink: { link: Schema.String },
  /** The saved views, as the store holds them. */
  HeardViews: { views: SavedViews }
})
export type ConsoleMessage = typeof ConsoleMessage.Type

export const ConsoleModel = Schema.Struct({
  stack: Schema.NonEmptyArray(Screen),
  /** The `:` line's text while it is open, else `null`. */
  palette: Schema.NullOr(Schema.String),
  /** The command line's last message (an unknown view), cleared by the next key that does something. */
  note: Schema.NullOr(Schema.String),
  width: Schema.Number,
  height: Schema.Number,
  /** The connection shown, by its name: the breadcrumb's first part. */
  connection: Schema.String,
  /** Whether the sidebar is shown. */
  sidebar: Schema.Boolean,
  /** Whether the agent panel is open. */
  agent: Schema.Boolean,
  /** Whether the detail pane takes the main area's whole width (`o`). */
  full: Schema.Boolean,
  /** The detail pane's share of the main area, `PANE.min` to `PANE.max`. */
  pane: Schema.Number,
  /** Whether the screen shown is paused: its live updates held. Each screen starts live. */
  paused: Schema.Boolean,
  /** The menu open, if any. */
  menu: Schema.NullOr(Menu),
  /** The clock (ms since the epoch), ticked by the host each second. */
  now: Schema.Number,
  /** How the last change of screen is recorded in a browser's history. */
  history: Schema.Literals(["push", "replace"]),
  /** The connection's jobs: the one model the job chip and the Jobs badge both read (frame.ts). */
  jobs: JobsState,
  /** The stack shown before the last change of screen, for `-` (ticket 339, guide "Focus and Esc"), else `null`. */
  previous: Schema.NullOr(Schema.NonEmptyArray(Screen)),
  /** The panel the keys go to (ticket 339): the list, the detail, or the agent's pane; `Tab` walks them. */
  focus: Panel,
  /** The saved views (saved-views.ts): the sidebar lists the connection's. */
  views: Schema.optional(SavedViews)
})
export type ConsoleModel = typeof ConsoleModel.Type

export const top = (model: ConsoleModel): Screen => model.stack[model.stack.length - 1]!

/** A screen's name, as its region is labelled. */
export const screenLabelOf = (screen: Screen): string =>
  Screen.match(screen, {
    Actors: () => copy.screens.actors,
    ActorsOfType: ({ type }) => copy.screens.ofType(type),
    Actor: ({ type, key, compare }) => compare === undefined ? `${type} ${key}` : copy.compare.title(type, key, compare),
    Events: () => copy.screens.events,
    Overview: () => copy.screens.overview
  })

/** The breadcrumb's parts for the screen shown. */
export const crumbsOf = (model: ConsoleModel, tab?: string): ReadonlyArray<string> =>
  Screen.match(top(model), {
    Actors: () => [model.connection, copy.screens.actors],
    ActorsOfType: ({ type }) => [model.connection, copy.screens.actors, type],
    Actor: ({ type, key, compare }) => [model.connection, type, key, ...(compare === undefined ? [] : [copy.compare.with(compare)]), ...(tab === undefined ? [] : [tab])],
    Events: () => [model.connection, copy.screens.events],
    Overview: () => [model.connection, copy.screens.overview]
  })

/** The breadcrumb of the screen shown, cut to `width`. */
export const crumbOf = (model: ConsoleModel, tab?: string): string => crumb(crumbsOf(model, tab), model.width)

/** A change of screen: the palette and the note closed, the new screen live, recorded as `history` says. */
const moved = (model: ConsoleModel, stack: ConsoleModel["stack"], history: "push" | "replace"): ConsoleModel =>
  ({ ...model, stack, palette: null, note: null, paused: false, menu: null, history, previous: model.stack, focus: homeOf(stack) })

/** The panel a stack's keys go to: the detail when it shows one, else the list. */
const homeOf = (stack: ConsoleModel["stack"]): Panel => (stack[stack.length - 1]!._tag === "Actor" ? "detail" : "list")

const push = (model: ConsoleModel, screen: Screen): ConsoleModel => moved(model, [...model.stack, screen], "push")

/** The stack a link opens, over the floor shown when the link names no list of its own. */
export const stackFor = (model: ConsoleModel, screen: Screen): ConsoleModel["stack"] =>
  isFloor(screen) ? [screen] : [model.stack[0]!, screen]

export const reduce = (model: ConsoleModel, message: ConsoleMessage): ConsoleModel => {
  switch (message._tag) {
    case "OpenedActor":
      return push(model, Screen.Actor({ type: message.type, key: message.key }))
    case "RequestedPrevious":
      return model.previous === null || model.palette !== null ? model : moved(model, model.previous, "push")
    case "Focused":
      return { ...model, focus: message.panel }
    case "RequestedView": {
      if (message.view === "actors") {
        // (a list is the stack's floor: naming the one shown goes back to it; another replaces it)
        const floor = message.type === undefined ? Screen.Actors({}) : Screen.ActorsOfType({ type: message.type })
        const same = JSON.stringify(model.stack[0]) === JSON.stringify(floor)
        if (same && model.stack.length === 1) return { ...model, palette: null, note: null, menu: null }
        return moved(model, [same ? model.stack[0]! : floor], "push")
      }
      if (message.view === "overview")
        return top(model)._tag === "Overview" ? { ...model, palette: null, note: null, menu: null } : push(model, Screen.Overview())
      return top(model)._tag === "Events" ? { ...model, palette: null, note: null, menu: null } : push(model, Screen.Events())
    }
    case "RequestedBack":
      // (one Esc does one thing, in the guide's order: the palette, a menu, the note, the agent panel, the screen)
      if (model.palette !== null) return { ...model, palette: null }
      if (model.menu !== null) return { ...model, menu: null }
      if (model.note !== null) return { ...model, note: null }
      if (model.agent) return { ...model, agent: false, focus: model.focus === "agent" ? homeOf(model.stack) : model.focus }
      return model.stack.length > 1 ? moved(model, model.stack.slice(0, -1) as unknown as ConsoleModel["stack"], "replace") : model
    case "OpenedPalette":
      return { ...model, palette: "", note: null, menu: null }
    case "ChangedPalette":
      return model.palette === null ? model : { ...model, palette: message.text }
    case "SubmittedPalette": {
      if (model.palette === null) return model
      const [word = "", type, ...rest] = model.palette.trim().replace(/^:/, "").split(/\s+/)
      if ((word === "events" || word === "overview") && type === undefined) return reduce(model, ConsoleMessage.RequestedView({ view: word }))
      if (word === "actors" && rest.length === 0) return reduce(model, ConsoleMessage.RequestedView(type === undefined ? { view: word } : { view: word, type }))
      if (word === "actors" || word === "events" || word === "overview") return { ...model, palette: null, note: copy.palette.unknown(model.palette.trim()) }
      return { ...model, palette: null, note: copy.palette.unknown(word) }
    }
    case "Resized":
      return { ...model, width: Math.max(1, Math.floor(message.width)), height: Math.max(1, Math.floor(message.height)) }
    case "Navigated": {
      const read = readLink(message.link).screen
      const stack = stackFor(model, read)
      return JSON.stringify(stack) === JSON.stringify(model.stack) ? { ...model, history: "replace" } : moved(model, stack, "replace")
    }
    case "ToggledSidebar":
      return { ...model, sidebar: !model.sidebar }
    case "ToggledAgent":
      return { ...model, agent: !model.agent, menu: null, focus: model.agent ? (model.focus === "agent" ? homeOf(model.stack) : model.focus) : "agent" }
    case "ToggledFull":
      return { ...model, full: !model.full }
    case "ResizedPane":
      return { ...model, pane: paneOf(model.pane + message.by), full: false }
    case "ToggledPause":
      return { ...model, paused: !model.paused }
    case "ChangedPause":
      return { ...model, paused: message.paused }
    case "ToggledMenu":
      return { ...model, menu: model.menu === message.menu ? null : message.menu }
    case "Ticked":
      return { ...model, now: message.now }
    case "ChangedTab": {
      const shown = top(model)
      if (shown._tag !== "Actor" || (shown.tab ?? "state") === message.tab) return model
      const screen = message.tab === "state" ? Screen.Actor({ type: shown.type, key: shown.key }) : Screen.Actor({ type: shown.type, key: shown.key, tab: message.tab })
      return { ...model, stack: [...model.stack.slice(0, -1), screen] as unknown as ConsoleModel["stack"], history: "push" }
    }
    case "HeardJobs":
      return { ...model, jobs: message.jobs }
    case "ChangedListView": {
      const floor = model.stack[0]!
      if (!isFloor(floor)) return model
      const next = withView(floor, message.view)
      if (JSON.stringify(next) === JSON.stringify(floor)) return model
      // (typing a query replaces the address, never adds to the history)
      return { ...model, stack: [next, ...model.stack.slice(1)] as unknown as ConsoleModel["stack"], history: "replace" }
    }
    case "Compared":
      return push(model, Screen.Actor({ type: message.type, key: message.key, compare: message.other }))
    case "RequestedWrite": {
      const W = copy.list.write
      const label = message.n === 0 && message.action === "invoke" ? W.newActor : W[message.action]
      return { ...model, note: copy.list.writeNotHere(label, message.n) }
    }
    case "OpenedLink": {
      const stack = stackFor(model, readLink(message.link).screen)
      return JSON.stringify(stack) === JSON.stringify(model.stack) ? model : moved(model, stack, "push")
    }
    case "HeardViews":
      return { ...model, views: message.views }
  }
}

export const ConsoleLogic = Component.define({
  name: "Console",
  props: Schema.Struct({
    start: Schema.NonEmptyArray(Screen),
    width: Schema.Number,
    height: Schema.Number,
    /** The connection the link resolved to (`routes.ts`); a local one when none is given. */
    connection: Schema.optional(ConnectionInfo),
    /** What the link could not open, shown until the next key (`land`'s note). */
    note: Schema.optional(Schema.NullOr(Schema.String)),
    /** The clock at mount (ms since the epoch); the host ticks it on. */
    now: Schema.optional(Schema.Number),
    /** Every connection this console holds, the shown one among them: the switcher links to the same screen on each. */
    connections: Schema.optional(Schema.Array(ConnectionInfo))
  }),
  model: ConsoleModel,
  message: ConsoleMessage,
  reads: { connection: Connection },
  // (the actors' counts the sidebar shows: one read, which Overview shares, polled while the frame is shown)
  queries: { counts: { query: ActorCounts, args: () => ({ generation: 0 }) } }
}).logic({
  init: ($) => $.set(initOf($.props)).run(Command.map(LoadViews.make(), (r) => ConsoleMessage.HeardViews({ views: r._tag === "LoadedViews" ? r.views : [] }))),
  update: ($, message) => reduce($.model, message),
  subscriptions: () => [Subscription.make("jobs", jobsFeed), Subscription.make("views", viewsFeed)]
})

/** The jobs Atom's value, and each change of it, as messages. */
const jobsFeed = Stream.unwrap(Effect.gen(function*() {
  return AtomRegistry.toStream(yield* AtomRegistry.AtomRegistry, jobsAtom)
})).pipe(Stream.map((jobs) => ConsoleMessage.HeardJobs({ jobs })))

/** The saved views' Atom, and each change of it, as messages. */
const viewsFeed = Stream.unwrap(Effect.gen(function*() {
  return AtomRegistry.toStream(yield* AtomRegistry.AtomRegistry, savedViewsAtom)
})).pipe(Stream.map((views) => ConsoleMessage.HeardViews({ views })))

/** The frame's first model, from its props. */
export const initOf = (props: {
  readonly start: ConsoleModel["stack"]
  readonly width: number
  readonly height: number
  readonly connection?: ConnectionInfo | undefined
  readonly note?: string | null | undefined
  readonly now?: number | undefined
}): ConsoleModel => ({
  stack: props.start, palette: null, note: props.note ?? null, width: props.width, height: props.height,
  connection: (props.connection ?? conn({ url: "http://127.0.0.1", types: [] })).name,
  sidebar: true, agent: false, full: false, pane: PANE.initial, paused: false, menu: null, now: props.now ?? 0, history: "replace",
  jobs: { served: false }, previous: null, focus: homeOf(props.start), views: []
})

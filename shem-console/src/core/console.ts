/**
 * The console's frame: a stack of screens (Enter in, Esc out, guide "Focus and Esc"), the `:` line that names a
 * view (`:actors`, `:events`, guide §9's aliases), the size the host reports, the connection it shows (by name), and
 * the connection's status (an Atom). Navigation lives here, in the core, rather than in a host's router, so Esc means
 * the same on both hosts (Connect among them, `:connect`); the first screens come from a deep link (`routes.ts`: the browser's address, the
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
import { Dialog, dialogFor, interruptDialogFor, Write } from "./dialogs.ts"
import { ActorId, ConnectionInfo } from "./domain.ts"
import { Invoked } from "./invoke.ts"
import { ActorCounts, jobsAtom, JobsState, PANE, paneOf } from "./frame.ts"
import { AnyTab } from "./trouble.ts"
import { crumb } from "./layout.ts"
import { LiveWrite } from "./live.ts"
import { readLink } from "./routes.ts"
import { actorScreen, isFloor, ListView, Screen, tabOfScreen, withView } from "./screen.ts"
import { ProbeConnection } from "./settings.ts"
import { LoadViews, SavedViews, savedViewsAtom } from "./saved-views.ts"
import { WriteAction as ListWriteAction } from "./actor-list.ts"
import { nothingShown, Shown } from "./hints.ts"

export { isFloor, Screen } from "./screen.ts"

export const View = Schema.Literals(["actors", "events", "overview", "connect", "deploys"])
export type View = typeof View.Type

export const Menu = Schema.Literals(["user", "more"])
export type Menu = typeof Menu.Type

/** The frame's panels, which `Tab` walks in a host that shows more than one at once (the terminal's split). */
export const Panel = Schema.Literals(["list", "detail", "agent"])
export type Panel = typeof Panel.Type

/** What a write key asks for (guide, Keys; ticket 340): each opens its dialog, never writes on its own. */
export const WriteAction = Schema.Literals(["invoke", "retry", "rewind", "edit", "fork", "cancel", "hold", "undo"])
export type WriteAction = typeof WriteAction.Type

export const ConsoleMessage = UiSchema.TaggedEnum({
  /** A write key: its dialog opened, or why it cannot open on the command line (`writeOf`). */
  PressedWrite: { action: WriteAction },
  /** The open dialog's focused button (`Enter`), or its typed confirmation matched (`typed`, the word typed). */
  ConfirmedDialog: { typed: Schema.optional(Schema.String) },
  /** The write the dialog sent answered (the `LiveWrite` Command's messages). */
  Wrote: {},
  WriteFailed: { message: Schema.String, maybe: Schema.Boolean },
  /** `Tab` while no field has the keys: the next panel shown (the terminal's, whose host knows the panels shown). */
  RequestedNextPanel: {},
  /** `y`: the screen's printed command copied (the terminal's OSC 52, #337; the web's with #208). */
  RequestedCopy: {},
  /** `q`: the terminal quits (its host runs it; the web has no such key). */
  RequestedQuit: {},
  /** `F6`: the latest toast takes the focus (the web's; toasts are #342's and the web's, and until then it does nothing). */
  FocusedToast: {},
  OpenedActor: { type: Schema.String, key: Schema.String },
  /** A version opened on Deploys (ticket 225): its detail. */
  OpenedVersion: { version: Schema.String },
  /** A list told the frame what it shows (ticket 475): its key hints follow. `key` is the list's mount key. */
  Showed: { key: Schema.String, ...Shown.fields },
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
  ChangedTab: { tab: AnyTab },
  /** The connection's jobs as the job service reports them (the `Jobs` Atom, which #266 writes). */
  HeardJobs: { jobs: JobsState },
  /** Connect switched this tab to another connection (C1): the host opens it (`switchTo`). */
  SwitchedConnection: { name: Schema.String },
  // (ticket 200)
  /** The list shown changed its view (query, columns, sort): its address carries it. */
  ChangedListView: { view: Schema.optional(ListView) },
  /** `d` on two marked rows: the first actor beside the other. */
  Compared: { type: Schema.String, key: Schema.String, other: Schema.String },
  /** A write key on the list, which owns them (ticket 200): for its `n` marked or focused actors (none: New actor),
   *  as `PressedWrite` decides (`writeOf`, ticket 340). */
  RequestedWrite: { action: ListWriteAction, n: Schema.Number, actors: Schema.optional(Schema.Array(ActorId)) },
  /** Invoke closed (ticket 461): Esc, or Close after its answer; with decision 967's note where Shem serves no
   *  method list here, which the command line says. */
  ClosedInvoke: { note: Schema.optional(Schema.String) },
  /** A link followed (a saved view in the sidebar): its screen, as a view opened. */
  OpenedLink: { link: Schema.String },
  /** The saved views, as the store holds them. */
  HeardViews: { views: SavedViews },
  /** A refusal's Open turn N, in the dialog frame (ticket 208): the dialog closed, the actor opened on its History,
   *  where turn N is listed. A step of an invocation opens its receiving actor the same way (ticket 206), with no turn
   *  until the turn journal names the one that took it (#241). */
  OpenedTurn: { type: Schema.String, key: Schema.String, turn: Schema.optional(Schema.Number) },
  /** The Agent tab's `x` (ticket 207): the Interrupt dialog over the harness's running prompts. */
  RequestedInterruptPrompt: { type: Schema.String, key: Schema.String, prompts: Schema.Array(Schema.String), tools: Schema.Array(Schema.String), spend: Schema.String }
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
  /** The connection Connect switched to, which the host opens (the web loads its link in the tab; the terminal,
   *  #343, rebuilds its client): a tab's session is its connection, so the frame does not change it in place. */
  switchTo: Schema.NullOr(Schema.String),
  /** The connection shown, whole: whether writes are on, whether it is production, its types (ticket 340). */
  info: ConnectionInfo,
  /** The open dialog (ticket 340): while it is open it has the keys, and every other key does nothing. */
  dialog: Schema.NullOr(Dialog),
  /** The title of the write sent and not yet answered, for the command line. */
  sending: Schema.NullOr(Schema.String),
  /** Invoke open on one existing actor (ticket 461, invoke.ts): while it is open it has the keys, as a dialog does. */
  invoke: Schema.optional(Schema.NullOr(Invoked)),
  /** The saved views (saved-views.ts): the sidebar lists the connection's. */
  views: Schema.optional(SavedViews),
  /** What each list mounted shows, by its mount key, as it told the frame (ticket 475): the key hints read it. */
  lists: Schema.optional(Schema.Record(Schema.String, Shown))
})
export type ConsoleModel = typeof ConsoleModel.Type

export const top = (model: ConsoleModel): Screen => model.stack[model.stack.length - 1]!

/** The mount key of each screen that tells the frame what it shows, both hosts': what `Showed` names it by. */
export const mountKeys = {
  list: (type: string | undefined) => type === undefined ? "actors" : `actors:${type}`,
  events: (connection: string) => `events:${connection}`,
  overview: (connection: string) => `overview:${connection}`,
  deploys: (connection: string, version: string | undefined) => `deploys:${connection}:${version ?? ""}`,
  /** An actor's Invocations tab (ticket 206). */
  invocations: (type: string, key: string) => `invocations:${type}:${key}`
}

/** What the list mounted as `key` shows, as it last told the frame; nothing before it has (ticket 475). */
export const shownOf = (model: ConsoleModel, key: string): Shown => model.lists?.[key] ?? nothingShown

/** A screen's name, as its region is labelled. */
export const screenLabelOf = (screen: Screen): string =>
  Screen.match(screen, {
    Actors: () => copy.screens.actors,
    ActorsOfType: ({ type }) => copy.screens.ofType(type),
    Actor: ({ type, key, compare }) => compare === undefined ? `${type} ${key}` : copy.compare.title(type, key, compare),
    Events: () => copy.screens.events,
    Connect: () => copy.screens.connect,
    Overview: () => copy.screens.overview,
    Deploys: ({ version }) => version === undefined ? copy.screens.deploys : copy.screens.deploy(version)
  })

/** The breadcrumb's parts for the screen shown. */
export const crumbsOf = (model: ConsoleModel, tab?: string): ReadonlyArray<string> =>
  Screen.match(top(model), {
    Actors: () => [model.connection, copy.screens.actors],
    ActorsOfType: ({ type }) => [model.connection, copy.screens.actors, type],
    Actor: ({ type, key, compare }) => [model.connection, type, key, ...(compare === undefined ? [] : [copy.compare.with(compare)]), ...(tab === undefined ? [] : [tab])],
    Events: () => [model.connection, copy.screens.events],
    Connect: () => [model.connection, copy.screens.connect],
    Overview: () => [model.connection, copy.screens.overview],
    Deploys: ({ version }) => [model.connection, copy.screens.deploys, ...(version === undefined ? [] : [version])]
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

/**
 * What a write key opens on the screen shown (ticket 340): its write, for its dialog, or why nothing opens. Writes
 * off on the connection come first. Then what Shem serves: create, call, submit and the cancels are its writes today;
 * retry, rewind, edit, fork, hold and undo have no route yet. `c` on a list of one type is New actor; the method an
 * Invoke calls, and the call `x` cancels, are picked in views no ticket has built yet (#359, #350). From the list
 * (ticket 200's `RequestedWrite`), `n` is how many actors the key acts on: none is New actor.
 */
export const writeOf = (model: ConsoleModel, action: WriteAction, n?: number, actors?: ReadonlyArray<ActorId>):
  { readonly write: Write } | { readonly invoke: Invoked } | { readonly reason: string } => {
  const W = copy.writes, label = W.labels[action]
  if (model.info.writes === false) return { reason: W.off(model.connection, label) }
  if (action !== "invoke" && action !== "cancel") return { reason: W.unserved(label) }
  if (action === "cancel") return { reason: W.noCall }
  const shown = top(model)
  // (ticket 461: `c` on existing actors opens Invoke, which asks Shem for their type's methods; where the route is
  //  not served its answer closes it with decision 967's note. Marked rows share it where they are of one type.)
  if (n !== undefined && n > 0) {
    if (actors === undefined || actors.length !== n) return { reason: W.noMethodsOn(n) }
    const type = actors[0]!.type
    if (actors.some((a) => a.type !== type)) return { reason: W.manyTypes(n) }
    return { invoke: { type, keys: [actors[0]!.key, ...actors.slice(1).map((a) => a.key)], from: "rows" } }
  }
  if (shown._tag === "Actor") return { invoke: { type: shown.type, keys: [shown.key], from: "actor" } }
  // (Deploys writes nothing, ticket 225: its rollback is ticket 428's)
  if (shown._tag === "Events" || shown._tag === "Overview" || shown._tag === "Deploys") return { reason: W.noActor }
  const type = shown._tag === "ActorsOfType" ? shown.type : model.info.types.length === 1 ? model.info.types[0]! : undefined
  return type === undefined ? { reason: W.noType } : { write: Write.Create({ type, argument: {} }) }
}

/** The write `message` sends from `model`'s open dialog: its run button, or its typed word once it matches. */
export const sentBy = (model: ConsoleModel, message: ConsoleMessage): Write | null => {
  const d = model.dialog
  if (message._tag !== "ConfirmedDialog" || d === null || d.guard !== null) return null
  return d.confirm === null || message.typed === d.confirm.word ? d.write : null
}

/** The messages a key sends that an open dialog keeps from the frame (it traps the focus: guide, Focus and Esc). */
const TRAPPED: ReadonlySet<ConsoleMessage["_tag"]> = new Set([
  "OpenedActor", "RequestedPrevious", "Focused", "RequestedView", "OpenedPalette", "ChangedPalette", "SubmittedPalette",
  "ToggledSidebar", "ToggledAgent", "ToggledFull", "ResizedPane", "ToggledPause", "ToggledMenu", "PressedWrite", "RequestedWrite", "ChangedTab", "FocusedToast", "RequestedNextPanel", "RequestedCopy", "RequestedInterruptPrompt"
])

export const reduce = (model: ConsoleModel, message: ConsoleMessage): ConsoleModel => {
  if ((model.dialog !== null || (model.invoke ?? null) !== null) && TRAPPED.has(message._tag)) return model
  switch (message._tag) {
    case "PressedWrite":
    case "RequestedWrite": {
      const w = writeOf(model, message.action, message._tag === "RequestedWrite" ? message.n : undefined, message._tag === "RequestedWrite" ? message.actors : undefined)
      return "reason" in w ? { ...model, note: w.reason, menu: null }
        : "invoke" in w ? { ...model, invoke: w.invoke, note: null, menu: null }
        : { ...model, dialog: dialogFor(w.write, { connection: model.info }), note: null, menu: null }
    }
    case "ClosedInvoke":
      return { ...model, invoke: null, ...(message.note === undefined ? {} : { note: message.note }) }
    case "ConfirmedDialog": {
      if (model.dialog === null) return model
      const write = sentBy(model, message)
      if (write !== null) return { ...model, dialog: null, sending: model.dialog.title, note: copy.writes.sending(model.dialog.title) }
      // (a guarded dialog's focused button is Close; a word not yet typed leaves the dialog open)
      return model.dialog.guard !== null ? { ...model, dialog: null } : model
    }
    case "Wrote":
      return { ...model, sending: null, note: copy.writes.done(model.sending ?? "") }
    case "WriteFailed":
      return { ...model, sending: null, note: copy.writes.failed(model.sending ?? "", message.message, message.maybe) }
    case "RequestedQuit":
    case "FocusedToast":
    case "RequestedNextPanel":
    case "RequestedCopy":
      return model
    case "OpenedActor":
      return push(model, Screen.Actor({ type: message.type, key: message.key }))
    case "OpenedVersion":
      return push(model, Screen.Deploys({ version: message.version }))
    case "Showed":
      { const { _tag: _, key, ...shown } = message; return { ...model, lists: { ...model.lists, [key]: shown } } }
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
      const screen = message.view === "connect" ? Screen.Connect() : message.view === "overview" ? Screen.Overview()
        : message.view === "deploys" ? Screen.Deploys({}) : Screen.Events()
      return top(model)._tag === screen._tag ? { ...model, palette: null, note: null, menu: null } : push(model, screen)
    }
    case "RequestedBack":
      // (one Esc does one thing, in the guide's order: the palette (a field: Esc leaves it first), a dialog, a menu,
      // the note, the agent panel, the screen; a watched step and a mode come first once a screen has them)
      if (model.palette !== null) return { ...model, palette: null }
      if (model.dialog !== null) return { ...model, dialog: null }
      if ((model.invoke ?? null) !== null) return { ...model, invoke: null }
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
      if ((word === "events" || word === "overview" || word === "connect" || word === "deploys") && type === undefined) return reduce(model, ConsoleMessage.RequestedView({ view: word }))
      if (word === "actors" && rest.length === 0) return reduce(model, ConsoleMessage.RequestedView(type === undefined ? { view: word } : { view: word, type }))
      if (word === "actors" || word === "events" || word === "overview" || word === "connect" || word === "deploys") return { ...model, palette: null, note: copy.palette.unknown(model.palette.trim()) }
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
      if (shown._tag !== "Actor" || tabOfScreen(shown) === message.tab) return model
      const screen = actorScreen(shown.type, shown.key, message.tab, shown.compare)
      return { ...model, stack: [...model.stack.slice(0, -1), screen] as unknown as ConsoleModel["stack"], history: "push" }
    }
    case "HeardJobs":
      return { ...model, jobs: message.jobs }
    case "SwitchedConnection":
      return { ...model, switchTo: message.name }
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
    case "OpenedLink": {
      const stack = stackFor(model, readLink(message.link).screen)
      return JSON.stringify(stack) === JSON.stringify(model.stack) ? model : moved(model, stack, "push")
    }
    case "HeardViews":
      return { ...model, views: message.views }
    case "OpenedTurn":
      return push({ ...model, dialog: null }, actorScreen(message.type, message.key, "history"))
    case "RequestedInterruptPrompt": {
      const { _tag: _, ...p } = message
      return { ...model, dialog: interruptDialogFor(p, { connection: model.info }), note: null, menu: null }
    }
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
    connections: Schema.optional(Schema.Array(ConnectionInfo)),
    /** Settings' remap of single keys (C39; src/core/keys.ts's `KeyMap`): a key given another, or `null` for off. */
    keymap: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.String)))
  }),
  model: ConsoleModel,
  message: ConsoleMessage,
  reads: { connection: Connection },
  queries: {
    // (the actors' counts the sidebar shows: one read, which Overview shares, polled while the frame is shown)
    counts: { query: ActorCounts, args: () => ({ generation: 0 }) },
    // (the connection's capability map, C2: the frame's status line, and the screens that need a capability it lacks)
    capabilities: { query: ProbeConnection, args: ({ model }) => ({ name: model.connection, generation: 0 }) }
  }
}).logic({
  init: ($) => $.set(initOf($.props)).run(Command.map(LoadViews.make(), (r) => ConsoleMessage.HeardViews({ views: r._tag === "LoadedViews" ? r.views : [] }))),
  // (the dialog's second step sends its write, the one request a write key leads to: `LiveWrite`, ticket 340)
  update: ($, message) => {
    const next = reduce($.model, message)
    const write = sentBy($.model, message)
    return write === null ? next : $.set(next).run(LiveWrite.make({ write }))
  },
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
  info: props.connection ?? conn({ url: "http://127.0.0.1", types: [] }), dialog: null, sending: null, invoke: null,
  sidebar: true, agent: false, full: false, pane: PANE.initial, paused: false, menu: null, now: props.now ?? 0, history: "replace",
  jobs: { served: false }, previous: null, focus: homeOf(props.start), switchTo: null, views: []
})

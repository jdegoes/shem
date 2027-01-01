/**
 * The keys, once for both hosts (guide, Keys): each screen's table of `{ key, message }` rows in the core's own key
 * names, which a host maps to its own (`ArrowDown` in the browser, `down` in the terminal) with `keyTable`, as the
 * snake example's `keyTable` does. A key in a text field reaches the field unless its row says `whileTyping`.
 */
import { ActorDetailMessage } from "./actor-detail.ts"
import { ActorListMessage } from "./actor-list.ts"
import { CompareMessage } from "./compare.ts"
import { GalleryMessage, TableMessage, TreeMessage } from "./components.ts"
import { ConnectMessage } from "./connect.ts"
import { ConsoleMessage } from "./console.ts"
import { DeploysMessage } from "./deploys.ts"
import { FrameMessage } from "./dialog-frame.ts"
import { EventTailMessage } from "./event-tail.ts"
import { LiveViewMessage } from "./live-view.ts"
import { OverviewMessage } from "./overview.ts"
import { QueryBarMessage } from "./query-bar.ts"
import { ActorTabsMessage, type Tab207 } from "./actor-tabs.ts"
import { InvocationsMessage } from "./invocations.ts"
import { GUIDE_TABS } from "./trouble.ts"

/** The core's key names. `G` is Shift-g, `H` Shift-h, `ctrlK` Control-k. */
export type Key = "down" | "up" | "j" | "k" | "g" | "G" | "enter" | "escape" | "1" | "2" | "p" | "n" | "R" | ":" | "q" | "tab" | "o" | "a" | "sidebar"
  | "space" | "h" | "l" | "]" | "[" | "y" | "-"
  // (ticket 200: the Actors screen's; ticket 340: the writes', `u` among them, the palette's Ctrl-K and the web's F6)
  | "d" | "r" | "b" | "e" | "f" | "H" | "x" | "c" | "/" | "*" | "u" | "ctrlK" | "F6"
  // (ticket 206: the Invocations tab's times)
  | "v"
  | LaterKey

/** Keys a host may not name yet (ticket 202: the detail's digits past `2`, the web's until #347): a table row on one
 *  a host does not name is left out of its `keyTable`. */
export type LaterKey = "3" | "4" | "5" | "6" | "7" | "8" | "9"

/** The host a row belongs to when only one has it (guide, Keys): `q` quits only a terminal, `F6` (the latest toast)
 *  is the web's, a key a terminal does not see. A row with no `host` is both hosts'. */
export type KeyHost = "terminal" | "web"

export interface Row<Msg> {
  readonly key: Key
  readonly message: Msg
  readonly whileTyping?: boolean
  readonly host?: KeyHost
}

export const listKeys: ReadonlyArray<Row<ActorListMessage>> = [
  { key: "down", message: ActorListMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: ActorListMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: ActorListMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: ActorListMessage.MovedCursor({ by: -1 }) },
  { key: "g", message: ActorListMessage.MovedToEdge({ edge: "first" }) },
  { key: "G", message: ActorListMessage.MovedToEdge({ edge: "last" }) },
  { key: "enter", message: ActorListMessage.RequestedOpen() },
  { key: "n", message: ActorListMessage.RequestedShowNew() },
  { key: "R", message: ActorListMessage.RequestedLoad() },
  // (ticket 200: marks, the comparison, the write keys on the marked rows or the focused one, and all matching)
  { key: "space", message: ActorListMessage.ToggledMark() },
  { key: "d", message: ActorListMessage.RequestedCompare() },
  { key: "r", message: ActorListMessage.RequestedWrite({ action: "retry" }) },
  { key: "b", message: ActorListMessage.RequestedWrite({ action: "rewind" }) },
  { key: "e", message: ActorListMessage.RequestedWrite({ action: "edit" }) },
  { key: "f", message: ActorListMessage.RequestedWrite({ action: "fork" }) },
  { key: "H", message: ActorListMessage.RequestedWrite({ action: "hold" }) },
  { key: "x", message: ActorListMessage.RequestedWrite({ action: "cancel" }) },
  { key: "c", message: ActorListMessage.RequestedWrite({ action: "invoke" }) },
  { key: "*", message: ActorListMessage.RequestedAll() }
]

/** The comparison's keys: its rows scroll. */
export const compareKeys: ReadonlyArray<Row<CompareMessage>> = [
  { key: "down", message: CompareMessage.Scrolled({ by: 1 }) },
  { key: "j", message: CompareMessage.Scrolled({ by: 1 }) },
  { key: "up", message: CompareMessage.Scrolled({ by: -1 }) },
  { key: "k", message: CompareMessage.Scrolled({ by: -1 }) },
  { key: "R", message: CompareMessage.Refreshed() }
]

export const detailKeys: ReadonlyArray<Row<ActorDetailMessage>> = [
  { key: "1", message: ActorDetailMessage.SelectedTab({ tab: "state" }) },
  { key: "2", message: ActorDetailMessage.SelectedTab({ tab: "events" }) },
  { key: "R", message: ActorDetailMessage.RequestedRefresh() }
]

/** The actor detail's keys where the guide's tabs are drawn (ticket 202, the web's until #347): `1` to `8` the
 *  guide's tabs, `9` the actor's live tail, `R` refresh; the header's write verbs, told to the frame; `y` copies the
 *  command. Agent (`8`) is kept for harness actors, which no route names yet (decision 1105). */
export const actorKeys: ReadonlyArray<Row<ActorDetailMessage>> = [
  ...GUIDE_TABS.map((tab, i): Row<ActorDetailMessage> => ({ key: String(i + 1) as Key, message: ActorDetailMessage.SelectedAnyTab({ tab }) })),
  { key: "R", message: ActorDetailMessage.RequestedRefresh() },
  { key: "c", message: ActorDetailMessage.RequestedWrite({ action: "invoke" }) },
  { key: "r", message: ActorDetailMessage.RequestedWrite({ action: "retry" }) },
  { key: "b", message: ActorDetailMessage.RequestedWrite({ action: "rewind" }) },
  { key: "e", message: ActorDetailMessage.RequestedWrite({ action: "edit" }) },
  { key: "f", message: ActorDetailMessage.RequestedWrite({ action: "fork" }) },
  { key: "H", message: ActorDetailMessage.RequestedWrite({ action: "hold" }) },
  { key: "x", message: ActorDetailMessage.RequestedWrite({ action: "cancel" }) },
  { key: "y", message: ActorDetailMessage.RequestedCopy() }
]

/** The Invocations tab's keys (ticket 206): move over its invocations or the shown one's steps, Enter its sequence or
 *  a step's History, `v` its times, `h` back to the invocations, `x` interrupt (disabled with its reason until #247).
 *  On this tab the detail leaves `x` to it. */
export const invocationKeys: ReadonlyArray<Row<InvocationsMessage>> = [
  { key: "down", message: InvocationsMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: InvocationsMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: InvocationsMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: InvocationsMessage.MovedCursor({ by: -1 }) },
  { key: "enter", message: InvocationsMessage.RequestedOpen() },
  { key: "v", message: InvocationsMessage.ToggledTimes() },
  { key: "h", message: InvocationsMessage.RequestedRows() },
  { key: "x", message: InvocationsMessage.RequestedInterrupt() }
]

/** The keys of ticket 207's tabs: each its own, over the rows it shows (`j k`), its view (`v`, Modes), opening a
 *  neighbour or a tool call (Enter, Graph and Agent), and `x` (Timers' cancel, Agent's interrupt). */
const moves: ReadonlyArray<Row<ActorTabsMessage>> = [
  { key: "down", message: ActorTabsMessage.MovedCursor({ by: 1 }) }, { key: "j", message: ActorTabsMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: ActorTabsMessage.MovedCursor({ by: -1 }) }, { key: "k", message: ActorTabsMessage.MovedCursor({ by: -1 }) }
]
export const actorTabKeys: Readonly<Record<Tab207, ReadonlyArray<Row<ActorTabsMessage>>>> = {
  modes: [{ key: "v", message: ActorTabsMessage.ToggledView() }],
  timers: [...moves, { key: "x", message: ActorTabsMessage.RequestedX() }],
  outbox: moves,
  graph: [...moves, { key: "enter", message: ActorTabsMessage.RequestedOpen() }],
  agent: [...moves, { key: "enter", message: ActorTabsMessage.RequestedOpen() }, { key: "x", message: ActorTabsMessage.RequestedX() }]
}

/** The Golem ask's key: Enter opens the agent (Esc is the frame's, back). */
export const askKeys: ReadonlyArray<Row<ActorDetailMessage>> = [{ key: "enter", message: ActorDetailMessage.AcceptedOpen() }]

/** Overview's keys: its recent defects' rows, and reading its cards again. */
export const overviewKeys: ReadonlyArray<Row<OverviewMessage>> = [
  { key: "down", message: OverviewMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: OverviewMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: OverviewMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: OverviewMessage.MovedCursor({ by: -1 }) },
  { key: "enter", message: OverviewMessage.RequestedOpen() },
  { key: "R", message: OverviewMessage.RequestedRefresh() }
]

/** Deploys' keys (ticket 225): move over the versions, open one, read them again. None writes (ticket 340's rule):
 *  its rollback is ticket 428's. */
export const deploysKeys: ReadonlyArray<Row<DeploysMessage>> = [
  { key: "down", message: DeploysMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: DeploysMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: DeploysMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: DeploysMessage.MovedCursor({ by: -1 }) },
  { key: "enter", message: DeploysMessage.RequestedOpen() },
  { key: "R", message: DeploysMessage.RequestedRefresh() }
]

/** The State tab's own keys (the Events tab's are the tail's). */
export const stateKeys: ReadonlyArray<Row<ActorDetailMessage>> = [
  { key: "down", message: ActorDetailMessage.Scrolled({ by: 1 }) },
  { key: "j", message: ActorDetailMessage.Scrolled({ by: 1 }) },
  { key: "up", message: ActorDetailMessage.Scrolled({ by: -1 }) },
  { key: "k", message: ActorDetailMessage.Scrolled({ by: -1 }) }
]

export const tailKeys: ReadonlyArray<Row<EventTailMessage>> = [
  { key: "p", message: EventTailMessage.ToggledPause() },
  { key: "down", message: EventTailMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: EventTailMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: EventTailMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: EventTailMessage.MovedCursor({ by: -1 }) },
  { key: "g", message: EventTailMessage.MovedToEdge({ edge: "first" }) },
  { key: "G", message: EventTailMessage.MovedToEdge({ edge: "last" }) },
  { key: "enter", message: EventTailMessage.RequestedOpen() }
]

/** Connect's keys (guide §1): `n` opens the form (Connect only), Enter shows a connection's map and then opens it. */
export const connectKeys: ReadonlyArray<Row<ConnectMessage>> = [
  { key: "down", message: ConnectMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: ConnectMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: ConnectMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: ConnectMessage.MovedCursor({ by: -1 }) },
  { key: "enter", message: ConnectMessage.RequestedOpen() },
  { key: "n", message: ConnectMessage.RequestedNew() },
  { key: "R", message: ConnectMessage.RequestedRefresh() }
]

/** The query bar's keys: they act while its field has the focus (every other key is typed into it). */
export const queryKeys: ReadonlyArray<Row<QueryBarMessage>> = [
  { key: "tab", message: QueryBarMessage.AcceptedCompletion(), whileTyping: true },
  { key: "down", message: QueryBarMessage.MovedCompletion({ by: 1 }), whileTyping: true },
  { key: "up", message: QueryBarMessage.MovedCompletion({ by: -1 }), whileTyping: true }
]

export const frameKeys: ReadonlyArray<Row<ConsoleMessage>> = [
  { key: ":", message: ConsoleMessage.OpenedPalette() },
  { key: "ctrlK", message: ConsoleMessage.OpenedPalette(), whileTyping: true },
  { key: "escape", message: ConsoleMessage.RequestedBack(), whileTyping: true },
  { key: "-", message: ConsoleMessage.RequestedPrevious() }
]

/**
 * The write keys (ticket 340, guide "Keys"): none writes on its own. Each asks the frame for its write
 * (`PressedWrite`), which opens its dialog, or, when writes are off or Shem cannot do it, says why on the command
 * line and opens nothing. The dialog's button or typed confirmation is the second step.
 */
export const writeKeys: ReadonlyArray<Row<ConsoleMessage>> = [
  { key: "c", message: ConsoleMessage.PressedWrite({ action: "invoke" }) },
  { key: "r", message: ConsoleMessage.PressedWrite({ action: "retry" }) },
  { key: "b", message: ConsoleMessage.PressedWrite({ action: "rewind" }) },
  { key: "e", message: ConsoleMessage.PressedWrite({ action: "edit" }) },
  { key: "f", message: ConsoleMessage.PressedWrite({ action: "fork" }) },
  { key: "x", message: ConsoleMessage.PressedWrite({ action: "cancel" }) },
  { key: "H", message: ConsoleMessage.PressedWrite({ action: "hold" }) },
  { key: "u", message: ConsoleMessage.PressedWrite({ action: "undo" }) }
]

/** An open dialog's keys, the only ones bound while it is open (it traps focus): `Esc` closes it, `Enter` runs its
 *  focused button (where a word must be typed, the field's own Enter does). */
export const dialogKeys: ReadonlyArray<Row<ConsoleMessage>> = [
  { key: "escape", message: ConsoleMessage.RequestedBack(), whileTyping: true },
  { key: "enter", message: ConsoleMessage.ConfirmedDialog({}), whileTyping: true }
]

/** The host's own keys: `q` quits a terminal and `Tab` walks its panels; `y` copies the screen's command; `F6`
 *  focuses the latest toast on the web, a key a terminal does not see. */
export const hostKeys: ReadonlyArray<Row<ConsoleMessage>> = [
  { key: "q", message: ConsoleMessage.RequestedQuit(), host: "terminal" },
  // (the terminal's Tab walks its panels; the web's Tab is the browser's, from one control to the next)
  { key: "tab", message: ConsoleMessage.RequestedNextPanel(), host: "terminal" },
  { key: "y", message: ConsoleMessage.RequestedCopy() },
  { key: "F6", message: ConsoleMessage.FocusedToast(), host: "web" }
]

/** The table's keys (ticket 338): move, the ends, and `Space` to mark the row under the cursor. */
export const tableKeys: ReadonlyArray<Row<TableMessage>> = [
  { key: "down", message: TableMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: TableMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: TableMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: TableMessage.MovedCursor({ by: -1 }) },
  { key: "g", message: TableMessage.MovedToEdge({ edge: "first" }) },
  { key: "G", message: TableMessage.MovedToEdge({ edge: "last" }) },
  { key: "space", message: TableMessage.ToggledMark() }
]

/** The tree's keys: move, `l` open (or step in), `h` close (or step out). */
export const treeKeys: ReadonlyArray<Row<TreeMessage>> = [
  { key: "down", message: TreeMessage.MovedCursor({ by: 1 }) },
  { key: "j", message: TreeMessage.MovedCursor({ by: 1 }) },
  { key: "up", message: TreeMessage.MovedCursor({ by: -1 }) },
  { key: "k", message: TreeMessage.MovedCursor({ by: -1 }) },
  { key: "l", message: TreeMessage.Opened() },
  { key: "h", message: TreeMessage.Closed() }
]

/** The gallery's keys: `]` and `[` page, `Tab` gives the data page's keys to the table or the tree, `R` reads again. */
export const galleryKeys: ReadonlyArray<Row<GalleryMessage>> = [
  { key: "]", message: GalleryMessage.Paged({ by: 1 }) },
  { key: "[", message: GalleryMessage.Paged({ by: -1 }) },
  { key: "tab", message: GalleryMessage.Focused() },
  { key: "R", message: GalleryMessage.RequestedLoad() }
]

/**
 * The frame's own keys (ticket 195, guide "Keys"): `Ctrl-\` the sidebar, `a` the agent panel, `o` the detail full
 * width or split. `p` pauses the screen shown when the screen does not pause itself (the list; the tail has its own
 * `p`): `pauseKeys`, which a host binds only there.
 */
export const chromeKeys: ReadonlyArray<Row<ConsoleMessage>> = [
  { key: "sidebar", message: ConsoleMessage.ToggledSidebar() },
  { key: "a", message: ConsoleMessage.ToggledAgent() },
  { key: "o", message: ConsoleMessage.ToggledFull() }
]
export const pauseKeys: ReadonlyArray<Row<ConsoleMessage>> = [{ key: "p", message: ConsoleMessage.ToggledPause() }]

/** A host's spelling of each key: `name` its key, `shift` when the host reads Shift apart from the key, `ctrl` when
 *  it is pressed with Control; `null` for a key the host does not see. A `LaterKey` a host does not name yet (ticket
 *  202) may be left out. */
export type HostKeys = Readonly<Record<Exclude<Key, LaterKey>, HostKey | null>> & Partial<Readonly<Record<LaterKey, HostKey | null>>>
export interface HostKey { readonly key: string; readonly shift?: boolean; readonly ctrl?: boolean }

/**
 * Settings' remap of single keys (C39, use case 69), as data: a key given another key, or `null` to turn it off.
 * Remapping one key never moves another: a key taken by a remap no longer does what it did.
 */
export type KeyMap = Readonly<Partial<Record<Key, Key | null>>>

/** `rows` under `map`: each remapped row on its new key, each turned-off row gone, and any row whose key another
 *  row was remapped to gone too (a key does one thing). */
export const remapped = <Msg>(rows: ReadonlyArray<Row<Msg>>, map: KeyMap = {}): ReadonlyArray<Row<Msg>> => {
  const taken = new Set(Object.entries(map).filter(([from, to]) => to !== null && to !== undefined && to !== from).map(([, to]) => to as Key))
  return rows.flatMap((row) => {
    const to = map[row.key]
    if (to === null) return []
    if (to !== undefined) return [{ ...row, key: to }]
    return taken.has(row.key) ? [] : [row]
  })
}

/** A table in a host's key names, for its `shortcuts` Subscription: the rows `host` has (another host's own rows,
 *  the keys it does not see and a `LaterKey` it does not name yet left out), under the remap `map`. */
export const keyTable = <Msg>(rows: ReadonlyArray<Row<Msg>>, names: HostKeys, options: { readonly host?: KeyHost; readonly map?: KeyMap } = {}) =>
  remapped(rows, options.map).flatMap((row) => {
    const name = (names as Readonly<Record<string, HostKey | null | undefined>>)[row.key]
    if (name === null || name === undefined || !(row.host === undefined || row.host === options.host)) return []
    return [{
      key: name.key,
      message: row.message,
      ...(name.shift === undefined ? {} : { shift: name.shift }),
      ...(name.ctrl === undefined ? {} : { ctrl: name.ctrl }),
      ...(row.whileTyping === true ? { whileTyping: true } : {})
    }]
  })

/** The dialog frame's own keys (ticket 208), beside Esc (its close) and Enter (its run): `R` reads again, keeping what
 *  was typed; `y` copies the printed command. Neither while typing, so a field takes the letters. */
export const frameDialogKeys: ReadonlyArray<Row<FrameMessage>> = [
  { key: "R", message: FrameMessage.RequestedRefresh() },
  { key: "y", message: FrameMessage.RequestedCopy() }
]

/** A live view's own key (ticket 275): R reads again by hand, as on Golem, where nothing is polled. */
export const liveKeys: ReadonlyArray<Row<LiveViewMessage>> = [{ key: "R", message: LiveViewMessage.RequestedRefresh() }]

/**
 * The key table, once for both hosts (guide, Keys; ticket 340): each view's rows by the view that binds them. A host
 * binds the rows it has (`keyTable` with its `host`): the terminal every row but the web's own, the web every row
 * but the terminal's. A view's keys reach it only while it has the focus; the frame's, the writes' and the host's
 * reach every view while no dialog is open, and an open dialog's are the only ones bound. The list binds the write
 * keys itself (ticket 200), for its marked or focused rows, so while it has the focus the frame's write rows are not
 * bound: the same key, the same action, one binding.
 */
export const consoleKeys = {
  frame: frameKeys, chrome: chromeKeys, pause: pauseKeys, write: writeKeys, dialog: dialogKeys, host: hostKeys,
  list: listKeys, compare: compareKeys, overview: overviewKeys, detail: detailKeys, state: stateKeys, invocations: invocationKeys, modes: actorTabKeys.modes, timers: actorTabKeys.timers, outbox: actorTabKeys.outbox, graph: actorTabKeys.graph, agent: actorTabKeys.agent, tail: tailKeys, live: liveKeys,
  query: queryKeys, table: tableKeys, tree: treeKeys, gallery: galleryKeys
} as const
export type KeyView = keyof typeof consoleKeys

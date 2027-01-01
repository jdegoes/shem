/**
 * The terminal host's views (`@effect/ui-opentui`): each core Logic finished with `OpenTui.component(logic)`.
 * Everything shown comes from the core's screens, layout and copy; these place it in boxes and lines and add the
 * terminal's keys, `q` to quit and the resize. Colours and glyphs come from the design tokens (`src/core/tokens.ts`):
 * each status's tone as its palette index, and the copy's web glyphs swapped for the terminal's (never in an actor's
 * data). Imported by module path, never through the package's index, so loading them needs no FFI (the index loads
 * the native host).
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiCommand from "@effect/ui-opentui/OpenTuiCommand"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { ActorDetailLogic, tabOf } from "../core/actor-detail.ts"
import { actorScreenOf, detailHints, tabOwns, TERMINAL_TABS } from "../core/actor-screen.ts"
import type { AnyTab } from "../core/trouble.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, type ConsoleModel, crumbOf, initOf, isFloor, mountKeys, type Panel, reduce, shownOf, top } from "../core/console.ts"
import { offered, ON_LIST, type Shown } from "../core/hints.ts"
import type { WriteAction as ListWriteAction } from "../core/actor-list.ts"
import { copiedCommand } from "../core/commands.ts"
import { copy } from "../core/copy.ts"
import type { ActorId, ConnectionInfo } from "../core/domain.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { actorKeys, askKeys, chromeKeys, dialogKeys, frameKeys, hostKeys, type KeyMap, keyTable, listKeys, remapped, stateKeys, tailKeys, writeKeys } from "../core/keys.ts"
import { agentPanelOf, jobChip, liveOf, statusBarOf } from "../core/frame.ts"
import { ACTOR_WANTS, columns, EVENT_WANTS } from "../core/layout.ts"
import { cell, cellLine, detailHeader, displayWidth, frameOf, headerKeyLine, headerKeys, nextPanel, panelsOf, type Rect, SPLIT_COLUMNS, tabStrip } from "./layout.ts"
import { connectionWord, listScreen, type Table, tailScreen } from "../core/screens.ts"
import { caps, confirmation } from "../core/components.ts"
import { statuses, terminalText } from "../core/tokens.ts"
import { paper, plain } from "./colour.ts"
import { capsLine, dialogBox } from "./components.ts"
import { tuiKeys } from "./keys.ts"
import { Command } from "effect/ui"
import { nameProblem, SavedView, SaveView, viewLink, viewsOn } from "../core/saved-views.ts"
import { listViewOf as viewOfScreen, type ListView } from "../core/screen.ts"
import { TuiActorList } from "./actors.ts"
import { TuiCompare } from "./compare.ts"
import { INVOKE_REF, TuiInvoke } from "./invoke.ts"
import { TuiOverview } from "./overview.ts"
import { cursor, ink, statusInk } from "./theme.ts"

/** The terminal's names for the core's keys (src/tui/keys.ts). */
export { tuiKeys } from "./keys.ts"

// (each colour a theme role, src/tui/theme.ts: no view names a colour; ticket 338)
const LIVE = () => ink("live"), DIM = () => ink("dim")
/** Copy fitted to the width, in the terminal's glyphs. */
const fitted = (text: string, width: number) => terminalText(cell(text, width))
/** A line in the terminal's own foreground (src/tui/colour.ts, `plain`: never OpenTUI's default white; ticket 394). */
const plainText = (h: OpenTui.H<any>, text: string) => h.text.style({ fg: plain() }).children(text)

/** A row of key hints in the kit's terminal form: the component set's key caps (src/tui/components.ts). */
const keyLine = (h: OpenTui.H<any>, keys: ReadonlyArray<readonly [string, string]>, width: number) => capsLine(h, "keys", caps(keys), width)

/** The body's width: the frame's less its border. */
const inner = (width: number) => Math.max(10, width - 2)

const tableLines = (h: OpenTui.H<any>, t: Table, wants: ReadonlyArray<number>, width: number) => {
  const widths = columns(wants, inner(width) - 2)
  return [
    h.text.style({ fg: DIM() }).children(`  ${cellLine(t.columns, widths)}`),
    ...t.rows.map((r) =>
      h.text.key(r.id).style({
        fg: r.selected ? cursor().fg : r.tone === null ? plain() : statusInk(r.tone),
        attributes: r.selected ? cursor().attributes : TextAttributes.NONE
      }).children(`${r.selected ? "▸ " : "  "}${cellLine(r.tone === null ? r.cells : r.cells.map((c, i) => (i === r.cells.length - 1 ? terminalText(c) : c)), widths)}`))
  ]
}

/** The Actors list (ticket 345): src/tui/actors.ts. */
export { TuiActorList } from "./actors.ts"

export const TuiEventTail = OpenTui.component(EventTailLogic).make({
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(tailKeys, tuiKeys))],
  view: (h, model) => {
    const s = tailScreen(model)
    const width = h.props.width
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.style({ fg: statusInk(model.paused ? "tailPaused" : "live") })
        .children(fitted(`${s.live}${s.held === null ? "" : ` · ${s.held}`}   ${s.count}`, inner(width))),
      ...(s.placeholder === null ? tableLines(h, s.table, EVENT_WANTS, width) : [plainText(h, fitted(s.placeholder, inner(width)))])
    )
  }
})

/**
 * The detail's keys in the terminal (ticket 347): the core's `actorKeys` (`1` to `8` the guide's tabs, `9` Events,
 * `R` refresh), less the rows the frame binds itself on every tab (the write keys, `PressedWrite`, and `y`, the host's
 * copy), and less a key a tab it draws owns (`TAB_OWNS`); the State tab's scroll keys on State; Enter alone while the
 * Golem ask is shown (Esc is the frame's back).
 */
export const tuiDetailKeys = (model: { readonly gate?: string | undefined; readonly tab: string; readonly at?: string | undefined }) =>
  model.gate === "ask" ? askKeys
    : [...actorKeys.filter((r) => r.message._tag !== "RequestedWrite" && r.message._tag !== "RequestedCopy" && !tabOwns(tabOf(model as never), r.key, TERMINAL_TABS)),
      ...(tabOf(model as never) === "state" ? stateKeys : [])]

/**
 * The actor detail in the terminal (ticket 347, guide §4): the core's `actorScreenOf`, as the web draws it. The Golem
 * ask in place of everything until the agent is opened; else the header row (status with its "as inspected" mark,
 * the title, the facts, the write keys on the right; folded where the detail has fewer than 120 columns inside its
 * border, as the web judges its pane's own room: `detailHeader`), why it is as
 * inspected, the band naming its trouble, the note, the tab strip (`tabStrip`) and the tab shown. The tabs the
 * terminal does not draw yet (`TERMINAL_TABS`) say which ticket brings each.
 */
export const TuiActorDetail = OpenTui.component(ActorDetailLogic).make({
  subscriptions: ({ props, model }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(tuiDetailKeys(model), tuiKeys))],
  view: (h, model) => {
    const width = inner(h.props.width)
    const s = actorScreenOf({ ...h.props, columns: width, drawn: TERMINAL_TABS }, model, h.queries.detail, Date.now())
    if (s.ask !== null) {
      const K = s.ask
      return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
        h.text.key("eyebrow").style({ fg: DIM() }).children(fitted(K.eyebrow, width)),
        h.text.key("head").style({ fg: plain(), attributes: TextAttributes.BOLD }).children(fitted(K.head, width)),
        h.text.key("text").style({ fg: plain() }).children(fitted(K.text, width)),
        h.text.key("why").style({ fg: DIM() }).children(fitted(K.why, width)),
        h.text.key("command").style({ fg: plain() }).children(cell(`  ${K.command}`, width)),
        keyLine(h, [[K.openKey, K.open], [K.backKey, K.back]], width))
    }
    // (the status in the terminal's glyph, from the token table: never a glyph swapped inside the actor's own data)
    const head = detailHeader({ ...s, status: s.status === null ? null : { ...s.status, text: `${statuses[s.status.status].terminal} ${statuses[s.status.status].word}` } }, width)
    // (one column kept free at the right: no word against the border, the fit rule)
    const gap = Math.max(1, width - 1 - displayWidth(head.left) - displayWidth(head.right))
    const body = s.body
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.key("title").style({ fg: s.status === null ? plain() : statusInk(s.status.status), attributes: TextAttributes.BOLD }).children(cell(head.title, width)),
      h.text.key("facts").style({ fg: plain() }).children(cell(`${head.left}${head.right === "" ? "" : `${" ".repeat(gap)}${head.right}`}`, width)),
      head.below === null ? null : h.text.key("keys").style({ fg: DIM() }).children(cell(head.below, width)),
      s.inspectedNote === null ? null : h.text.key("inspected").style({ fg: DIM() }).children(fitted(s.inspectedNote, width)),
      s.band === null ? null : h.text.key("band").style({ fg: statusInk(s.band.status) }).children(fitted(` ${s.band.text}`, width)),
      s.note === null ? null : h.text.key("note").style({ fg: plain() }).children(fitted(s.note, width)),
      h.text.key("tabs").style({ fg: LIVE() }).children(cell(tabStrip(s.tabs, width), width)),
      ...(s.placeholder !== null || body === null ? [plainText(h, fitted(s.placeholder ?? "", width))]
        : body._tag === "Events" ? [TuiEventTail(h, { key: "tail", props: { scope: { actor: h.props.type, key: h.props.key }, active: h.props.active, rows: h.props.rows, width: h.props.width } })]
        : body._tag === "State" ? [h.text.key("caption").style({ fg: DIM() }).children(fitted(body.caption, width)), ...body.lines.map((l, i) => h.text.key(`l${i}`).style({ fg: plain() }).children(cell(l, width)))]
        : body._tag === "NotHere" ? [plainText(h, fitted(body.text, width))]
        // (a tab the terminal does not draw is NotHere, `drawn`: these never reach it)
        : [])
    )
  }
})

const TuiMessage = UiSchema.TaggedEnum({
  Copied: {}, FocusMoved: {}, TypedConfirm: { text: Schema.String },
  /** "Add as column" from the comparison (ticket 345): the path joins the list's columns, and the list is shown. */
  AddedColumn: { path: Schema.String },
  /** Enter in the palette: its line read for the saved views' words, else the core's. */
  SubmittedTerminalPalette: {},
  /** A saved view kept from the palette (`:save <name>`), or why not. */
  SavedFromPalette: { name: Schema.String, link: Schema.String },
  FailedSave: { message: Schema.String }
})

/**
 * What the palette's line asks of the saved views (ticket 345, C7), before the core's own words: `save <name>` keeps
 * the list's view (its query, columns and sort, as the stack's floor holds them) under that name; `views` names the
 * connection's; a saved view's name opens it as its link does (`shem console <link>`). `undefined`: none of these.
 */
export const paletteViews = (model: ConsoleModel, text: string):
  | { readonly _tag: "Save"; readonly view: SavedView }
  | { readonly _tag: "Open"; readonly link: string }
  | { readonly _tag: "Note"; readonly note: string }
  | undefined => {
  const line = text.trim().replace(/^:/, "").trim()
  const views = viewsOn(model.views ?? [], model.connection)
  const save = /^save(?:\s+(.*))?$/.exec(line)
  if (save !== null) {
    const name = (save[1] ?? "").trim()
    const problem = nameProblem(name)
    if (problem !== null) return { _tag: "Note", note: problem }
    const floor = model.stack[0]!
    return isFloor(floor) ? { _tag: "Save", view: { name, connection: model.connection, screen: floor } } : { _tag: "Note", note: copy.tui.views.notAList }
  }
  if (line === "views") return { _tag: "Note", note: views.length === 0 ? copy.tui.views.none : copy.tui.views.listed(views.map((v) => v.name)) }
  const named = views.find((v) => v.name === line) ?? (/^view\s+(.+)$/.exec(line) === null ? undefined : views.find((v) => v.name === /^view\s+(.+)$/.exec(line)![1]!.trim()))
  return named === undefined ? undefined : { _tag: "Open", link: viewLink(named) }
}

/** The terminal's own model: what the focus was last given to (`OpenTuiCommand.focus`), and the word typed into an
 *  open dialog's confirmation. */
const TuiModel = Schema.Struct({ shown: Schema.String, typed: Schema.String })

/** The connection the frame shows, for the printed command (`y`): a local one when none is given. */
const shownConnection = (connection: ConnectionInfo | undefined) => connection ?? { url: "http://127.0.0.1", types: [] }

/** The frame's layout for a model (src/tui/layout.ts's `frameOf`): a detail is shown while an actor is open. */
const layoutOf = (model: ConsoleModel) =>
  frameOf({ width: model.width, height: model.height, detail: top(model)._tag === "Actor", agent: model.agent, full: model.full, pane: model.pane })

/** The panel the keys go to: the model's, when it is shown; else the stack's own (the detail, or the list). */
const focusOf = (model: ConsoleModel, frame: ReturnType<typeof frameOf>): Panel =>
  panelsOf(frame).includes(model.focus) ? model.focus : frame.detail !== null ? "detail" : "list"

/** What has the focus (ticket 340): an open dialog (its confirmation field, when a word must be typed), else the
 *  palette's field while it is open, else the panel the keys go to. */
export const focusTargetOf = (model: ConsoleModel): string =>
  model.dialog !== null ? (model.dialog.confirm === null ? "dialog" : "confirm") : (model.invoke ?? null) !== null ? "invoke"
    : model.palette !== null ? "palette" : focusOf(model, layoutOf(model))

const REFS = {
  list: OpenTui.ref("panel-list", "box"), detail: OpenTui.ref("panel-detail", "box"), agent: OpenTui.ref("panel-agent", "box"),
  dialog: OpenTui.ref("dialog", "box"), confirm: OpenTui.ref("confirm", "input"), palette: OpenTui.ref("palette", "input"),
  invoke: INVOKE_REF
} as const

/**
 * The keys the terminal binds for `model` (ticket 340): the core's table (src/core/keys.ts) for the terminal, under
 * Settings' remap. An open dialog traps the focus: its keys alone (its Enter left to the confirmation field's own
 * Enter where a word must be typed). Else the frame's keys, and, while the palette's field is closed, the frame's
 * own, the write keys and the host's (`q`, `Tab`, `y`). A view's own keys are bound by the view with the focus: the
 * list binds the write keys it has itself (ticket 200), for its marked or focused rows, so while it has the keys the
 * frame's rows for those keys step aside.
 */
export const tuiBindings = (model: ConsoleModel, keymap?: KeyMap) => {
  const options = { host: "terminal" as const, ...(keymap === undefined ? {} : { map: keymap }) }
  if (model.dialog !== null) return keyTable(model.dialog.confirm === null ? dialogKeys : dialogKeys.filter((k) => k.key !== "enter"), tuiKeys, options)
  // (ticket 461: Invoke binds its own keys; the frame keeps only Esc, which closes it)
  if ((model.invoke ?? null) !== null) return keyTable(dialogKeys.filter((k) => k.key === "escape"), tuiKeys, options)
  // (the keys the list binds, after the remap, which its own rows follow too)
  const listed = new Set<string>(listHasKeys(model) ? remapped(listKeys, keymap).map((k) => k.key) : [])
  const global = remapped([...chromeKeys.filter((k) => k.key !== "sidebar"), ...writeKeys, ...hostKeys], keymap)
    .filter((k) => !(k.message._tag === "PressedWrite" && listed.has(k.key)))
  return [
    ...keyTable(frameKeys, tuiKeys, options),
    ...(model.palette === null ? keyTable(global, tuiKeys, { host: "terminal" }) : [])
  ]
}

/** Whether the Actors list, or Overview in its place, has the keys: the panel with the focus shows it (the tail takes
 *  the list's place too, and binds no write key). Each binds the write keys a row of actors takes (ticket 200; 344). */
const listHasKeys = (model: ConsoleModel): boolean => {
  const shown = top(model)._tag
  return focusOf(model, layoutOf(model)) === "list" && (shown === "Overview" || (isFloor(model.stack[0]!) && shown !== "Events"))
}

/** The focused view's entry in the core's key table (src/core/copy.ts's `keys`). */
const entryOf = (model: ConsoleModel, focus: Panel): ReadonlyArray<readonly [string, string]> => {
  const screen = top(model)
  if (model.dialog !== null) return copy.tui.frame.dialogKeys(model.dialog.guard === null ? (model.dialog.buttons.find((b) => b.focused)?.label ?? "") : null)
  if (focus === "agent") return copy.tui.frame.agentKeys
  // (ticket 347: the guide's tabs, as the web's detail names them; `y` last, as the row drops its keys from the last
  //  and back must stay at 80 columns, decision 1230)
  if (focus === "detail") return [...detailHints(true).filter(([k]) => k !== "y"), ...detailHints(true).filter(([k]) => k === "y")]
  // (Overview's keys walk its stops, its types among them, which a connection always has)
  if (screen._tag === "Overview") return copy.tui.overview.keys
  // (ticket 475, decision 1230: only the keys that can happen on the screen as it is; Connect and Deploys point to the
  //  web here, so back is their only key)
  if (screen._tag === "Connect" || screen._tag === "Deploys") return copy.keys.back
  if (screen._tag === "Events") return offered<readonly [string, string]>(model.paused ? copy.keys.tailPaused : copy.keys.tail, shownOf(model, mountKeys.events(model.connection)))
  const floor = model.stack[0]!
  return offered(copy.tui.actors.keys, shownOf(model, mountKeys.list(floor._tag === "ActorsOfType" ? floor.type : undefined)), ON_LIST)
}

/** A bordered panel at its place, its border in focus's role while it has the keys. */
const panel = (h: OpenTui.H<any>, key: "list" | "detail" | "agent", rect: Rect | null, focused: boolean) =>
  h.box.key(key).ref(REFS[key]).prop("id", `panel-${key}`).prop("visible", rect !== null).style({
    flexDirection: "column", width: rect?.width ?? 0, height: rect?.height ?? 0, border: true,
    borderColor: focused ? ink("focus") : plain(), paddingLeft: 0
  })

/** `OpenTuiCommand.focus` on what `target` names: a panel's box, the dialog's, or a field. */
const focusOn = (target: string) =>
  target === "confirm" || target === "palette"
    ? OpenTuiCommand.focus(REFS[target], () => TuiMessage.FocusMoved())
    : OpenTuiCommand.focus(REFS[target as "list" | "detail" | "agent" | "dialog" | "invoke"], () => TuiMessage.FocusMoved())

/** The focus given to what now has it, when that changed: `OpenTuiCommand.focus` on its renderable. (Typed as the
 *  Model it sets, so the Command, which needs no service, adds no requirement to the component's type.) */
type Hosted = ConsoleModel & { readonly shown: string; readonly typed: string }
const refocus = ($: { readonly model: Hosted; readonly set: (model: Hosted) => any }, moved?: Hosted): Hosted => {
  const model = moved ?? $.model
  const target = focusTargetOf(model)
  const typed = model.dialog === null ? "" : model.typed
  if (target === model.shown) return typed === model.typed ? model : { ...model, typed }
  return $.set({ ...model, shown: target, typed: target === "confirm" && model.shown === "confirm" ? typed : target === "confirm" ? "" : typed })
    .run(focusOn(target))
}

/**
 * The command line (the bottom row, guide "The frame", TUI): the last message on the left, and on the right the
 * facts the web's status bar shows, from the same model (`statusBarOf`): the connection and what it serves, and the
 * last update. The message comes first; the facts take what is left, or step aside.
 */
const commandRow = (h: OpenTui.H<any>, note: string | null, bar: ReturnType<typeof statusBarOf>, width: number) => {
  const facts = terminalText(`${bar.connection} · ${bar.updated}`)
  const message = note === null ? "" : terminalText(cell(` ${note}`, width))
  const room = width - displayWidth(message) - 2
  const right = room >= displayWidth(facts) ? facts : ""
  return h.box.key("command").style({ flexDirection: "row", height: 1, width }).children(
    h.text.key("message").style({ fg: plain() }).children(message),
    h.text.key("facts").style({ fg: bar.stale ? ink("caution") : DIM() }).children(cell(right === "" ? "" : `${" ".repeat(Math.max(0, width - displayWidth(message) - displayWidth(right) - 1))}${right} `, Math.max(0, width - displayWidth(message)))))
}

/** The open dialog (ticket 340; its frame grows with #352): the core's dialog model in the dialog shell, the
 *  confirmation field where a word must be typed, its keys on its last row. */
const dialogView = (h: OpenTui.H<any>, model: ConsoleModel & { readonly typed: string }, width: number) => {
  const d = model.dialog!
  const w = Math.min(width - 4, 96)
  const shell = { title: d.title, rows: d.rows, actions: caps(copy.tui.frame.dialogKeys(d.guard === null ? (d.buttons.find((b) => b.focused)?.label ?? "") : null)) }
  const c = d.confirm === null ? null : confirmation(d.confirm.word, model.typed)
  return h.box.key("dialog-layer").style({ position: "absolute", top: 3, left: Math.max(0, Math.floor((width - w) / 2)), width: w, zIndex: 10 }).children(
    h.box.ref(REFS.dialog).prop("id", "dialog").style({ flexDirection: "column", width: w, backgroundColor: paper() }).children(dialogBox(h, "dialog-box", shell, w, [
      ...d.notes.map((n, i) => h.text.key(`note${i}`).style({ fg: DIM() }).children(cell(n, w - 4))),
      ...(d.guard === null ? [] : [h.text.key("guard").style({ fg: ink("caution") }).children(cell(terminalText(d.guard), w - 4))]),
      h.text.key("command").style({ fg: DIM() }).children(cell(`$ ${d.command}`, w - 4)),
      ...(c === null ? [] : [
        h.text.key("prompt").style({ fg: ink("caution") }).children(cell(c.prompt, w - 4)),
        h.box.key("field").style({ flexDirection: "row", height: 1 }).children(
          plainText(h, copy.palette.prompt),
          h.input.ref(REFS.confirm).style({ width: Math.max(4, w - 6), textColor: plain(), focusedTextColor: plain(), cursorColor: plain() }).value(model.typed).focused(true)
            .on("input", ({ value }: { readonly value: string }) => TuiMessage.TypedConfirm({ text: value }))
            .on("enter", ConsoleMessage.ConfirmedDialog({ typed: model.typed }))),
        h.text.key("matches").style({ fg: c.matches ? ink("ok") : DIM() }).children(cell(c.note, w - 4))
      ])
    ])))
}

export const TuiConsole = OpenTui.component(ConsoleLogic, { message: TuiMessage, model: TuiModel }).make({
  // (the focus starts on what has it: the stack's panel)
  init: ($) => {
    const target = focusTargetOf(initOf($.props))
    return $.set({ shown: target, typed: "" }).run(focusOn(target))
  },
  update: {
    RequestedQuit: ($) => $.run(OpenTuiCommand.quit()),
    // (`y` copies the printed command, escaped, and nothing else: OSC 52 never carries a raw byte of the data; #337)
    RequestedCopy: ($) => {
      const text = copiedCommand(top($.model), shownConnection($.props.connection))
      return text === undefined ? $.model : $.run(OpenTuiCommand.writeClipboardText(text, () => TuiMessage.Copied()))
    },
    Copied: ($) => $.model,
    FocusMoved: ($) => $.model,
    TypedConfirm: ($, { text }) => ({ ...$.model, typed: text }),
    // (ticket 345: "add as column" from the comparison: the path joins the list's view, and the list is shown again)
    AddedColumn: ($, { path }) => {
      const floor = $.model.stack[0]!
      const view = viewOfScreen(floor)
      const cols = view?.cols ?? []
      const withCol = cols.includes(path) ? $.model : reduce($.model, ConsoleMessage.ChangedListView({ view: { ...view, cols: [...cols, path] } }))
      const back = reduce({ ...withCol, note: null }, ConsoleMessage.RequestedBack())
      return refocus($, { ...$.model, ...back, note: copy.tui.compare.added(path) } as typeof $.model)
    },
    // (the palette's line: the saved views' words first, then the core's)
    SubmittedTerminalPalette: ($) => {
      const asked = paletteViews($.model, $.model.palette ?? "")
      if (asked === undefined) return refocus($, { ...$.model, ...reduce($.model, ConsoleMessage.SubmittedPalette()) } as typeof $.model)
      const closed = { ...$.model, palette: null }
      if (asked._tag === "Note") return refocus($, { ...closed, note: asked.note })
      if (asked._tag === "Open") return refocus($, { ...$.model, ...reduce(closed, ConsoleMessage.OpenedLink({ link: asked.link })) } as typeof $.model)
      const link = viewLink(asked.view)
      const target = focusTargetOf(closed)
      return $.set({ ...closed, shown: target }).run(focusOn(target)).run(Command.map(SaveView.make({ view: asked.view }), (r) =>
        r._tag === "FailedViews" ? TuiMessage.FailedSave({ message: r.message }) : TuiMessage.SavedFromPalette({ name: asked.view.name, link })))
    },
    SavedFromPalette: ($, { name, link }) => ({ ...$.model, note: copy.tui.views.saved(name, link) }),
    FailedSave: ($, { message }) => ({ ...$.model, note: copy.views.failed(message) }),
    // (`Tab` walks the panels shown, the agent's pane included, when no field has the keys: guide, The frame, TUI)
    RequestedNextPanel: ($) => {
      const frame = layoutOf($.model)
      return refocus($, reduce($.model, ConsoleMessage.Focused({ panel: nextPanel(frame, focusOf($.model, frame)) })) as typeof $.model)
    },
    // (each message that can move the focus gives it to what now has it: OpenTuiCommand.focus, ticket 340)
    Focused: ($) => refocus($), ToggledAgent: ($) => refocus($), RequestedBack: ($) => refocus($), OpenedActor: ($) => refocus($),
    RequestedPrevious: ($) => refocus($), RequestedView: ($) => refocus($), OpenedPalette: ($) => refocus($),
    SubmittedPalette: ($) => refocus($), Navigated: ($) => refocus($), PressedWrite: ($) => refocus($),
    RequestedWrite: ($) => refocus($), ConfirmedDialog: ($) => refocus($), Resized: ($) => refocus($), ToggledFull: ($) => refocus($)
  },
  subscriptions: ({ model, props }) => [
    OpenTuiSubscription.shortcuts(tuiBindings(model, props.keymap as KeyMap | undefined)),
    OpenTuiSubscription.onResize(({ width, height }) => ConsoleMessage.Resized({ width, height }))
  ],
  view: (h, model) => {
    const screen = top(model)
    const width = model.width
    if (width < 80 || model.height < 24) return h.box.children(plainText(h, cell(copy.tui.tooSmall, width)))
    const frame = layoutOf(model)
    const focus = focusOf(model, frame)
    // (a view's keys reach it only while no field and no dialog has them)
    const typing = model.palette !== null || model.dialog !== null || (model.invoke ?? null) !== null
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
    const told = (key: string) => ({ Shown: ({ _tag: _, ...shown }: Shown & { readonly _tag?: string }) => ConsoleMessage.Showed({ key, ...shown }) })
    const floor = model.stack[0]!
    const listed = floor._tag === "ActorsOfType" ? floor.type : undefined
    const info = h.props.connection
    const live = liveOf({ paused: model.paused, connection: h.reads.connection, now: model.now })
    const job = jobChip(model.jobs)
    // (the header's first row: the connection, the lock when writes are off, the live word, a job's progress; the
    // failing checks join with #277, the defect count with #250's status, the provider with #253's route and the version with #258)
    const facts = [
      { text: info === undefined ? model.connection : `${info.name} · ${info.url}`, role: "plain" as const },
      ...(info?.writes === false ? [{ text: copy.frame.writesOff, role: "caution" as const }] : []),
      { text: live.word, role: live.state === "live" ? "live" as const : live.state === "connecting" ? "plain" as const : "caution" as const },
      ...(job === undefined || job === null ? [] : [{ text: job.text, role: "live" as const }])
    ]
    // (the facts first, in order, each cut to what is left; the connection's status word takes the rest)
    let left = width - copy.product.length - 5
    const shown = facts.flatMap((f, i) => {
      const t = cell(f.text, Math.max(1, i === 0 ? Math.min(left, Math.floor(width / 2)) : left))
      if (i > 0 && displayWidth(t) < displayWidth(cell(f.text, 1000))) return []
      left -= displayWidth(t) + 3
      return [{ ...f, text: t }]
    })
    const status = cell(connectionWord(h.reads.connection), Math.max(1, left))
    const keys = headerKeyLine(headerKeys(entryOf(model, focus)), [copy.tui.frame.palette, copy.tui.frame.agent, copy.tui.quit], width)
    const list = frame.list ?? frame.body
    const rows = Math.max(3, list.height - 3)
    const detail = frame.detail
    return h.box.style({ flexDirection: "column", width, height: model.height }).children(
      h.box.key("header").style({ flexDirection: "row", height: 1 }).children(
        h.text.style({ fg: plain(), attributes: TextAttributes.BOLD }).children(`  ${copy.product}   `),
        ...shown.map((f, i) => h.text.key(`fact${i}`).style({ fg: ink(f.role) }).children(`${f.text}   `)),
        h.text.key("status").style({ fg: statusInk(h.reads.connection.state) }).children(terminalText(status))),
      keyLine(h, keys, width),
      plainText(h, cell(` ${crumbOf({ ...model, width: width - 2 })}`, width)),
      h.box.key("body").style({ flexDirection: frame.agent !== null && width >= SPLIT_COLUMNS ? "row" : "column", width, height: frame.body.height }).children(
        h.box.key("main").style({ flexDirection: "row", flexGrow: 1 }).children(
          panel(h, "list", frame.list, focus === "list").children(
            h.box.prop("visible", screen._tag !== "Events" && screen._tag !== "Overview" && screen._tag !== "Connect" && screen._tag !== "Deploys").style({ flexDirection: "column", flexGrow: 1 }).children(
              TuiActorList(h, { key: mountKeys.list(listed), props: {
                active: !typing && focus === "list" && screen._tag !== "Events" && screen._tag !== "Overview" && screen._tag !== "Connect" && screen._tag !== "Deploys",
                // (ticket 345: the panel's lines, the list's view from the stack's floor, which a link or a saved view sets)
                rows: Math.max(3, list.height - 2), width: list.width, ...(listed === undefined ? {} : { type: listed }),
                ...(viewOfScreen(floor) === undefined ? {} : { view: viewOfScreen(floor)! }),
                connection: model.connection, types: info?.types ?? model.info.types,
                ...(info?.provider === undefined ? {} : { provider: info.provider }),
                ...(h.props.keymap === undefined ? {} : { keymap: h.props.keymap }), tells: true },
                // (its comparison opens beside it, its view goes to the address, its write keys are the frame's writes, and
                //  what it shows goes to the key hints, ticket 475)
                onEmit: { ...onOpen, ...told(mountKeys.list(listed)),
                  Compared: ({ type, key, other }: { readonly type: string; readonly key: string; readonly other: string }) => ConsoleMessage.Compared({ type, key, other }),
                  ChangedView: ({ view }: { readonly view?: ListView | undefined }) => ConsoleMessage.ChangedListView(view === undefined ? {} : { view }),
                  RequestedWrite: ({ action, actors }: { readonly action: ListWriteAction; readonly actors: ReadonlyArray<ActorId> }) =>
                    ConsoleMessage.RequestedWrite({ action, n: actors.length, actors }) } })),
            ...(screen._tag === "Events"
              ? [TuiEventTail(h, { key: mountKeys.events(model.connection), props: { scope: {}, active: !typing && focus === "list", rows, width: list.width, tells: true },
                  onEmit: { ...onOpen, ...told(mountKeys.events(model.connection)), Paused: ({ paused }: { readonly paused: boolean }) => ConsoleMessage.ChangedPause({ paused }) } })]
              // (Connect in the terminal is #343's, over the same core Logic)
              : screen._tag === "Connect"
              ? [plainText(h, cell(` ${copy.tui.connectLater}`, list.width))]
              // (Deploys in the terminal is #369's, over the same core Logic, ticket 225)
              : screen._tag === "Deploys"
              ? [plainText(h, cell(` ${copy.tui.deploysLater}`, list.width))]
              : screen._tag === "Overview"
              ? [TuiOverview(h, { key: mountKeys.overview(model.connection), props: { connection: model.connection, url: model.info.url, types: model.info.types,
                  active: !typing && focus === "list", rows: Math.max(3, list.height - 2), width: inner(list.width),
                  ...(h.props.keymap === undefined ? {} : { keymap: h.props.keymap }) },
                  // (a type's row opens its list, a defect its actor, and the write keys on a defect are the frame's writes)
                  onEmit: { ...onOpen, Shown: () => undefined, OpenedType: ({ type }: { readonly type: string }) => ConsoleMessage.RequestedView({ view: "actors", type }),
                    RequestedWrite: ({ action, actors }: { readonly action: ListWriteAction; readonly actors: ReadonlyArray<ActorId> }) =>
                      ConsoleMessage.RequestedWrite({ action, n: actors.length, actors }) } })]
              : [])
          ),
          ...(screen._tag === "Actor" && detail !== null && screen.compare !== undefined
            ? [panel(h, "detail", detail, focus === "detail").children(
                // (two marked rows side by side, ticket 345: Enter on a differing path adds it to the list as a column)
                TuiCompare(h, { key: `compare:${screen.type}:${screen.key}:${screen.compare}`, props: { type: screen.type, key: screen.key, other: screen.compare,
                  active: !typing && focus === "detail", rows: Math.max(3, detail.height - 6), width: inner(detail.width) },
                  onEmit: { AddedColumn: ({ path }: { readonly path: string }) => TuiMessage.AddedColumn({ path }) } })
              )]
            : screen._tag === "Actor" && detail !== null
            ? [panel(h, "detail", detail, focus === "detail").children(
                TuiActorDetail(h, { key: `actor:${screen.type}:${screen.key}`,
                  props: { type: screen.type, key: screen.key, ...(screen.tab === undefined ? {} : { tab: screen.tab }), ...(screen.at === undefined ? {} : { at: screen.at }),
                    active: !typing && focus === "detail", rows: Math.max(3, detail.height - 6), width: detail.width, opensAtTrouble: true, url: info?.url ?? model.info.url,
                    ...((info ?? model.info).provider === undefined ? {} : { provider: (info ?? model.info).provider! }) },
                  // (ticket 347: the tab it shows names the link; Esc on the Golem ask goes back; its writes are the frame's keys)
                  onEmit: { ChangedTab: ({ tab }: { readonly tab: AnyTab }) => ConsoleMessage.ChangedTab({ tab }), Declined: () => ConsoleMessage.RequestedBack(),
                    RequestedWrite: () => undefined, OpenedTurn: () => undefined, OpenedActor: () => undefined, RequestedInterrupt: () => undefined, Shown: () => undefined } })
              )]
            : [])),
        panel(h, "agent", frame.agent, focus === "agent").children(...(frame.agent === null ? [] : [
          h.text.key("agent-title").style({ fg: plain(), attributes: TextAttributes.BOLD }).children(cell(` ${agentPanelOf().title}`, frame.agent.width - 2)),
          h.text.key("agent-note").style({ fg: DIM() }).children(cell(` ${agentPanelOf().note}`, frame.agent.width - 2))
        ]))),
      model.palette !== null
        ? h.box.key("command").style({ flexDirection: "row", height: 1 }).children(
          plainText(h, copy.palette.prompt),
          h.input.ref(REFS.palette).style({ width: width - 2, textColor: plain(), focusedTextColor: plain(), cursorColor: plain() }).value(model.palette ?? "").focused(true)
            .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))
            .on("enter", TuiMessage.SubmittedTerminalPalette()))
        : commandRow(h, model.note, statusBarOf({ connection: model.connection, state: h.reads.connection, writes: info?.writes !== false, jobs: model.jobs, live }), width),
      // (the dialog's elements carry no requirement: typed as a line so the shell's `any` helpers add none)
      ...(model.dialog === null ? [] : [dialogView(h, model, width) as unknown as ReturnType<typeof plainText>]),
      // (ticket 461: Invoke on existing actors, in the dialog shell; the actor's view as the detail read it)
      ...(model.invoke === undefined || model.invoke === null ? [] : [TuiInvoke(h, {
        key: `invoke:${model.invoke.type}:${model.invoke.keys.join(",")}`,
        props: { connection: info ?? model.info, target: model.invoke, readAt: h.reads.connection.at ?? null, now: model.now, width },
        onEmit: { Closed: () => ConsoleMessage.ClosedInvoke({}), Unserved: ({ note }: { readonly note: string }) => ConsoleMessage.ClosedInvoke({ note }) }
      }) as unknown as ReturnType<typeof plainText>])
    )
  }
})

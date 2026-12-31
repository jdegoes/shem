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
import { ActorDetailLogic } from "../core/actor-detail.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, type ConsoleModel, crumbOf, initOf, isFloor, type Panel, reduce, top } from "../core/console.ts"
import type { WriteAction as ListWriteAction } from "../core/actor-list.ts"
import { copiedCommand } from "../core/commands.ts"
import { copy } from "../core/copy.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { chromeKeys, detailKeys, dialogKeys, frameKeys, hostKeys, type KeyMap, keyTable, listKeys, remapped, stateKeys, tailKeys, writeKeys } from "../core/keys.ts"
import { agentPanelOf, jobChip, liveOf, statusBarOf } from "../core/frame.ts"
import { ACTOR_WANTS, columns, EVENT_WANTS } from "../core/layout.ts"
import { cell, cellLine, displayWidth, frameOf, headerKeyLine, headerKeys, nextPanel, panelsOf, type Rect, SPLIT_COLUMNS } from "./layout.ts"
import { connectionWord, detailScreen, listScreen, type Table, tailScreen } from "../core/screens.ts"
import { caps, confirmation } from "../core/components.ts"
import { terminalText } from "../core/tokens.ts"
import { paper, plain } from "./colour.ts"
import { capsLine, dialogBox } from "./components.ts"
import { tuiKeys } from "./keys.ts"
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

export const TuiActorList = OpenTui.component(ActorListLogic).make({
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(listKeys, tuiKeys, props.keymap === undefined ? {} : { map: props.keymap as KeyMap }))],
  view: (h, model) => {
    const s = listScreen(model, Date.now())
    const width = h.props.width
    // (the list's own note, a write key's on no row among them, leads its top line: ticket 340, every key says why)
    const note = model.note ?? null
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.style({ fg: note !== null || s.stale !== null ? ink("caution") : s.banner === null ? DIM() : LIVE() })
        .children(fitted(note !== null ? `${terminalText(note)}   ${s.count}` : s.stale !== null ? `${s.stale}   ${s.count}` : s.banner === null ? s.count : `${s.banner} (n)   ${s.count}`, inner(width))),
      ...(s.placeholder === null ? tableLines(h, s.table, ACTOR_WANTS, width) : [plainText(h, fitted(s.placeholder, inner(width)))])
    )
  }
})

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

export const TuiActorDetail = OpenTui.component(ActorDetailLogic).make({
  subscriptions: ({ props, model }) => [
    props.active && OpenTuiSubscription.shortcuts(keyTable(model.tab === "state" ? [...detailKeys, ...stateKeys] : detailKeys, tuiKeys))
  ],
  view: (h, model) => {
    const s = detailScreen(h.props, model, h.queries.detail)
    const width = inner(h.props.width)
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.style({ fg: plain(), attributes: TextAttributes.BOLD }).children(cell([s.title, ...s.facts.map(terminalText)].join("   "), width)),
      h.text.style({ fg: LIVE() }).children(fitted(s.tabs.map((t) => (t.selected ? `[${t.label}]` : ` ${t.label} `)).join("  "), width)),
      ...(model.tab === "events"
        ? [TuiEventTail(h, { key: "tail", props: { scope: { actor: h.props.type, key: h.props.key }, active: h.props.active, rows: h.props.rows, width: h.props.width } })]
        : s.placeholder !== null ? [plainText(h, fitted(s.placeholder, width))]
        : [h.text.style({ fg: DIM() }).children(fitted(s.caption ?? "", width)), ...s.lines.map((l, i) => h.text.key(`l${i}`).style({ fg: plain() }).children(cell(l, width)))])
    )
  }
})

const TuiMessage = UiSchema.TaggedEnum({ Copied: {}, FocusMoved: {}, TypedConfirm: { text: Schema.String } })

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
  model.dialog !== null ? (model.dialog.confirm === null ? "dialog" : "confirm") : model.palette !== null ? "palette" : focusOf(model, layoutOf(model))

const REFS = {
  list: OpenTui.ref("panel-list", "box"), detail: OpenTui.ref("panel-detail", "box"), agent: OpenTui.ref("panel-agent", "box"),
  dialog: OpenTui.ref("dialog", "box"), confirm: OpenTui.ref("confirm", "input"), palette: OpenTui.ref("palette", "input")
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
  if (focus === "detail") return [...copy.keys.detail, copy.components.copyKey]
  if (screen._tag === "Overview") return copy.tui.overview.keys
  return screen._tag === "Events" ? (model.paused ? copy.keys.tailPaused : copy.keys.tail) : copy.keys.list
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
    : OpenTuiCommand.focus(REFS[target as "list" | "detail" | "agent" | "dialog"], () => TuiMessage.FocusMoved())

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
    const typing = model.palette !== null || model.dialog !== null
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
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
            h.box.prop("visible", screen._tag !== "Events" && screen._tag !== "Overview" && screen._tag !== "Connect").style({ flexDirection: "column", flexGrow: 1 }).children(
              TuiActorList(h, { key: listed === undefined ? "actors" : `actors:${listed}`, props: { active: !typing && focus === "list" && screen._tag !== "Events" && screen._tag !== "Overview" && screen._tag !== "Connect", rows, width: list.width, ...(listed === undefined ? {} : { type: listed }),
                ...(h.props.keymap === undefined ? {} : { keymap: h.props.keymap }) },
                // (the Actors screen's comparison and views are the web's until #345; its write keys are the frame's
                // writes, ticket 340, as on the web)
                onEmit: { ...onOpen, Compared: () => undefined, ChangedView: () => undefined,
                  RequestedWrite: ({ action, actors }: { readonly action: ListWriteAction; readonly actors: ReadonlyArray<unknown> }) =>
                    ConsoleMessage.RequestedWrite({ action, n: actors.length }) } })),
            ...(screen._tag === "Events"
              ? [TuiEventTail(h, { key: "events", props: { scope: {}, active: !typing && focus === "list", rows, width: list.width },
                  onEmit: { ...onOpen, Paused: ({ paused }: { readonly paused: boolean }) => ConsoleMessage.ChangedPause({ paused }) } })]
              // (Connect in the terminal is #343's, over the same core Logic)
              : screen._tag === "Connect"
              ? [plainText(h, cell(` ${copy.tui.connectLater}`, list.width))]
              : screen._tag === "Overview"
              ? [TuiOverview(h, { key: `overview:${model.connection}`, props: { connection: model.connection, url: model.info.url, types: model.info.types,
                  active: !typing && focus === "list", rows: Math.max(3, list.height - 2), width: inner(list.width),
                  ...(h.props.keymap === undefined ? {} : { keymap: h.props.keymap }) },
                  // (a type's row opens its list, a defect its actor, and the write keys on a defect are the frame's writes)
                  onEmit: { ...onOpen, OpenedType: ({ type }: { readonly type: string }) => ConsoleMessage.RequestedView({ view: "actors", type }),
                    RequestedWrite: ({ action, actors }: { readonly action: ListWriteAction; readonly actors: ReadonlyArray<unknown> }) =>
                      ConsoleMessage.RequestedWrite({ action, n: actors.length }) } })]
              : [])
          ),
          ...(screen._tag === "Actor" && detail !== null
            ? [panel(h, "detail", detail, focus === "detail").children(
                TuiActorDetail(h, { key: `actor:${screen.type}:${screen.key}`, props: { type: screen.type, key: screen.key, tab: screen.tab, active: !typing && focus === "detail", rows: Math.max(3, detail.height - 4), width: detail.width } })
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
            .on("enter", ConsoleMessage.SubmittedPalette()))
        : commandRow(h, model.note, statusBarOf({ connection: model.connection, state: h.reads.connection, writes: info?.writes !== false, jobs: model.jobs, live }), width),
      // (the dialog's elements carry no requirement: typed as a line so the shell's `any` helpers add none)
      ...(model.dialog === null ? [] : [dialogView(h, model, width) as unknown as ReturnType<typeof plainText>])
    )
  }
})

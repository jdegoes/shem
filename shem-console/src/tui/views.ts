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
import { UiSchema } from "effect/ui"
import { ActorDetailLogic } from "../core/actor-detail.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, type ConsoleModel, crumbOf, type Panel, reduce, top } from "../core/console.ts"
import { copiedCommand } from "../core/commands.ts"
import { copy } from "../core/copy.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { chromeKeys, detailKeys, frameKeys, keyTable, listKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { agentPanelOf, jobChip, liveOf } from "../core/frame.ts"
import { ACTOR_WANTS, columns, EVENT_WANTS } from "../core/layout.ts"
import { cell, cellLine, displayWidth, frameOf, headerKeyLine, headerKeys, nextPanel, panelsOf, type Rect, SPLIT_COLUMNS } from "./layout.ts"
import { connectionWord, detailScreen, listScreen, type Table, tailScreen } from "../core/screens.ts"
import { caps } from "../core/components.ts"
import { terminalText } from "../core/tokens.ts"
import { plain } from "./colour.ts"
import { capsLine } from "./components.ts"
import { tuiKeys } from "./keys.ts"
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
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(listKeys, tuiKeys))],
  view: (h, model) => {
    const s = listScreen(model, Date.now())
    const width = h.props.width
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.style({ fg: s.stale !== null ? ink("caution") : s.banner === null ? DIM() : LIVE() })
        .children(fitted(s.stale !== null ? `${s.stale}   ${s.count}` : s.banner === null ? s.count : `${s.banner} (n)   ${s.count}`, inner(width))),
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

const TuiMessage = UiSchema.TaggedEnum({ PressedQuit: {}, PressedCopy: {}, Copied: {}, PressedTab: {} })

/** The connection the frame shows, for the printed command (`y`): a local one when none is given. */
const shownConnection = (connection: ConnectionInfo | undefined) => connection ?? { url: "http://127.0.0.1", types: [] }

/** The frame's layout for a model (src/tui/layout.ts's `frameOf`): a detail is shown while an actor is open. */
const layoutOf = (model: ConsoleModel) =>
  frameOf({ width: model.width, height: model.height, detail: top(model)._tag === "Actor", agent: model.agent, full: model.full, pane: model.pane })

/** The panel the keys go to: the model's, when it is shown; else the stack's own (the detail, or the list). */
const focusOf = (model: ConsoleModel, frame: ReturnType<typeof frameOf>): Panel =>
  panelsOf(frame).includes(model.focus) ? model.focus : frame.detail !== null ? "detail" : "list"

/** The focused view's entry in the core's key table (src/core/copy.ts's `keys`). */
const entryOf = (model: ConsoleModel, focus: Panel): ReadonlyArray<readonly [string, string]> => {
  const screen = top(model)
  if (focus === "agent") return copy.tui.frame.agentKeys
  if (focus === "detail") return [...copy.keys.detail, copy.components.copyKey]
  // (Overview draws only its pending line here, #344: no key of its own, so none of the hidden list's)
  if (screen._tag === "Overview") return []
  return screen._tag === "Events" ? (model.paused ? copy.keys.tailPaused : copy.keys.tail) : copy.keys.list
}

/** A bordered panel at its place, its border in focus's role while it has the keys. */
const panel = (h: OpenTui.H<any>, key: string, rect: Rect | null, focused: boolean) =>
  h.box.key(key).prop("id", `panel-${key}`).prop("visible", rect !== null).style({
    flexDirection: "column", width: rect?.width ?? 0, height: rect?.height ?? 0, border: true,
    borderColor: focused ? ink("focus") : plain(), paddingLeft: 0
  })

export const TuiConsole = OpenTui.component(ConsoleLogic, { message: TuiMessage }).make({
  update: {
    PressedQuit: ($) => $.run(OpenTuiCommand.quit()),
    // (`y` copies the printed command, escaped, and nothing else: OSC 52 never carries a raw byte of the data; #337)
    PressedCopy: ($) => {
      const text = copiedCommand(top($.model), shownConnection($.props.connection))
      return text === undefined ? $.model : $.run(OpenTuiCommand.writeClipboardText(text, () => TuiMessage.Copied()))
    },
    Copied: ($) => $.model,
    // (`Tab` walks the panels shown, the agent's pane included, when no field has the keys: guide, The frame, TUI)
    PressedTab: ($) => {
      const frame = layoutOf($.model)
      return reduce($.model, ConsoleMessage.Focused({ panel: nextPanel(frame, focusOf($.model, frame)) }))
    }
  },
  subscriptions: ({ model }) => [
    OpenTuiSubscription.shortcuts([
      ...keyTable(frameKeys, tuiKeys),
      ...(model.palette === null ? [
        ...keyTable(chromeKeys.filter((k) => k.key !== "sidebar"), tuiKeys),
        { key: tuiKeys.q.key, shift: false, message: TuiMessage.PressedQuit() },
        ...keyTable([{ key: "tab", message: TuiMessage.PressedTab() }], tuiKeys),
        ...(top(model)._tag === "Actor" ? keyTable([{ key: "y", message: TuiMessage.PressedCopy() }], tuiKeys) : [])
      ] : [])
    ]),
    OpenTuiSubscription.onResize(({ width, height }) => ConsoleMessage.Resized({ width, height }))
  ],
  view: (h, model) => {
    const screen = top(model)
    const width = model.width
    if (width < 80 || model.height < 24) return h.box.children(plainText(h, cell(copy.tui.tooSmall, width)))
    const frame = layoutOf(model)
    const focus = focusOf(model, frame)
    const typing = model.palette !== null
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
            h.box.prop("visible", screen._tag !== "Events" && screen._tag !== "Overview").style({ flexDirection: "column", flexGrow: 1 }).children(
              TuiActorList(h, { key: listed === undefined ? "actors" : `actors:${listed}`, props: { active: !typing && focus === "list" && screen._tag !== "Events" && screen._tag !== "Overview", rows, width: list.width, ...(listed === undefined ? {} : { type: listed }) },
                // (the Actors screen's own events, marks and views, are the web's until #345)
                onEmit: { ...onOpen, Compared: () => undefined, ChangedView: () => undefined, RequestedWrite: () => undefined } })),
            ...(screen._tag === "Events"
              ? [TuiEventTail(h, { key: "events", props: { scope: {}, active: !typing && focus === "list", rows, width: list.width },
                  onEmit: { ...onOpen, Paused: ({ paused }: { readonly paused: boolean }) => ConsoleMessage.ChangedPause({ paused }) } })]
              : screen._tag === "Overview"
              ? [plainText(h, fitted(` ${copy.tui.overviewPending}`, list.width - 2))]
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
      typing
        ? h.box.key("command").style({ flexDirection: "row", height: 1 }).children(
          plainText(h, copy.palette.prompt),
          h.input.style({ width: width - 2, textColor: plain(), focusedTextColor: plain(), cursorColor: plain() }).value(model.palette ?? "").focused(true)
            .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))
            .on("enter", ConsoleMessage.SubmittedPalette()))
        : h.text.key("command").style({ fg: DIM() }).children(fitted(model.note ?? "", width))
    )
  }
})

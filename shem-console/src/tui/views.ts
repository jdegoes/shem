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
import { ConsoleLogic, ConsoleMessage, crumbOf, top } from "../core/console.ts"
import { copiedCommand } from "../core/commands.ts"
import { copy } from "../core/copy.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { detailKeys, frameKeys, keyTable, listKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { ACTOR_WANTS, columns, EVENT_WANTS } from "../core/layout.ts"
import { cell, cellLine } from "./layout.ts"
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
    return h.box.prop("visible", h.props.active).style({ flexDirection: "column", flexGrow: 1 }).children(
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

const TuiMessage = UiSchema.TaggedEnum({ PressedQuit: {}, PressedCopy: {}, Copied: {} })

/** The connection the frame shows, for the printed command (`y`): a local one when none is given. */
const shownConnection = (connection: ConnectionInfo | undefined) => connection ?? { url: "http://127.0.0.1", types: [] }

export const TuiConsole = OpenTui.component(ConsoleLogic, { message: TuiMessage }).make({
  update: {
    PressedQuit: ($) => $.run(OpenTuiCommand.quit()),
    // (`y` copies the printed command, escaped, and nothing else: OSC 52 never carries a raw byte of the data; #337)
    PressedCopy: ($) => {
      const text = copiedCommand(top($.model), shownConnection($.props.connection))
      return text === undefined ? $.model : $.run(OpenTuiCommand.writeClipboardText(text, () => TuiMessage.Copied()))
    },
    Copied: ($) => $.model
  },
  subscriptions: ({ model }) => [
    OpenTuiSubscription.shortcuts([
      ...keyTable(frameKeys, tuiKeys),
      ...(model.palette === null ? [{ key: tuiKeys.q.key, shift: false, message: TuiMessage.PressedQuit() }] : []),
      ...(model.palette === null && top(model)._tag === "Actor" ? keyTable([{ key: "y", message: TuiMessage.PressedCopy() }], tuiKeys) : [])
    ]),
    OpenTuiSubscription.onResize(({ width, height }) => ConsoleMessage.Resized({ width, height }))
  ],
  view: (h, model) => {
    const screen = top(model)
    const rows = Math.max(3, model.height - 8)
    const width = model.width
    if (width < 80 || model.height < 24) return h.box.children(plainText(h, cell(copy.tui.tooSmall, width)))
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
    const floor = model.stack[0]!
    const listed = floor._tag === "ActorsOfType" ? floor.type : undefined
    const keys = screen._tag === "Actors" || screen._tag === "ActorsOfType" ? copy.keys.list : screen._tag === "Actor" ? [...copy.keys.detail, copy.components.copyKey] : copy.keys.tail
    return h.box.style({ flexDirection: "column", width, height: model.height }).children(
      h.box.style({ flexDirection: "row", height: 1 }).children(
        h.text.style({ fg: plain(), attributes: TextAttributes.BOLD }).children(`  ${copy.product}   `),
        h.text.style({ fg: statusInk(h.reads.connection.state) })
          .children(fitted(connectionWord(h.reads.connection), width - copy.product.length - 5 - (h.props.connection?.writes === false ? copy.tui.writesOff.length + 3 : 0))),
        ...(h.props.connection?.writes === false ? [h.text.style({ fg: ink("caution") }).children(`   ${copy.tui.writesOff}`)] : [])),
      keyLine(h, [...keys, copy.tui.quit], width),
      plainText(h, cell(` ${crumbOf({ ...model, width: width - 2 })}`, width)),
      h.box.style({ flexDirection: "column", flexGrow: 1, border: true, borderColor: plain(), paddingLeft: 0 }).children(
        TuiActorList(h, { key: listed === undefined ? "actors" : `actors:${listed}`, props: { active: (screen._tag === "Actors" || screen._tag === "ActorsOfType") && model.palette === null, rows, width, ...(listed === undefined ? {} : { type: listed }) }, onEmit: onOpen }),
        ...(screen._tag === "Actor"
          ? [TuiActorDetail(h, { key: `actor:${screen.type}:${screen.key}`, props: { type: screen.type, key: screen.key, tab: screen.tab, active: model.palette === null, rows: rows - 2, width } })]
          : screen._tag === "Events"
          ? [TuiEventTail(h, { key: "events", props: { scope: {}, active: model.palette === null, rows, width },
              onEmit: { ...onOpen, Paused: ({ paused }: { readonly paused: boolean }) => ConsoleMessage.ChangedPause({ paused }) } })]
          : [])
      ),
      model.palette === null
        ? h.text.style({ fg: DIM() }).children(fitted(model.note ?? copy.tui.paletteHint, width))
        : h.box.style({ flexDirection: "row", height: 1 }).children(
          plainText(h, copy.palette.prompt),
          h.input.style({ width: width - 2, textColor: plain(), focusedTextColor: plain(), cursorColor: plain() }).value(model.palette).focused(true)
            .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))
            .on("enter", ConsoleMessage.SubmittedPalette()))
    )
  }
})

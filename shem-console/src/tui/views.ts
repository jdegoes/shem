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
import { RGBA, TextAttributes } from "@opentui/core"
import { UiSchema } from "effect/ui"
import { ActorDetailLogic } from "../core/actor-detail.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, crumbOf, top } from "../core/console.ts"
import { copy } from "../core/copy.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { detailKeys, frameKeys, type HostKeys, keyTable, listKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { ACTOR_WANTS, columns, EVENT_WANTS, fit, keyBar, line } from "../core/layout.ts"
import { connectionWord, detailScreen, listScreen, type Table, tailScreen } from "../core/screens.ts"
import { keyCap, statuses, terminalIndex, terminalText, type Tone } from "../core/tokens.ts"
import { focus, plain, tone } from "./colour.ts"

/** The terminal's names for the core's keys (OpenTUI's key names). */
export const tuiKeys: HostKeys = {
  down: { key: "down" }, up: { key: "up" }, j: { key: "j", shift: false }, k: { key: "k", shift: false },
  g: { key: "g", shift: false }, G: { key: "g", shift: true }, enter: { key: "return" }, escape: { key: "escape" },
  "1": { key: "1" }, "2": { key: "2" }, p: { key: "p", shift: false }, n: { key: "n", shift: false },
  R: { key: "r", shift: true }, ":": { key: ":" }, q: { key: "q", shift: false }, tab: { key: "tab" },
  o: { key: "o", shift: false }, a: { key: "a", shift: false }, sidebar: { key: "\\", ctrl: true }
}

/** A tone as the terminal draws it: its palette index, so the user's theme applies (guide, The frame). */
export const toneColour: { readonly [T in Tone]: RGBA } = {
  clay: RGBA.fromIndex(terminalIndex.clay), sage: RGBA.fromIndex(terminalIndex.sage), rose: RGBA.fromIndex(terminalIndex.rose),
  gold: RGBA.fromIndex(terminalIndex.gold), muted: RGBA.fromIndex(terminalIndex.muted)
}
// (each colour through the mode, src/tui/colour.ts: `toneColour` is the 256-colour palette itself)
const CLAY = () => tone("clay"), DIM = () => tone("muted")
/** Copy fitted to the width, in the terminal's glyphs. */
const fitted = (text: string, width: number) => terminalText(fit(text, width))
/** A line in the terminal's own foreground (src/tui/colour.ts, `plain`: never OpenTUI's default white; ticket 394). */
const plainText = (h: OpenTui.H<any>, text: string) => h.text.style({ fg: plain() }).children(text)

/**
 * A row of key hints in the kit's terminal form (the tokens' key cap): each key bold, its label muted, as many as fit
 * (the same pairs `keyBar` keeps).
 */
const keyLine = (h: OpenTui.H<any>, keys: ReadonlyArray<readonly [string, string]>, width: number) => {
  const joined = (ks: ReadonlyArray<readonly [string, string]>) => ks.map(([k, label]) => `${k} ${label}`).join("   ")
  let n = 0
  while (n < keys.length && keyBar(keys.slice(0, n + 1), width - 2) === joined(keys.slice(0, n + 1))) n++
  const shown = keys.slice(0, n)
  return h.text.style({ fg: plain() }).children(" ", ...shown.flatMap(([k, label], i) => [
    i === 0 ? "" : "   ",
    h.span.style({ attributes: keyCap.terminal.bold ? TextAttributes.BOLD : TextAttributes.NONE }).children(k),
    h.span.style({ fg: tone(keyCap.terminal.label) }).children(` ${label}`)
  ]))
}

/** The body's width: the frame's less its border. */
const inner = (width: number) => Math.max(10, width - 2)

const tableLines = (h: OpenTui.H<any>, t: Table, wants: ReadonlyArray<number>, width: number) => {
  const widths = columns(wants, inner(width) - 2)
  return [
    h.text.style({ fg: DIM() }).children(`  ${line(t.columns, widths)}`),
    ...t.rows.map((r) =>
      h.text.key(r.id).style({
        fg: r.selected ? focus().fg : r.tone === null ? plain() : tone(statuses[r.tone].tone),
        attributes: r.selected ? focus().attributes : TextAttributes.NONE
      }).children(`${r.selected ? "▸ " : "  "}${line(r.tone === null ? r.cells : r.cells.map((c, i) => (i === r.cells.length - 1 ? terminalText(c) : c)), widths)}`))
  ]
}

export const TuiActorList = OpenTui.component(ActorListLogic).make({
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(listKeys, tuiKeys))],
  view: (h, model) => {
    const s = listScreen(model, Date.now())
    const width = h.props.width
    return h.box.prop("visible", h.props.active).style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.style({ fg: s.banner === null ? DIM() : CLAY() }).children(fitted(s.banner === null ? s.count : `${s.banner} (n)   ${s.count}`, inner(width))),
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
      h.text.style({ fg: tone(statuses[model.paused ? "tailPaused" : "live"].tone) })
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
      h.text.style({ fg: plain(), attributes: TextAttributes.BOLD }).children(fit([s.title, ...s.facts.map(terminalText)].join("   "), width)),
      h.text.style({ fg: CLAY() }).children(fitted(s.tabs.map((t) => (t.selected ? `[${t.label}]` : ` ${t.label} `)).join("  "), width)),
      ...(model.tab === "events"
        ? [TuiEventTail(h, { key: "tail", props: { scope: { actor: h.props.type, key: h.props.key }, active: h.props.active, rows: h.props.rows, width: h.props.width } })]
        : s.placeholder !== null ? [plainText(h, fitted(s.placeholder, width))]
        : [h.text.style({ fg: DIM() }).children(fitted(s.caption ?? "", width)), ...s.lines.map((l, i) => h.text.key(`l${i}`).style({ fg: plain() }).children(fit(l, width)))])
    )
  }
})

const TuiMessage = UiSchema.TaggedEnum({ PressedQuit: {} })

export const TuiConsole = OpenTui.component(ConsoleLogic, { message: TuiMessage }).make({
  update: { PressedQuit: ($) => $.run(OpenTuiCommand.quit()) },
  subscriptions: ({ model }) => [
    OpenTuiSubscription.shortcuts([
      ...keyTable(frameKeys, tuiKeys),
      ...(model.palette === null ? [{ key: tuiKeys.q.key, shift: false, message: TuiMessage.PressedQuit() }] : [])
    ]),
    OpenTuiSubscription.onResize(({ width, height }) => ConsoleMessage.Resized({ width, height }))
  ],
  view: (h, model) => {
    const screen = top(model)
    const rows = Math.max(3, model.height - 8)
    const width = model.width
    if (width < 80 || model.height < 24) return h.box.children(plainText(h, fit(copy.tui.tooSmall, width)))
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
    const floor = model.stack[0]!
    const listed = floor._tag === "ActorsOfType" ? floor.type : undefined
    const keys = screen._tag === "Actors" || screen._tag === "ActorsOfType" ? copy.keys.list : screen._tag === "Actor" ? copy.keys.detail : copy.keys.tail
    return h.box.style({ flexDirection: "column", width, height: model.height }).children(
      h.box.style({ flexDirection: "row", height: 1 }).children(
        h.text.style({ fg: plain(), attributes: TextAttributes.BOLD }).children(`  ${copy.product}   `),
        h.text.style({ fg: tone(statuses[h.reads.connection.state].tone) })
          .children(fitted(connectionWord(h.reads.connection), width - copy.product.length - 5))),
      keyLine(h, [...keys, copy.tui.quit], width),
      plainText(h, fit(` ${crumbOf({ ...model, width: width - 2 })}`, width)),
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

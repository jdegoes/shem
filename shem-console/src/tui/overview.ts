/**
 * The terminal's Overview (C4, ticket 344): #198's core Overview (src/core/overview.ts) drawn as one scrolling view in
 * the list's panel, at 80×24 and wider. Its cards come from the core's `overviewScreen`, each saying alone what it
 * lacks: the headline, the empty case with the call that makes an actor, By type, Status, Checks firing, Recent
 * defects, Version and, on loopback, Restart.
 *
 * Its focus stops are its rows, in order: each type (`Enter` opens that type's list), each recent defect (`Enter`
 * opens its actor; the write keys act on it, as on a list's row), and Restart (`Enter` asks, `Enter` again restarts,
 * `j`/`k` away cancels). `j`/`k` walk them and the view scrolls to keep the stop shown; while more is below, a cue row
 * says so, and no card's heading is left at the foot without its content (ticket 426). A check card's query line
 * joins the stops with its card, when the checks engine serves cards (#277).
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { WriteAction as ListWriteAction } from "../core/actor-list.ts"
import { copy } from "../core/copy.ts"
import { countWord } from "../core/frame.ts"
import { type Key, type KeyMap, keyTable, overviewKeys, type Row, writeKeys } from "../core/keys.ts"
import { OverviewEvents, OverviewLogic, OverviewMessage, type OverviewModel, overviewScreen, reduce, restartableOf } from "../core/overview.ts"
import type { Tone } from "../core/tokens.ts"
import { terminalText } from "../core/tokens.ts"
import { plain } from "./colour.ts"
import { tuiKeys } from "./keys.ts"
import { cell, displayWidth } from "./layout.ts"
import { cursor, ink, type Role, roleOfTone } from "./theme.ts"

/** A focus stop: a type's row, a recent defect's (by its index), or Restart. */
export type Stop = { readonly kind: "type"; readonly type: string } | { readonly kind: "defect"; readonly index: number } | { readonly kind: "restart" }

/** Overview's stops for its model and props, in the order `j` walks them. */
export const stopsOf = (model: OverviewModel, props: { readonly connection: string; readonly url: string; readonly types: ReadonlyArray<string> }): ReadonlyArray<Stop> => [
  ...props.types.map((type) => ({ kind: "type" as const, type })),
  // (defects heard on another connection are never this one's: overviewScreen shows none of them)
  ...(model.connection === props.connection ? model.defects.map((_, index) => ({ kind: "defect" as const, index })) : []),
  ...(restartableOf(props.url) ? [{ kind: "restart" as const }] : [])
]

/** The write keys a recent defect takes: the core table's (src/core/keys.ts) that a row of actors has (ticket 200). */
export const defectWriteKeys: ReadonlyArray<{ readonly key: Key; readonly action: ListWriteAction }> = writeKeys.flatMap((r) =>
  r.message._tag === "PressedWrite" && (ListWriteAction.literals as ReadonlyArray<string>).includes(r.message.action)
    ? [{ key: r.key, action: r.message.action as ListWriteAction }]
    : [])

const TuiOverviewMessage = UiSchema.TaggedEnum({
  /** `j`/`k`: the next or previous stop. */
  Stepped: { by: Schema.Number },
  /** A write key: on the defect with the focus, else on none. */
  PressedWrite: { action: ListWriteAction }
})
type TuiOverviewMessage = typeof TuiOverviewMessage.Type

const clamp = (n: number, length: number) => Math.max(0, Math.min(length - 1, n))

/** Overview's keys for the stop with the focus: `j`/`k` walk the stops, `Enter` acts on the stop, `R` reads again,
 *  and on a defect the write keys; all under Settings' remap. */
export const overviewBindings = (model: OverviewModel, props: Parameters<typeof stopsOf>[1] & { readonly keymap?: KeyMap | undefined }) => {
  const stops = stopsOf(model, props)
  const stop = stops.length === 0 ? undefined : stops[clamp(model.stop ?? 0, stops.length)]
  const enter = stop === undefined ? null
    : stop.kind === "type" ? OverviewMessage.RequestedType({ type: stop.type })
    : stop.kind === "defect" ? OverviewMessage.RequestedOpen()
    : model.restart.state === "confirm" ? OverviewMessage.ConfirmedRestart() : model.restart.state === "running" ? null : OverviewMessage.RequestedRestart()
  const rows: Array<Row<OverviewMessage | TuiOverviewMessage>> = [
    ...overviewKeys.filter((r) => r.message._tag === "RequestedRefresh"),
    { key: "down", message: TuiOverviewMessage.Stepped({ by: 1 }) }, { key: "j", message: TuiOverviewMessage.Stepped({ by: 1 }) },
    { key: "up", message: TuiOverviewMessage.Stepped({ by: -1 }) }, { key: "k", message: TuiOverviewMessage.Stepped({ by: -1 }) },
    ...(enter === null ? [] : [{ key: "enter" as const, message: enter }]),
    ...defectWriteKeys.map((r) => ({ key: r.key, message: TuiOverviewMessage.PressedWrite({ action: r.action }) }))
  ]
  return keyTable(rows, tuiKeys, props.keymap === undefined ? { host: "terminal" } : { host: "terminal", map: props.keymap })
}

/** A line of the view: its text, its role, whether it is the stop with the focus, and whether it is a heading. */
export interface Line { readonly key: string; readonly text: string; readonly role: Role; readonly selected?: boolean; readonly bold?: boolean }

/** `text` in lines of at most `width` columns, broken at spaces. */
const wrapped = (text: string, width: number): ReadonlyArray<string> => {
  const out: Array<string> = []
  let line = ""
  for (const word of text.split(" ")) {
    const next = line === "" ? word : `${line} ${word}`
    if (displayWidth(next) <= width || line === "") line = next
    else { out.push(line); line = word }
  }
  if (line !== "") out.push(line)
  return out.map((l) => cell(l, width))
}

/**
 * The view's lines, top to bottom, and the line of each stop (`stopsOf`'s order). Every value is the core screen's
 * (`overviewScreen`), escaped and in the terminal's glyphs; the type rows come from the connection's types, each
 * count the frame's word for it ("…" loading, "—" not known).
 */
export const overviewLines = (input: Parameters<typeof overviewScreen>[0] & { readonly stop: number; readonly width: number }): { readonly lines: ReadonlyArray<Line>; readonly stopLines: ReadonlyArray<number> } => {
  const s = overviewScreen(input)
  const w = Math.max(10, input.width)
  const stops = stopsOf(input.model, input.props)
  const focused = stops.length === 0 ? -1 : clamp(input.stop, stops.length)
  const lines: Array<Line> = []
  const stopLines: Array<number> = []
  const add = (l: Line) => { lines.push({ ...l, text: terminalText(l.text) }) }
  const note = (key: string, text: string | null, tone: Tone | null) => {
    // (a column short of the edge: a line that fills it reads as a word cut there, the fit rule)
    if (text !== null) wrapped(text, w - 3).forEach((t, i) => add({ key: `${key}-note${i}`, text: `  ${t}`, role: tone === null ? "dim" : roleOfTone(tone) }))
  }
  const title = (key: string, text: string) => { add({ key: `${key}-gap`, text: "", role: "plain" }); add({ key: `${key}-title`, text: cell(` ─ ${text} ${"─".repeat(Math.max(0, w - displayWidth(text) - 6))}`, w), role: "plain", bold: true }) }
  const stopLine = (key: string, text: string, role: Role) => {
    const i = stopLines.length
    stopLines.push(lines.length)
    const selected = i === focused
    add({ key, text: `${selected ? "▸ " : "  "}${cell(text, w - 3)}`, role, selected })
  }
  add({ key: "headline", text: ` ${cell(s.headline, w - 2)}`, role: "plain", bold: true })
  if (s.empty !== null) wrapped(s.empty, w - 3).forEach((t, i) => add({ key: `empty${i}`, text: `  ${t}`, role: "caution" }))
  // (By type: a row per type, its count the frame's word; the card's note says why a count is not shown)
  title("types", s.types.title)
  note("types", s.types.note, s.types.tone)
  const byType = new Map(s.types.rows.map((r) => [r.type, r.count]))
  const typeWidth = Math.min(24, Math.max(4, ...input.props.types.map((t) => displayWidth(t))) + 2)
  for (const type of input.props.types) {
    const count = byType.get(type) ?? countWord(input.counts === "loading" || input.model.connection !== input.props.connection ? "loading" : "failed", type)
    stopLine(`type-${type}`, `${cell(type, typeWidth, true)} ${count}`, "plain")
  }
  for (const c of [s.status, s.checks]) { title(c.id, c.title); note(c.id, c.note, c.tone) }
  title("defects", s.defects.title)
  note("defects", s.defects.note, s.defects.tone)
  if (s.defects.rows.length > 0) {
    add({ key: "defects-columns", text: `  ${s.defects.columns.join("   ")}`, role: "dim" })
    s.defects.rows.forEach((r, i) => stopLine(`defect-${i}`, `${r.time}  ${r.actor} ${r.key}  ${r.method}  ${r.end}`, "defect"))
  }
  title(s.version.id, s.version.title)
  note(s.version.id, s.version.note, s.version.tone)
  if (s.restart !== null) {
    title("restart", s.restart.title)
    note("restart", s.restart.note, s.restart.tone)
    add({ key: "restart-command", text: `  $ ${cell(s.restart.command, w - 5)}`, role: "dim" })
    stopLine("restart-key", s.restart.state === "confirm" ? copy.tui.overview.restartConfirmKey : copy.tui.overview.restartKey, s.restart.state === "confirm" ? "caution" : "plain")
  }
  return { lines, stopLines }
}

/** A heading's lines: a card's title and the gap above it. */
const headingLine = (l: Line) => l.key.endsWith("-title") || l.key.endsWith("-gap")

/**
 * The lines shown in `rows` (ticket 426): those from `from` to `to`, with line `at` (the stop with the focus) among
 * them, and `below` when more of the view follows, said by a cue row under them. The headline shows while the stop
 * fits under it; on the last stop the view shows its end when the stop fits there, so every card can be reached. No
 * window ends on a heading: its content would be cut off below it, so the heading goes below the cue too.
 */
export const windowOf = (lines: ReadonlyArray<Line>, at: number, rows: number, last: boolean): { readonly from: number; readonly to: number; readonly below: boolean } => {
  const total = lines.length
  const tail = Math.max(0, total - rows)
  if (total <= rows || (last && at >= tail)) return { from: tail, to: total, below: false }
  // (a row for the cue; the stop's line keeps one line after it shown, as a list keeps the next row)
  const room = Math.max(1, rows - 1)
  const from = at < 0 || at < room - 1 ? 0 : at - room + 2
  if (from >= tail) return { from: tail, to: total, below: false }
  let to = from + room
  while (to - 1 > from && to - 1 !== at && headingLine(lines[to - 1]!)) to--
  return { from, to, below: true }
}

/** The stop with the focus, by its index in `stopsOf`, and that stop. */
const stopAt = (model: OverviewModel, props: Parameters<typeof stopsOf>[1]): { readonly index: number; readonly stop: Stop | undefined } => {
  const stops = stopsOf(model, props)
  const index = stops.length === 0 ? -1 : clamp(model.stop ?? 0, stops.length)
  return { index, stop: stops[index] }
}

export const TuiOverview = OpenTui.component(OverviewLogic, { message: TuiOverviewMessage }).make({
  update: {
    Stepped: ($, { by }) => {
      const stops = stopsOf($.model, $.props)
      if (stops.length === 0) return $.model
      const stop = clamp(clamp($.model.stop ?? 0, stops.length) + by, stops.length)
      const at = stops[stop]!
      // (a defect's stop moves the core's cursor, so Enter opens it; leaving Restart's question cancels it)
      const cancelled = at.kind !== "restart" && $.model.restart.state === "confirm" ? reduce($.model, OverviewMessage.CancelledRestart()) : $.model
      return { ...cancelled, stop, ...(at.kind === "defect" ? { cursor: at.index } : {}) }
    },
    PressedWrite: ($, { action }) => {
      const { stop } = stopAt($.model, $.props)
      const d = stop?.kind === "defect" ? $.model.defects[stop.index] : undefined
      return $.emit(OverviewEvents.RequestedWrite({ action, actors: d === undefined ? [] : [{ type: d.actor, key: d.key }] }))
    }
  },
  subscriptions: ({ props, model }) => [props.active && OpenTuiSubscription.shortcuts(overviewBindings(model, { ...props, keymap: props.keymap as KeyMap | undefined }))],
  view: (h, model) => {
    const counts = h.queries.counts
    const { index } = stopAt(model, h.props)
    const { lines, stopLines } = overviewLines({
      model, props: { connection: h.props.connection, url: h.props.url, types: h.props.types },
      counts: counts._tag === "Success" ? counts.value : counts._tag === "Failure" ? "failed" : "loading",
      failure: counts._tag === "Failure" ? String(counts.cause) : undefined,
      stop: index, width: h.props.width
    })
    const at = index < 0 ? -1 : stopLines[index] ?? -1
    const { from, to, below } = windowOf(lines, at, h.props.rows, index === stopLines.length - 1)
    // (the cue on the panel's last row, under the gap a heading left)
    const cue: ReadonlyArray<Line> = below
      ? [...Array.from({ length: Math.max(0, h.props.rows - 1 - (to - from)) }, (_, i) => ({ key: `more-gap${i}`, text: "", role: "plain" as const })),
        { key: "more-below", text: `  ${copy.tui.overview.moreBelow}`, role: "dim" }]
      : []
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      ...[...lines.slice(from, to), ...cue].map((l) =>
        h.text.key(l.key).prop("id", `overview-${l.key}`).style({
          fg: l.selected === true ? cursor().fg : l.role === "plain" ? plain() : ink(l.role),
          attributes: l.selected === true ? cursor().attributes : l.bold === true ? TextAttributes.BOLD : TextAttributes.NONE
        }).children(l.text))
    )
  }
})

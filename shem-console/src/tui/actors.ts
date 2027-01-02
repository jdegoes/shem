/**
 * The terminal's Actors list (guide §3, C5, C6, C7, C11; ticket 345): #200's list Logic (src/core/actor-list.ts)
 * and #199's query language (src/core/query.ts) drawn as lines in the list's panel, from the core's `actorsScreen`.
 *
 * - **The query bar**, the top line: `/` gives it the keys (an OpenTUI input), completion from the definitions as it
 *   is typed (`Tab` takes the option picked, `↑`/`↓` pick), an error under it with its caret under the token, and
 *   where it ran (over the loaded page only, in caution, until #251). `Enter` or `Esc` gives the keys back.
 * - **The table**: the columns that fit (src/tui/layout.ts's `fitColumns` over the core's `fitHeads`), a gutter for
 *   the mark (`▌`) and the cursor (`▸`), the rows the core's window shows.
 * - **Marks** (`Space`), `*` (all matching: "load all to act" until #251), `d` on two of one type, and the write keys
 *   on the marked rows or the focused one (`c` with none: New actor), each told to the frame.
 * - **The cost notice** (C11) in place of the table before a listing that wakes actors, with what it costs; Golem past
 *   its cap says so, with where to list instead.
 *
 * Every text is the core's copy or an actor's data, escaped and cut by `cell`; every colour a theme role.
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiCommand from "@effect/ui-opentui/OpenTuiCommand"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { type ActorListModel, ActorListLogic, ActorListMessage } from "../core/actor-list.ts"
import { copy } from "../core/copy.ts"
import { type KeyMap, keyTable, listKeys, type Row } from "../core/keys.ts"
import { accept, complete, type Completion } from "../core/query.ts"
import { actorsScreen, type ActorsScreen } from "../core/screens.ts"
import { terminalText } from "../core/tokens.ts"
import { tuiKeys } from "./keys.ts"
import { cell, displayWidth, fitColumns, GUTTER } from "./layout.ts"
import { plain } from "./colour.ts"
import { cursor, ink, type Role } from "./theme.ts"

/** A line of the list: its text, its role, and whether it is the cursor's row or a heading. */
export interface Line { readonly key: string; readonly text: string; readonly role: Role; readonly selected?: boolean; readonly bold?: boolean }

/** The most completion options shown under the query. */
export const COMPLETION_ROWS = 6

/** The completion at the query's end: the definitions' fields and values, with the counts of the rows loaded. */
export const completionOf = (model: ActorListModel, types: ReadonlyArray<string>): Completion => {
  const counts: Record<string, number> = {}
  for (const r of model.rows) counts[r.type] = (counts[r.type] ?? 0) + 1
  return complete(model.query ?? "", { types, counts: { type: counts } })
}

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
  return out
}

/** Key hints as one line: `key label`, three spaces apart. */
const hints = (keys: ReadonlyArray<readonly [string, string]>) => keys.map(([k, l]) => `${k} ${l}`).join("   ")

/** `left` and `right` on one line of `width`, the right flush with the end while both fit. */
const spread = (left: string, right: string, width: number) => {
  const l = cell(left, width)
  const room = width - displayWidth(l) - 2
  return room >= displayWidth(right) && right !== "" ? `${l}${" ".repeat(width - displayWidth(l) - displayWidth(right))}${cell(right, room)}` : l
}

export interface ListInput {
  readonly model: ActorListModel
  readonly types: ReadonlyArray<string>
  /** The panel's inner width. */
  readonly width: number
  /** The lines the panel holds. */
  readonly rows: number
  /** Whether the query bar has the keys, and the completion option picked. */
  readonly editing: boolean
  readonly pick: number
  readonly now: number
}

/**
 * The list's lines, top to bottom, at most `rows` (ticket 345): the query bar, its error, completion while it has
 * the keys, where it ran, the list's word (a note, a stale read, "N new · show") with its count and sort, the
 * columns' heads, the rows (cut around the cursor when the lines above take room), and the bulk bar or the list's
 * notes (the columns hidden at this width, what no connection serves). In place of the rows: the cost notice, the
 * held list, or the loading, empty or failed state.
 */
export const listLines = (input: ListInput): { readonly lines: ReadonlyArray<Line>; readonly screen: ActorsScreen } => {
  const s = actorsScreen(input.model, input.now)
  const w = Math.max(10, input.width)
  const top: Array<Line> = []
  const add = (to: Array<Line>, l: Line) => { to.push({ ...l, text: cell(terminalText(l.text), w) }) }
  const q = s.query
  // (the query bar: its text, and on the right how many it matched)
  add(top, { key: "query", text: spread(`${copy.tui.actors.prompt}${q.text}`, q.count ?? "", w), role: q.error === null ? "plain" : "defect" })
  if (q.error !== null)
    add(top, { key: "query-error", text: `${" ".repeat(displayWidth(copy.tui.actors.prompt))}${q.error.caret} ${q.error.line}`, role: "defect" })
  if (input.editing) {
    const c = completionOf(input.model, input.types)
    const n = c.options.length
    const at = n === 0 ? -1 : Math.min(Math.max(0, input.pick), n - 1)
    const from = at < COMPLETION_ROWS ? 0 : at - COMPLETION_ROWS + 1
    c.options.slice(from, from + COMPLETION_ROWS).forEach((o, i) => {
      const selected = from + i === at
      add(top, { key: `option-${from + i}`, text: `  ${selected ? "▸ " : "  "}${cell(o.label, 22, true)} ${cell(o.detail, Math.max(8, w - 40), true)} ${o.count === null ? "" : String(o.count)}`, role: selected ? "focus" : "dim", selected })
    })
    add(top, { key: "query-keys", text: `    ${hints(copy.tui.actors.query)}`, role: "dim" })
  }
  // (where it ran: in caution while over the loaded page only, more being unread)
  if (q.where !== null) add(top, { key: "where", text: `  ${q.where}`, role: input.model.more === true ? "caution" : "dim" })
  if (q.unserved !== null) add(top, { key: "unserved", text: `  ${q.unserved}`, role: "caution" })
  // (in place of the rows: the cost notice, the held list, or the loading, empty or failed state)
  if (s.ask !== null) {
    const body: Array<Line> = []
    add(body, { key: "ask-eyebrow", text: `  ${s.ask.eyebrow.toUpperCase()}`, role: "caution" })
    add(body, { key: "ask-head", text: `  ${s.ask.head}`, role: "plain", bold: true })
    wrapped(s.ask.text, w - 4).forEach((t, i) => add(body, { key: `ask-${i}`, text: `  ${t}`, role: "plain" }))
    add(body, { key: "ask-gap", text: "", role: "plain" })
    add(body, { key: "ask-keys", text: `  ${hints(copy.tui.actors.ask)}`, role: "focus" })
    return { lines: [...top, ...body].slice(0, input.rows), screen: s }
  }
  if (s.held !== null) {
    const body: Array<Line> = []
    add(body, { key: "held", text: `  ${s.held.text}`, role: "caution" })
    add(body, { key: "held-keys", text: `  ${hints(copy.tui.actors.held)}`, role: "focus" })
    return { lines: [...top, ...body].slice(0, input.rows), screen: s }
  }
  const word = s.note ?? s.stale ?? (s.banner === null ? null : `${s.banner} (n)`)
  add(top, { key: "status", text: spread(word === null ? s.count : `${word}   ${s.count}`, s.sortedBy, w), role: s.note !== null || s.stale !== null ? "caution" : s.banner !== null ? "live" : "dim" })
  // (ticket 520: a type the read could not list, named with the server's words, on its own line above the rows)
  if (s.unread !== null) add(top, { key: "unread", text: `  ${s.unread}`, role: "caution" })
  if (s.placeholder !== null) {
    const body: Array<Line> = []
    // (a refused listing says why in the provider's own words, and where to list instead: Golem past its cap answers
    // 501 with `instead`, which the client keeps in the message; no provider is named here)
    wrapped(s.placeholder, w - 2).forEach((t, i) => add(body, { key: `placeholder-${i}`, text: `  ${t}`, role: input.model.error === null ? "plain" : "defect" }))
    return { lines: [...top, ...body].slice(0, input.rows), screen: s }
  }
  const { kept, widths, hidden } = fitColumns(s.heads, w)
  const at = kept.map((h) => s.heads.indexOf(h))
  const line = (cells: ReadonlyArray<string>) => widths.map((cw, i) => cell(cells[i] ?? "", cw, i < widths.length - 1)).join(" ")
  const head: Line = {
    key: "heads", role: "dim",
    text: cell(`${" ".repeat(GUTTER)}${line(kept.map((h) => `${h.label}${h.order === "descending" ? " ↓" : h.order === "ascending" ? " ↑" : ""}`))}`, w)
  }
  // (the foot: the bulk bar while rows are marked, else the list's notes; the next page's note when more are unread)
  const foot: Array<Line> = []
  if (s.bulk !== null) {
    add(foot, { key: "bulk", text: `  ${s.bulk.count}   ${hints(copy.tui.actors.bulk)}`, role: "focus" })
    add(foot, { key: "bulk-all", text: `  * ${s.bulk.all}`, role: "dim" })
  } else {
    if (s.more !== null) add(foot, { key: "more", text: `  ${s.more.note}`, role: "dim" })
    add(foot, { key: "notes", text: `  ${[hidden, s.byHand, s.notServed].filter((x) => x !== null).join(" · ")}`, role: "dim" })
  }
  const room = Math.max(1, input.rows - top.length - 1 - foot.length)
  const all = s.table.rows
  const cursorAt = Math.max(0, all.findIndex((r) => r.selected))
  // (rows cut around the cursor when the lines above take room the window counted on)
  const from = all.length <= room ? 0 : Math.min(Math.max(0, cursorAt - room + 1), all.length - room)
  const rows: Array<Line> = all.slice(from, from + room).map((r) => ({
    key: `row-${r.id}`,
    text: cell(`${r.marked === true ? "▌" : " "}${r.selected ? "▸" : " "}${line(at.map((i) => r.cells[i] ?? ""))}`, w),
    role: "plain", selected: r.selected
  }))
  return { lines: [...top, head, ...rows, ...foot], screen: s }
}

const TuiListMessage = UiSchema.TaggedEnum({
  /** `/`: the query bar takes the keys. */
  PressedSlash: {},
  /** `Enter` or `Esc` in the query bar: the keys go back to the list. */
  LeftQuery: {},
  /** `↑`/`↓` in the query bar: the completion option picked. */
  MovedPick: { by: Schema.Number },
  Moved: {}
})
type TuiListMessage = typeof TuiListMessage.Type

/** The terminal's own part of the list's model: whether the query bar has the keys, and the option picked. */
const TuiListModel = Schema.Struct({ editing: Schema.Boolean, pick: Schema.Number })

const QUERY = OpenTui.ref("actors-query", "input")

/** The list's keys (the core's table, under Settings' remap), and `/`; the cost notice's while it asks. */
export const listBindings = (model: ActorListModel, keymap?: KeyMap) => {
  const options = { host: "terminal" as const, ...(keymap === undefined ? {} : { map: keymap }) }
  const gate = model.gate ?? "open"
  const asking: ReadonlyArray<Row<ActorListMessage>> = gate === "ask"
    ? [{ key: "enter", message: ActorListMessage.AcceptedCost() }, { key: "n", message: ActorListMessage.DeclinedCost() }, { key: "R", message: ActorListMessage.RequestedRefresh() }]
    : gate === "held" ? [{ key: "enter", message: ActorListMessage.AcceptedCost() }, { key: "R", message: ActorListMessage.RequestedRefresh() }] : []
  return [
    ...(gate === "open" ? keyTable(listKeys, tuiKeys, options) : keyTable(asking, tuiKeys, options)),
    ...keyTable([{ key: "/", message: TuiListMessage.PressedSlash() }], tuiKeys, options)
  ]
}

/** The query bar's keys while it has them: they act while its field is focused (every other key is typed). */
const queryBindings = (model: ActorListModel, types: ReadonlyArray<string>, pick: number) => {
  const c = completionOf(model, types)
  const option = c.options[Math.min(Math.max(0, pick), c.options.length - 1)]
  return [
    ...(option === undefined ? [] : [{ key: "tab", message: ActorListMessage.ChangedQuery({ text: accept(model.query ?? "", c, option) }), whileTyping: true }]),
    { key: "down", message: TuiListMessage.MovedPick({ by: 1 }), whileTyping: true },
    { key: "up", message: TuiListMessage.MovedPick({ by: -1 }), whileTyping: true },
    { key: "escape", message: TuiListMessage.LeftQuery(), whileTyping: true }
  ]
}

export const TuiActorList = OpenTui.component(ActorListLogic, { message: TuiListMessage, model: TuiListModel }).make({
  init: () => ({ editing: false, pick: 0 }),
  update: {
    PressedSlash: ($) => $.set({ ...$.model, editing: true, pick: 0 }).run(OpenTuiCommand.focus(QUERY, () => TuiListMessage.Moved())),
    LeftQuery: ($) => $.set({ ...$.model, editing: false, pick: 0 }).run(OpenTuiCommand.blur(QUERY, () => TuiListMessage.Moved())),
    MovedPick: ($, { by }) => {
      const n = completionOf($.model, $.props.types ?? []).options.length
      return n === 0 ? $.model : { ...$.model, pick: (Math.min($.model.pick, n - 1) + by + n) % n }
    },
    Moved: ($) => $.model
  },
  subscriptions: ({ props, model }) => [
    props.active && !model.editing && OpenTuiSubscription.shortcuts(listBindings(model, props.keymap as KeyMap | undefined)),
    props.active && model.editing && OpenTuiSubscription.shortcuts(queryBindings(model, props.types ?? [], model.pick))
  ],
  view: (h, model) => {
    // (a column short of the panel's edge: a line that fills it reads as a word cut there, the fit rule)
    const { lines, screen } = listLines({ model, types: h.props.types ?? [], width: Math.max(10, h.props.width - 3), rows: h.props.rows, editing: model.editing, pick: model.pick, now: Date.now() })
    const count = screen.query.count ?? ""
    const draw = (l: Line) => h.text.key(l.key).prop("id", `actors-${l.key}`).style({
      fg: l.selected === true ? cursor().fg : l.role === "plain" ? plain() : ink(l.role),
      attributes: l.selected === true ? cursor().attributes : l.bold === true ? TextAttributes.BOLD : TextAttributes.NONE
    }).children(l.text)
    const [first, ...rest] = lines
    const prompt = copy.tui.actors.prompt
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      // (while the query bar has the keys, its line is the field itself)
      model.editing
        ? h.box.key("query-field").style({ flexDirection: "row", height: 1 }).children(
          h.text.style({ fg: plain() }).children(prompt),
          h.input.ref(QUERY).prop("id", "actors-query-field").style({ width: Math.max(4, h.props.width - 6 - displayWidth(count)), textColor: plain(), focusedTextColor: plain(), cursorColor: plain() })
            .value(model.query ?? "").focused(true)
            .on("input", ({ value }: { readonly value: string }) => ActorListMessage.ChangedQuery({ text: value }))
            .on("enter", TuiListMessage.LeftQuery()),
          // (how many it matches, beside the field as it is typed)
          h.text.key("query-count").prop("id", "actors-query-count").style({ fg: ink("dim") }).children(` ${cell(count, Math.max(0, h.props.width - 8))}`))
        : draw(first!),
      ...rest.map(draw)
    )
  }
})

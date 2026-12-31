/**
 * Two actors of one type side by side in the terminal (guide §3, use case 45; ticket 345): the core's comparison
 * (src/core/compare.ts, #200's) drawn as lines in the detail's place, each state path a row with both values, the
 * paths whose values differ marked. `j`/`k` move a cursor over the paths; `Enter` on a differing one adds it to the
 * list the two came from as a state column ("add as column"), and the frame goes back to that list.
 *
 * The State tab's own comparison (typed views, a scrubber on each side) is #348's; until it lands this is the
 * comparison the terminal opens.
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { CompareEvents, CompareLogic, CompareMessage, compared, compareScreen } from "../core/compare.ts"
import { copy } from "../core/copy.ts"
import { keyTable, type Row } from "../core/keys.ts"
import { tuiKeys } from "./keys.ts"
import { cell, displayWidth } from "./layout.ts"
import { plain } from "./colour.ts"
import { cursor, ink, type Role } from "./theme.ts"

const TuiCompareMessage = UiSchema.TaggedEnum({
  /** `j`/`k`: the next or previous path. */
  Stepped: { by: Schema.Number },
  /** `Enter`: the path under the cursor added to the list as a column, if its values differ. */
  PressedAdd: {}
})

/** The terminal's own part of the comparison's model: the path the cursor is on, by its index. */
const TuiCompareModel = Schema.Struct({ at: Schema.Number })

const rows: ReadonlyArray<Row<typeof TuiCompareMessage.Type | CompareMessage>> = [
  { key: "down", message: TuiCompareMessage.Stepped({ by: 1 }) }, { key: "j", message: TuiCompareMessage.Stepped({ by: 1 }) },
  { key: "up", message: TuiCompareMessage.Stepped({ by: -1 }) }, { key: "k", message: TuiCompareMessage.Stepped({ by: -1 }) },
  { key: "enter", message: TuiCompareMessage.PressedAdd() },
  { key: "R", message: CompareMessage.Refreshed() }
]

/** Both states' paths, as the core compares them, once both are read. */
const pathsOf = (a: { readonly _tag: string }, b: { readonly _tag: string }) =>
  a._tag === "Success" && b._tag === "Success" ? compared((a as any).value.state, (b as any).value.state) : []

export const TuiCompare = OpenTui.component(CompareLogic, { message: TuiCompareMessage, model: TuiCompareModel }).make({
  init: () => ({ at: 0 }),
  update: {
    Stepped: ($, { by }) => {
      const n = pathsOf($.queries.a, $.queries.b).length
      if (n === 0) return $.model
      const at = Math.max(0, Math.min(n - 1, $.model.at + by))
      // (the rows scroll to keep the cursor's path shown)
      const shown = Math.max(1, $.props.rows)
      const scroll = at < $.model.scroll ? at : at >= $.model.scroll + shown ? at - shown + 1 : $.model.scroll
      return { ...$.model, at, scroll }
    },
    PressedAdd: ($) => {
      const r = pathsOf($.queries.a, $.queries.b)[$.model.at]
      return r === undefined || !r.differs ? $.model : $.emit(CompareEvents.AddedColumn({ path: `state.${r.path}` }))
    }
  },
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(rows, tuiKeys))],
  view: (h, model) => {
    const s = compareScreen(h.props, model, h.queries.a, h.queries.b)
    // (a column short of the panel's edge, as the list keeps: a line that fills it reads as a word cut there)
    const w = Math.max(10, (h.props.width ?? 80) - 1)
    const text = (l: { readonly key: string; readonly text: string; readonly role: Role; readonly bold?: boolean }) =>
      h.text.key(l.key).prop("id", `compare-${l.key}`).style({ fg: l.role === "plain" ? plain() : ink(l.role), attributes: l.bold === true ? TextAttributes.BOLD : TextAttributes.NONE }).children(cell(l.text, w))
    if (s.placeholder !== null || s.heads === null)
      return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(text({ key: "title", text: s.title, role: "plain", bold: true }), text({ key: "placeholder", text: s.placeholder ?? "", role: "dim" }))
    const pathW = Math.min(28, Math.max(8, ...s.rows.map((r) => displayWidth(r.path))))
    const side = Math.max(6, Math.floor((w - pathW - 8) / 2))
    const line = (mark: string, path: string, a: string, b: string) => `${cell(mark, 2, true)}${cell(path, pathW, true)}  ${cell(a, side, true)}  ${cell(b, side)}`
    // (the first path shown, as the core's screen picks it)
    const total = pathsOf(h.queries.a, h.queries.b).length
    const start = Math.min(model.scroll, Math.max(0, total - h.props.rows))
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      text({ key: "title", text: `${s.title}   ${s.differ ?? ""}`, role: "plain", bold: true }),
      text({ key: "caption", text: s.caption, role: "dim" }),
      text({ key: "heads", text: ` ${line("", s.heads[1], s.heads[2], s.heads[3])}`, role: "dim" }),
      ...s.rows.map((r, i) => {
        const selected = start + i === model.at
        return h.text.key(`path-${r.path}`).prop("id", `compare-path-${r.path}`).style({
          fg: selected ? cursor().fg : r.differs ? ink("caution") : plain(),
          attributes: selected ? cursor().attributes : TextAttributes.NONE
        }).children(cell(`${selected ? "▸" : " "}${line(r.mark, r.path, r.a, r.b)}`, w))
      }),
      text({ key: "keys", text: copy.tui.compare.keys.map(([k, l]) => `${k} ${l}`).join("   "), role: "dim" })
    )
  }
})

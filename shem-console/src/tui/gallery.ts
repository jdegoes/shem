/**
 * The terminal's component gallery (ticket 338): every component of the set and every state, on the connection's
 * live rows (an actor list and the first actor's state), a page of parts at a time (`]` and `[`). It opens in place
 * of the console when `$SHEM_CONSOLE_GALLERY=1` (a developer's flag, src/tui/main.ts), and is the base of the frame
 * snapshots (test/system/tui/components.frames.ts). `Tab` gives the data page's keys to the table or the tree; `q`
 * quits. FFI-free, as views.ts is.
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiCommand from "@effect/ui-opentui/OpenTuiCommand"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { TextAttributes } from "@opentui/core"
import { UiSchema } from "effect/ui"
import { caps, GalleryLogic, GalleryMessage, galleryScreen, stateView } from "../core/components.ts"
import { copy } from "../core/copy.ts"
import { galleryKeys, keyTable } from "../core/keys.ts"
import { ACTOR_WANTS, actorCells } from "../core/layout.ts"
import { cell } from "./layout.ts"
import { chipLabel, chipRows, chipSpan, commandLine, dialogBox, heading, stateLine, tabsLine, textLine, toastLine, TuiConfirm, TuiTable, TuiTree } from "./components.ts"
import { capsLine } from "./components.ts"
import { ink } from "./theme.ts"
import { tuiKeys } from "./keys.ts"

const GalleryTuiMessage = UiSchema.TaggedEnum({ PressedQuit: {} })

/** The tree's height on the data page. */
const TREE_ROWS = 5

export const TuiGallery = OpenTui.component(GalleryLogic, { message: GalleryTuiMessage }).make({
  update: { PressedQuit: ($) => $.run(OpenTuiCommand.quit()) },
  subscriptions: () => [
    OpenTuiSubscription.shortcuts([
      ...keyTable(galleryKeys, tuiKeys),
      { key: tuiKeys.q!.key, shift: false, message: GalleryTuiMessage.PressedQuit() }
    ]),
    OpenTuiSubscription.onResize(({ width, height }) => GalleryMessage.Resized({ width, height }))
  ],
  view: (h, model) => {
    const width = model.width, height = model.height
    if (width < 80 || height < 24) return h.box.children(textLine(h, "small", copy.tui.tooSmall, width))
    const w = width - 4
    const s = galleryScreen(model, h.props.connection, w)
    const G = copy.components.gallery
    const body = height - 6
    const page = (): ReadonlyArray<any> => {
      if (s.error !== null) return [stateLine(h, "failed", stateView("error", s.error), w)]
      if (s.loading) return [stateLine(h, "loading", stateView("loading", G.stateDetail.loading), w)]
      switch (s.page) {
        case "status":
          return [
            heading(h, "h-chips", s.heading.chips, w), ...chipRows(h, "chips", s.chips, w),
            textLine(h, "gap", "", w),
            heading(h, "h-states", s.heading.states, w), ...s.states.map((v) => stateLine(h, `state-${v.kind}`, v, w))
          ]
        case "parts":
          return [
            heading(h, "h-caps", s.heading.caps, w), capsLine(h, "caps", s.caps, w),
            heading(h, "h-crumb", s.heading.crumb, w), textLine(h, "crumb", ` ${s.crumb}`, w),
            heading(h, "h-tabs", s.heading.tabs, w), tabsLine(h, "tabs", s.tabs),
            heading(h, "h-command", s.heading.command, w), commandLine(h, "command", s.command, w),
            heading(h, "h-spark", s.heading.spark, w), textLine(h, "spark", ` ${s.spark}`, w, "live"),
            heading(h, "h-toast", s.heading.toast, w), toastLine(h, "toast", s.toast, w),
            heading(h, "h-job", s.heading.job, w),
            h.text.key("job").style({ fg: ink("plain") }).children(" ", chipSpan(h, s.job.chip), " ",
              cell(s.job.text, Math.max(1, w - chipLabel(s.job.chip).length - s.job.progress.length - 5)), "  ",
              h.span.style({ fg: ink("live") }).children(s.job.progress))
          ]
        case "data": {
          const rows = model.rows ?? []
          const now = Date.now()
          const tableRows = Math.max(1, body - TREE_ROWS - 5)
          return [
            heading(h, "h-table", `${s.heading.table}${model.focus === "table" ? `   ${s.focused}` : ""}`, w),
            TuiTable(h, {
              key: "table",
              props: {
                ids: rows.map((r) => `${r.type}\u0000${r.key}`), header: copy.list.columns, wants: ACTOR_WANTS,
                cells: rows.map((r) => actorCells(r, now)), statuses: rows.map(() => null),
                rows: tableRows, active: model.focus === "table", width: w
              }
            }),
            heading(h, "h-tree", `${s.heading.tree}${model.focus === "tree" ? `   ${s.focused}` : ""}`, w),
            ...(model.detail === null
              ? [stateLine(h, "tree-empty", stateView("empty", G.stateDetail.empty), w)]
              : [TuiTree(h, { key: "tree", props: { value: model.detail.state, rows: TREE_ROWS, active: model.focus === "tree", width: w } })])
          ]
        }
        case "dialog":
          return [dialogBox(h, "dialog", s.dialog, Math.min(w, 76), [
            textLine(h, "d-gap", "", Math.min(w, 76) - 4),
            TuiConfirm(h, { key: "confirm", props: { expected: s.expected, active: !model.confirmed, width: Math.min(w, 76) - 4 }, onEmit: { Confirmed: () => GalleryMessage.Confirmed() } }),
            ...(model.confirmed ? [textLine(h, "d-done", s.confirmed, Math.min(w, 76) - 4, "ok")] : [])
          ])]
      }
    }
    return h.box.style({ flexDirection: "column", width, height }).children(
      h.box.style({ flexDirection: "row", height: 1 }).children(
        h.text.style({ fg: ink("plain"), attributes: TextAttributes.BOLD }).children(`  ${copy.product}   `),
        h.text.style({ fg: ink("dim") }).children(cell(`${s.name}   ${h.props.connection}`, width - copy.product.length - 5))),
      capsLine(h, "keys", [...s.keys, ...caps([copy.tui.quit])], width),
      textLine(h, "crumb", ` ${s.title}`, width),
      h.box.style({ flexDirection: "column", flexGrow: 1, border: true, borderColor: ink("plain"), paddingLeft: 1 }).children(...page()),
      textLine(h, "hint", s.hint, width, "dim")
    )
  }
})

/**
 * The terminal host's views (`@effect/ui-opentui`): each core Logic finished with `OpenTui.component(logic)`.
 * Everything shown comes from the core's screens, layout and copy; these place it in boxes and lines and add the
 * terminal's keys, `q` to quit and the resize. Imported by module path, never through the package's index, so
 * loading them needs no FFI (the index loads the native host).
 */
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiCommand from "@effect/ui-opentui/OpenTuiCommand"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { UiSchema } from "effect/ui"
import { ActorDetailLogic } from "../core/actor-detail.ts"
import { ActorListLogic } from "../core/actor-list.ts"
import { ConsoleLogic, ConsoleMessage, crumbOf, top } from "../core/console.ts"
import { copy } from "../core/copy.ts"
import { EventTailLogic } from "../core/event-tail.ts"
import { detailKeys, frameKeys, type HostKeys, keyTable, listKeys, stateKeys, tailKeys } from "../core/keys.ts"
import { ACTOR_WANTS, columns, EVENT_WANTS, fit, keyBar, line } from "../core/layout.ts"
import { connectionWord, detailScreen, listScreen, type Table, tailScreen } from "../core/screens.ts"

/** The terminal's names for the core's keys (OpenTUI's key names). */
export const tuiKeys: HostKeys = {
  down: { key: "down" }, up: { key: "up" }, j: { key: "j", shift: false }, k: { key: "k", shift: false },
  g: { key: "g", shift: false }, G: { key: "g", shift: true }, enter: { key: "return" }, escape: { key: "escape" },
  "1": { key: "1" }, "2": { key: "2" }, p: { key: "p", shift: false }, n: { key: "n", shift: false },
  R: { key: "r", shift: true }, ":": { key: ":" }, q: { key: "q", shift: false }
}

/** The palette indices of the frame's colours (guide, The frame: the user's theme applies). */
const CLAY = "#d0875a", SAGE = "#7fae78", ROSE = "#d06a7a", DIM = "#8a8a8a"

/** The body's width: the frame's less its border. */
const inner = (width: number) => Math.max(10, width - 2)

const tableLines = (h: OpenTui.H<any>, t: Table, wants: ReadonlyArray<number>, width: number) => {
  const widths = columns(wants, inner(width) - 2)
  return [
    h.text.style({ fg: DIM }).children(`  ${line(t.columns, widths)}`),
    ...t.rows.map((r) =>
      h.text.key(r.id).style({ fg: r.selected ? CLAY : r.tone === "defect" ? ROSE : r.tone === "ok" ? SAGE : undefined })
        .children(`${r.selected ? "▸ " : "  "}${line(r.cells, widths)}`))
  ]
}

export const TuiActorList = OpenTui.component(ActorListLogic).make({
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(listKeys, tuiKeys))],
  view: (h, model) => {
    const s = listScreen(model, Date.now())
    const width = h.props.width
    return h.box.prop("visible", h.props.active).style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.style({ fg: s.banner === null ? DIM : CLAY }).children(fit(s.banner === null ? s.count : `${s.banner} (n)   ${s.count}`, inner(width))),
      ...(s.placeholder === null ? tableLines(h, s.table, ACTOR_WANTS, width) : [h.text(fit(s.placeholder, inner(width)))])
    )
  }
})

export const TuiEventTail = OpenTui.component(EventTailLogic).make({
  subscriptions: ({ props }) => [props.active && OpenTuiSubscription.shortcuts(keyTable(tailKeys, tuiKeys))],
  view: (h, model) => {
    const s = tailScreen(model)
    const width = h.props.width
    return h.box.style({ flexDirection: "column", flexGrow: 1 }).children(
      h.text.style({ fg: model.paused ? DIM : CLAY }).children(fit(`${s.live}${s.held === null ? "" : ` · ${s.held}`}   ${s.count}`, inner(width))),
      ...(s.placeholder === null ? tableLines(h, s.table, EVENT_WANTS, width) : [h.text(fit(s.placeholder, inner(width)))])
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
      h.text(fit([s.title, ...s.facts].join("   "), width)),
      h.text.style({ fg: CLAY }).children(fit(s.tabs.map((t) => (t.selected ? `[${t.label}]` : ` ${t.label} `)).join("  "), width)),
      ...(model.tab === "events"
        ? [TuiEventTail(h, { key: "tail", props: { scope: { actor: h.props.type, key: h.props.key }, active: h.props.active, rows: h.props.rows, width: h.props.width } })]
        : s.placeholder !== null ? [h.text(fit(s.placeholder, width))]
        : [h.text.style({ fg: DIM }).children(fit(s.caption ?? "", width)), ...s.lines.map((l, i) => h.text.key(`l${i}`).children(fit(l, width)))])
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
    if (width < 80 || model.height < 24) return h.box.children(h.text(fit(copy.tooSmall, width)))
    const onOpen = { Opened: ({ type, key }: { readonly type: string; readonly key: string }) => ConsoleMessage.OpenedActor({ type, key }) }
    const keys = screen._tag === "Actors" ? copy.keys.list : screen._tag === "Actor" ? copy.keys.detail : copy.keys.tail
    return h.box.style({ flexDirection: "column", width, height: model.height }).children(
      h.text(fit(`  ${copy.product}   ${connectionWord(h.reads.connection)}`, width)),
      h.text.style({ fg: DIM }).children(fit(` ${keyBar([...keys, copy.keys.quit], width - 2)}`, width)),
      h.text(fit(` ${crumbOf({ ...model, width: width - 2 }, "app")}`, width)),
      h.box.style({ flexDirection: "column", flexGrow: 1, border: true, paddingLeft: 0 }).children(
        TuiActorList(h, { key: "actors", props: { active: screen._tag === "Actors" && model.palette === null, rows, width }, onEmit: onOpen }),
        ...(screen._tag === "Actor"
          ? [TuiActorDetail(h, { key: `actor:${screen.type}:${screen.key}`, props: { type: screen.type, key: screen.key, active: model.palette === null, rows: rows - 2, width } })]
          : screen._tag === "Events"
          ? [TuiEventTail(h, { key: "events", props: { scope: {}, active: model.palette === null, rows, width }, onEmit: onOpen })]
          : [])
      ),
      model.palette === null
        ? h.text.style({ fg: DIM }).children(fit(model.note ?? copy.palette.hint, width))
        : h.box.style({ flexDirection: "row", height: 1 }).children(
          h.text(copy.palette.prompt),
          h.input.style({ width: width - 2 }).value(model.palette).focused(true)
            .on("input", ({ value }) => ConsoleMessage.ChangedPalette({ text: value }))
            .on("enter", ConsoleMessage.SubmittedPalette()))
    )
  }
})

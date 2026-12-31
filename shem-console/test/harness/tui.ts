// The harness app's terminal view (ticket 330): a bare `@effect/ui-opentui` screen per core Logic (its name, its model
// a line per field, as compact JSON cut to the width, and its core key table), and the picker that mounts one by name. Keyboard only.
// Imported by module path, so it loads without FFI (OpenTuiPlay on Node) as src/tui/views.ts does.
import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiSubscription from "@effect/ui-opentui/OpenTuiSubscription"
import { keyTable } from "../../src/core/keys.ts"
import { fit } from "../../src/core/layout.ts"
import { tuiKeys } from "../../src/tui/views.ts"
import { closeKeys, type Entry, entryOf, HarnessLogic, NAMES, pickerKeys, fieldLines, printableQueries } from "./logics.ts"

const cache = new Map<string, any>()
// (the width harness.frames.ts and core-routes.frames.ts mount at)
const WIDTH = 120, HEIGHT = 30

/** The bare terminal view of `entry`'s Logic: as many of its model's JSON lines as the screen holds. */
export const bareTui = (entry: Entry): any => {
  const hit = cache.get(entry.name)
  if (hit !== undefined) return hit
  const view = OpenTui.component(entry.logic).make({
    subscriptions: () => [OpenTuiSubscription.shortcuts(keyTable(entry.keys, tuiKeys) as any)],
    view: (h: any, model: unknown) => {
      const queries = printableQueries(entry, h.queries)
      const screen = entry.screen === undefined ? [] : fieldLines(entry.screen(model, h.props, queries))
      const lines = [...screen, ...fieldLines(model), ...fieldLines(queries)]
      const input = entry.input === undefined ? [] : [
        h.input.key("input").style({ width: WIDTH - 2 }).value(entry.input.value(model)).focused(true)
          .on("input", ({ value }: { value: string }) => entry.input!.message(value))
      ]
      return h.box.style({ flexDirection: "column" }).children(
        h.text(`[${entry.name}]`),
        ...input,
        ...lines.slice(0, HEIGHT - 2 - input.length).map((l: string, i: number) => h.text.key(`l${i}`).children(fit(l, WIDTH)))
      )
    }
  } as any)
  cache.set(entry.name, view)
  return view
}

export const HarnessTui = OpenTui.component(HarnessLogic).make({
  subscriptions: ({ model }) => [OpenTuiSubscription.shortcuts(keyTable(model.open === null ? pickerKeys : closeKeys, tuiKeys) as any)],
  view: (h, model) => {
    if (model.open === null)
      return h.box.style({ flexDirection: "column" }).children(
        h.text("harness"),
        ...NAMES.map((name, i) => h.text.key(name).children(`${i === model.cursor ? "▸ " : "  "}${name}`))
      )
    const entry = entryOf(model.open)
    return h.box.style({ flexDirection: "column" }).children(bareTui(entry)(h, { key: entry.name, props: entry.props(h.props.params) }))
  }
})

// The harness app's web view (ticket 330): a bare `effect/ui/html` view per core Logic (its name, its model and its
// queries as JSON, and its core key table), and the picker that mounts one by name. Keyboard only.
import { Html, HtmlSubscription } from "effect/ui/html"
import { keyTable } from "../../src/core/keys.ts"
import { webKeys } from "../../src/web/views.ts"
import { closeKeys, ENTRIES, type Entry, entryOf, HarnessLogic, NAMES, pickerKeys, printable, printableQueries } from "./logics.ts"
import { FULL, fullJson } from "./read.ts"

const cache = new Map<string, any>()

/** The bare web view of `entry`'s Logic. */
export const bareWeb = (entry: Entry): any => {
  const hit = cache.get(entry.name)
  if (hit !== undefined) return hit
  const view = Html.component(entry.logic).make({
    subscriptions: () => [HtmlSubscription.shortcuts(keyTable(entry.keys, webKeys) as any)],
    view: (h: any, model: unknown) => {
      const queries = printableQueries(entry, h.queries)
      return h.section.attrs({ "aria-label": entry.name, "data-logic": entry.name }).children(
        h.h2(entry.name),
        entry.input === undefined ? null
          : h.input.attrs({ "aria-label": entry.input.label, "data-input": "", spellcheck: "false", autocomplete: "off" }).value(entry.input.value(model))
            .on("input", ({ value }: { value: string }) => entry.input!.message(value)),
        // (each printed for a person, its lists cut at 20, and whole in `data-json` for a test to read: ticket 431)
        ...(entry.screen === undefined ? [] : [entry.screen(model, h.props, queries)]).map((screen) =>
          h.pre.attrs({ "data-screen": "", [FULL]: fullJson(screen), "aria-label": "screen" }).children(printable(screen))),
        h.pre.attrs({ "data-model": "", [FULL]: fullJson(model), "aria-label": "model" }).children(printable(model)),
        Object.keys(queries).length === 0 ? null : h.pre.attrs({ "data-queries": "", [FULL]: fullJson(queries), "aria-label": "queries" }).children(printable(queries))
      )
    }
  } as any)
  cache.set(entry.name, view)
  return view
}

export const HarnessWeb = Html.component(HarnessLogic).make({
  subscriptions: ({ model }) => [
    HtmlSubscription.shortcuts(keyTable(model.open === null ? pickerKeys : closeKeys, webKeys) as any)
  ],
  view: (h, model) => {
    if (model.open === null)
      return h.main.attrs({ "aria-label": "harness" }).children(
        h.h1("harness"),
        h.ul.attrs({ role: "listbox", "aria-label": "logics" }).children(NAMES.map((name, i) =>
          h.li.key(name).attrs({ role: "option", "aria-selected": i === model.cursor ? "true" : "false", "data-name": name }).children(name)))
      )
    const entry = entryOf(model.open)
    return h.main.attrs({ "aria-label": "harness" }).children(
      bareWeb(entry)(h, { key: entry.name, props: entry.props(h.props.params) })
    )
  }
})

export { ENTRIES }

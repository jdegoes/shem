// What a test reads back of a bare view (ticket 431). The bare views print a Logic's model, screen and queries
// through `printable`, which cuts every list past 20 entries to its first 20 and a "… n more" string, so a frame stays
// readable for a person. A test reads instead the element's `data-json` attribute: the same value as JSON, whole. So
// a test that reads its 25th row reads it, and none meets the cut's string.
import { Locator } from "effect/ui/testing"

/** The three printed elements of a bare view: `data-model`, `data-screen` and `data-queries`. */
export type Printed = "model" | "screen" | "queries"

/** The attribute that holds a printed element's value whole. */
export const FULL = "data-json"

/** A value as its `data-json` attribute holds it: compact JSON, nothing cut. */
export const fullJson = (value: unknown): string => JSON.stringify(value) ?? "null"

/** The CSS selector of a printed element, for a browser test (`[data-model]`). */
export const printedSelector = (which: Printed): string => `[data-${which}]`

/** The value a bare view printed as `which`, whole, from a play's tree; `undefined` when it draws no such element. */
export const readFull = (play: { readonly root: { readonly query: (l: Locator.Locator) => unknown } }, which: Printed): any => {
  const node = play.root.query(Locator.attr(`data-${which}`)) as { readonly attrs?: Readonly<Record<string, unknown>> } | null | undefined
  if (node === null || node === undefined) return undefined
  const json = node.attrs?.[FULL]
  if (typeof json !== "string") throw new Error(`the bare view's data-${which} has no ${FULL} (ticket 431)`)
  return JSON.parse(json)
}

/** The value a bare view printed as `which`, whole, from a browser page (Playwright's); `null` before it is drawn. */
export const readFullIn = async (page: { readonly locator: (selector: string) => { readonly getAttribute: (name: string) => Promise<string | null> } }, which: Printed): Promise<any> =>
  JSON.parse(await page.locator(printedSelector(which)).getAttribute(FULL) ?? "null")

/** The same value as the printed text gives it: cut at 20 entries a list. For the check that the text still cuts. */
export const readPrinted = (play: { readonly root: { readonly query: (l: Locator.Locator) => unknown } }, which: Printed): any => {
  const node = play.root.query(Locator.attr(`data-${which}`)) as Locator.Node | null | undefined
  return node === null || node === undefined ? undefined : JSON.parse(Locator.textOf(node))
}

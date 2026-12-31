// Ticket 199: the walk both hosts' system tests run on the harness's QueryBar (test/system/web/core-query.walk.ts,
// test/system/tui/core-query.frames.ts), so the web and the terminal type, complete and fix the same query and see
// the same screen. Over the default fixture (three counters, two carts) read two at a time, so the note says the
// query ran on that page only.
import assert from "node:assert/strict"
import { copy } from "../../src/core/copy.ts"
import type { QueryBarScreen } from "../../src/core/query-bar.ts"

/** The bar's screen as the harness prints it (test/harness/logics.ts): the options' labels, and each row's type and
 *  turn, so a terminal line holds each field whole. */
export type BarFacts = Omit<QueryBarScreen, "completion" | "rows"> & { readonly completion: ReadonlyArray<string>; readonly rows: ReadonlyArray<string> }

export interface Step {
  /** Typed into the field, then the key pressed. */
  readonly type?: string
  readonly press?: "tab" | "backspace"
  /** The text the field then holds. */
  readonly text: string
  readonly check: (s: BarFacts) => void
  readonly axe?: boolean
}

const broken = "type:counter turn>x"
export const QUERY_WALK: { readonly limit: number; readonly steps: ReadonlyArray<Step> } = {
  limit: 2,
  steps: [
    { type: "ty", text: "ty", check: (s) => assert.strictEqual(s.completion[0], "type:"), axe: true },
    { press: "tab", text: "type:", check: (s) => assert.deepStrictEqual(s.completion, ["type:counter", "type:cart"]) },
    {
      press: "tab", text: "type:counter ",
      check: (s) => {
        assert.strictEqual(s.error, null)
        assert.strictEqual(s.where, copy.query.pageOnly(2))
        assert.ok(s.rows.length > 0 && s.rows.every((r) => r.startsWith("counter ")))
      }
    },
    {
      type: "turn>x", text: broken, axe: true,
      check: (s) => {
        assert.strictEqual(s.error?.line, copy.query.error.at(broken.length, copy.query.error.number("turn", "x")))
        assert.strictEqual(s.error?.caret, `${" ".repeat(broken.length - 1)}^`, "the caret under x")
        assert.strictEqual(s.count, copy.query.lastValid)
      }
    },
    { press: "backspace", text: "type:counter turn>", check: (s) => assert.strictEqual(s.error, null, "a term being typed is no error") },
    {
      type: "0", text: "type:counter turn>0",
      check: (s) => {
        assert.strictEqual(s.error, null)
        assert.strictEqual(s.where, copy.query.pageOnly(2))
        assert.strictEqual(s.count, copy.query.count(s.rows.length))
        assert.ok(s.rows.length > 0 && s.rows.every((r) => r.startsWith("counter ") && Number(r.split(" ")[1]) > 0))
      }
    }
  ]
}

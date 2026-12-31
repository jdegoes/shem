// Ticket 199: the walk both hosts' system tests run on the harness's QueryBar (test/system/web/core-query.walk.ts,
// test/system/tui/core-query.frames.ts), so the web and the terminal type, complete and fix the same query and see
// the same screen. Over the default fixture (three counters, two carts) read two at a time, so the note says the
// query ran on that page only. The parity scenario (test/system/parity.test.ts) opens the bar at each of QUERY_PAIR's
// queries on both hosts and compares the facts each shows (`queryFacts`).
import assert from "node:assert/strict"
import { copy } from "../../src/core/copy.ts"
import type { QueryBarScreen } from "../../src/core/query-bar.ts"

/** The bar's screen as the harness prints it (test/harness/logics.ts): the options' labels, and each row's type, key
 *  and turn (`counter create:{"start":0} 2`), so a terminal line holds each field whole. */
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
        assert.ok(s.rows.length > 0 && s.rows.every((r) => r.startsWith("counter ") && Number(r.split(" ").at(-1)) > 0))
      }
    }
  ]
}

/** The bar's screen read back from a terminal frame: a line per field, `field: <json>`; a line cut to the width with
 *  … is not JSON, so it is kept as its text and differs from the web's. */
export const screenOfFrame = (frame: string): Partial<Record<keyof BarFacts, unknown>> => {
  const out: Record<string, unknown> = {}
  for (const line of frame.split("\n")) {
    const m = /^\s*(text|error|completion|count|where|gold|unserved|rows|placeholder): (.*?)\s*$/.exec(line)
    if (m !== null && !(m[1]! in out)) { try { out[m[1]!] = JSON.parse(m[2]!) } catch { out[m[1]!] = m[2] } }
  }
  return out
}

/** The queries the parity scenario opens the bar at, over the same fixture on both hosts: one that matches, one that
 *  matches nothing, and one malformed (its error at the x). */
export const QUERY_PAIR = {
  limit: QUERY_WALK.limit,
  matches: "type:counter turn>0",
  none: "type:counter turn>1000",
  broken
} as const

/** What parity compares of the bar's screen: the rows matched, each by its actor's key (its type and turn), the error
 *  and the caret under its token, the count, the one-page note and the placeholder. */
export interface QueryFacts {
  readonly text: string | null
  readonly rows: Readonly<Record<string, string>>
  readonly error: { readonly line: string; readonly caret: string } | null
  readonly count: string | null
  readonly where: string | null
  readonly gold: boolean | null
  readonly placeholder: string | null
}

export const queryFacts = (s: Partial<Record<keyof BarFacts, unknown>>): QueryFacts => {
  const rows: Record<string, string> = {}
  for (const r of Array.isArray(s.rows) ? s.rows as ReadonlyArray<string> : []) {
    const words = r.split(" ")
    rows[words.slice(1, -1).join(" ")] = `${words[0]} turn ${words.at(-1)}`
  }
  if (s.rows !== undefined && !Array.isArray(s.rows)) rows["(unreadable)"] = String(s.rows)
  const e = s.error as BarFacts["error"] | undefined
  return {
    text: typeof s.text === "string" ? s.text : null,
    rows,
    error: e === undefined || e === null ? null : { line: e.line, caret: e.caret },
    count: (s.count as string | null | undefined) ?? null,
    where: (s.where as string | null | undefined) ?? null,
    gold: (s.gold as boolean | undefined) ?? null,
    placeholder: (s.placeholder as string | null | undefined) ?? null
  }
}

/** What differs between the hosts' bars: each fact by name, each row by its actor's key. */
export const queryDifferences = (web: QueryFacts, tui: QueryFacts): ReadonlyArray<string> => {
  const out: Array<string> = []
  const same = (what: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${what}: web ${JSON.stringify(a)}, terminal ${JSON.stringify(b)}`)
  }
  same("text", web.text, tui.text)
  same("error", web.error?.line ?? null, tui.error?.line ?? null)
  same("error's token", web.error?.caret ?? null, tui.error?.caret ?? null)
  same("count", web.count, tui.count)
  same("one-page note", web.where, tui.where)
  same("note in gold", web.gold, tui.gold)
  same("placeholder", web.placeholder, tui.placeholder)
  for (const [key, row] of Object.entries(tui.rows))
    if (!(key in web.rows)) out.push(`row ${key}: in the terminal, not on the web`)
    else same(`row ${key}`, web.rows[key], row)
  for (const key of Object.keys(web.rows)) if (!(key in tui.rows)) out.push(`row ${key}: on the web, not in the terminal`)
  return out
}

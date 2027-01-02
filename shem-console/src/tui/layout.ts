/**
 * The terminal's layout model (decision 916): `OpenTuiPlay` has no layout, so what a frame's columns and fit depend on
 * is computed here, purely, and tested on its own (test/unit/tui/layout-base.test.ts; the frame's rules are #339's).
 * Widths are terminal columns, not characters: a wide glyph (CJK, most emoji) takes two, a combining mark none.
 *
 * - `displayWidth`: the columns a text takes;
 * - `truncate`: a text in at most `width` columns, cut with `…`, never through a wide glyph;
 * - `budget`: a width budget shared out among columns that each want a width, the last taking what is left;
 * - `dropLeft`: parts joined, dropped from the left (behind `…`) until they fit;
 * - `cell` and `cellLine`: untrusted text (ticket 337) escaped by the core's one function (src/core/untrusted.ts), then
 *   truncated to its field, measured on the escaped form: what every text the terminal draws goes through;
 * - `frameOf` (ticket 339): where the frame's rows and panels go at a size: the header's two rows, the breadcrumb,
 *   the body (the list, the detail beside it at 140 columns or more, the agent's pane as the bottom third or the right
 *   third), the command line; `panelsOf`, the panels `Tab` walks; `headerKeys`, the header's five keys.
 */
import { fitHeads, type Head, hiddenNote } from "../core/screens.ts"
import { escapeUntrusted } from "../core/untrusted.ts"

/** The columns one code point takes: 0 for combining marks and zero-width characters, 2 for wide ones. */
export const codePointWidth = (cp: number): 0 | 1 | 2 => {
  if (cp === 0 || cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return 0
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0
  if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xfe20 && cp <= 0xfe2f)) return 0
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0x303e) || (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x1f680 && cp <= 0x1f6ff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2
  return 1
}

/** The columns `text` takes in a terminal. */
export const displayWidth = (text: string): number => {
  let w = 0
  for (const ch of text) w += codePointWidth(ch.codePointAt(0)!)
  return w
}

/** `text` in at most `width` columns: cut with `…` when wider (a wide glyph that would cross the edge is dropped
 *  whole), padded with spaces to exactly `width` when `pad`. */
export const truncate = (text: string, width: number, pad = false): string => {
  if (width <= 0) return ""
  let out = text
  if (displayWidth(text) > width) {
    out = ""
    let w = 0
    for (const ch of text) {
      const cw = codePointWidth(ch.codePointAt(0)!)
      if (w + cw > width - 1) break
      out += ch
      w += cw
    }
    out += "…"
  }
  return pad ? out + " ".repeat(Math.max(0, width - displayWidth(out))) : out
}

/** Widths for columns that each want `wants[i]` columns, in a budget of `width` with `gap` columns between them: each
 *  gets what it wants while the budget lasts, the last whatever is left; a column that cannot get `min` is dropped,
 *  with every column after it. The widths and their gaps never pass `width`. */
export const budget = (wants: ReadonlyArray<number>, width: number, gap = 1, min = 3): ReadonlyArray<number> => {
  const out: Array<number> = []
  let left = width
  for (let i = 0; i < wants.length; i++) {
    const room = left - (out.length === 0 ? 0 : gap)
    const w = i === wants.length - 1 ? room : Math.min(wants[i]!, room)
    if (w < min) break
    out.push(w)
    left = room - w
  }
  return out
}

/** `parts` joined by `sep` in at most `width` columns: parts dropped from the left behind `…` until the rest fits;
 *  the last part alone is truncated when even it does not. */
export const dropLeft = (parts: ReadonlyArray<string>, width: number, sep = " › "): string => {
  const whole = parts.join(sep)
  if (displayWidth(whole) <= width) return whole
  for (let from = 1; from < parts.length; from++) {
    const s = `…${sep}${parts.slice(from).join(sep)}`
    if (displayWidth(s) <= width) return s
  }
  return truncate(parts[parts.length - 1] ?? "", width)
}

/** Untrusted `text` as the terminal draws it in a field of `width` columns: escaped, then cut with `…` (padded to
 *  exactly `width` when `pad`). Its width is measured on the escaped form, so the field holds what is drawn. */
export const cell = (text: string, width: number, pad = false): string => truncate(escapeUntrusted(text), width, pad)

/** One line of untrusted cells in their columns, one space apart: each but the last padded to its width. */
export const cellLine = (cells: ReadonlyArray<string>, widths: ReadonlyArray<number>): string =>
  widths.map((w, i) => cell(cells[i] ?? "", w, i < widths.length - 1)).join(" ")

/** The width at which the list and the detail stand side by side, and the agent's pane docks right (guide, The
 *  frame, TUI). */
export const SPLIT_COLUMNS = 140

/** A panel's place: its first column and row, and its size. */
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The frame at `width` × `height`: the header's two rows (0 and 1), the breadcrumb (2), the body from row 3 to the
 *  row above the command line (the last). In the body: the list, the detail and the agent's pane, each `null` when
 *  it is not shown. At 140 columns or more a detail stands beside the list (its share of the main area `pane`) unless
 *  `full`; below, the detail takes the body alone. The agent's pane, when open, is the body's right third at 140 or
 *  more, else its bottom third. */
export const frameOf = (input: {
  readonly width: number
  readonly height: number
  readonly detail: boolean
  readonly agent: boolean
  readonly full: boolean
  readonly pane: number
}): {
  readonly split: boolean
  readonly body: Rect
  readonly list: Rect | null
  readonly detail: Rect | null
  readonly agent: Rect | null
  readonly command: number
} => {
  const { width, height } = input
  const wide = width >= SPLIT_COLUMNS
  const body: Rect = { x: 0, y: 3, width, height: Math.max(1, height - 4) }
  const agent: Rect | null = !input.agent ? null
    : wide ? { x: width - Math.floor(width / 3), y: body.y, width: Math.floor(width / 3), height: body.height }
    : { x: 0, y: body.y + body.height - Math.floor(body.height / 3), width, height: Math.floor(body.height / 3) }
  const main: Rect = agent === null ? body
    : wide ? { ...body, width: width - agent.width }
    : { ...body, height: body.height - agent.height }
  const split = wide && input.detail && !input.full
  if (!input.detail) return { split, body, list: main, detail: null, agent, command: height - 1 }
  if (!split) return { split, body, list: null, detail: main, agent, command: height - 1 }
  const detailWidth = Math.round(main.width * input.pane)
  return {
    split, body, agent, command: height - 1,
    list: { ...main, width: main.width - detailWidth },
    detail: { ...main, x: main.x + main.width - detailWidth, width: detailWidth }
  }
}

/** The panels shown, in the order `Tab` walks them: the list, the detail, the agent's pane. */
export const panelsOf = (frame: ReturnType<typeof frameOf>): ReadonlyArray<"list" | "detail" | "agent"> =>
  [frame.list === null ? [] : ["list" as const], frame.detail === null ? [] : ["detail" as const], frame.agent === null ? [] : ["agent" as const]].flat()

/** The panel after `focus` among those shown (the first when `focus` is not shown). */
export const nextPanel = (frame: ReturnType<typeof frameOf>, focus: "list" | "detail" | "agent"): "list" | "detail" | "agent" => {
  const shown = panelsOf(frame)
  const at = shown.indexOf(focus)
  return shown[(at + 1) % shown.length] ?? "list"
}

/** The header's keys: the five most useful of the focused view's entry in the core's key table (src/core/copy.ts's
 *  `keys`), in its order. */
export const headerKeys = <K extends readonly [string, string]>(entry: ReadonlyArray<K>): ReadonlyArray<K> => entry.slice(0, 5)

/** The header's key row in `width` columns: the view's keys, then the frame's own (a key the view already names is
 *  not named twice). When narrow the view's keys drop first, from the last, so the frame's own (quit among them)
 *  stay (guide, The frame, TUI: "the header's keys drop first"). */
export const headerKeyLine = (own: ReadonlyArray<readonly [string, string]>, frame: ReadonlyArray<readonly [string, string]>, width: number): ReadonlyArray<readonly [string, string]> => {
  const fits = (ks: ReadonlyArray<readonly [string, string]>) => displayWidth(` ${ks.map(([k, l]) => `${k} ${l}`).join("   ")}`) <= width - 1
  for (let n = own.length; n >= 0; n--) {
    const line = [...own.slice(0, n), ...frame.filter(([k]) => !own.slice(0, n).some(([o]) => o === k))]
    if (fits(line)) return line
  }
  return frame.slice(-1)
}

/** The Actors list's gutter (ticket 345): the mark (`▌`) and the cursor (`▸`), in place of the mark's column. */
export const GUTTER = 2
/** The most columns the key's column grows to when the list has room to spare. */
export const KEY_MOST = 40

/**
 * The Actors list's columns in `width` terminal columns (ticket 345): the core's `fitHeads` (ticket 422) picks what
 * stays, so the narrow list drops in the design's order (open receipts, version, mode, last activity, turn, then the
 * state columns, the last added first) and never the mark, status, type, key or the sort column; `hiddenNote` names
 * what went. The mark is drawn in the gutter, so its column takes no cells; each other column takes its width and a
 * column's gap, and the key's column takes what is left, up to `KEY_MOST`.
 * Laws: the line fits `width` (or is the columns that always stay); a wider list keeps every column a narrower kept.
 */
export const fitColumns = (heads: ReadonlyArray<Head>, width: number): { readonly kept: ReadonlyArray<Head>; readonly widths: ReadonlyArray<number>; readonly hidden: string | null } => {
  const fitted = fitHeads(heads, width)
  const kept = fitted.filter((h) => h.id !== "mark")
  const widths = kept.map((h) => h.want)
  const used = GUTTER + widths.reduce((a, w) => a + w + 1, 0)
  const key = kept.findIndex((h) => h.id === "key")
  const spare = Math.max(0, width - used)
  return {
    kept,
    widths: widths.map((w, i) => (i === key ? Math.min(Math.max(w, KEY_MOST), w + spare) : w)),
    hidden: hiddenNote(heads, fitted)
  }
}

/**
 * The actor detail's tab strip in `width` columns (ticket 347): each tab's digit and label, the shown one in
 * brackets, its count after it. Where the labels do not fit with two spaces between, one space; then the shown tab's
 * label whole and every other tab its digit (ticket 528, decision 1269); then the digits alone. No label is ever cut
 * mid-word, and the digits always stay.
 * Laws (test/unit/tui/detail-layout.test.ts): the strip fits `width` wherever its digits alone do; a wider strip is
 * never shorter in its labels than a narrower; at every width each label is whole or its digit alone, and the shown
 * tab's is whole wherever it fits beside the other digits.
 */
export const tabStrip = (tabs: ReadonlyArray<{ readonly label: string; readonly selected: boolean; readonly count: string | null }>, width: number): string => {
  const one = (t: (typeof tabs)[number], cut: number | null) => {
    const [digit, ...words] = t.label.split(" ")
    const name = words.join(" ")
    const shown = cut === null ? name : [...name].slice(0, cut).join("")
    const label = `${digit}${shown === "" ? "" : ` ${shown}`}${t.count === null ? "" : ` ${t.count}`}`
    return t.selected ? `[${label}]` : ` ${label} `
  }
  // (ticket 528, decision 1269: never a word cut. Each label whole, two spaces apart, then one; then the selected tab
  //  whole and the others their digits; then every tab its digit. A wider strip never has shorter labels.)
  const tries = [{ cut: "none", gap: "  " }, { cut: "none", gap: " " }, { cut: "others", gap: "" }, { cut: "all", gap: "" }] as const
  for (const { cut, gap } of tries) {
    const line = tabs.map((t) => one(t, cut === "none" || (cut === "others" && t.selected) ? null : 0)).join(gap)
    if (displayWidth(line) <= width) return line
  }
  return truncate(tabs.map((t) => one(t, 0)).join(""), width)
}

/**
 * The actor detail's header in `width` columns (ticket 347, guide §4): its status and title on the first line; its
 * facts on the next, with the write keys on the right where they fit beside them, else on a line of their own
 * (`below`). Below `FOLD_COLUMNS` (`fold`) it keeps turn, mode and version, folds the rest behind `⋯ n`, and the write
 * keys fold into `More`, as the frame's key row still names them. What does not fit its line is cut.
 */
export const detailHeader = (
  s: {
    readonly status: { readonly text: string; readonly asInspected: string | null } | null
    readonly title: string
    readonly facts: ReadonlyArray<{ readonly id: string; readonly label: string; readonly value: string; readonly note: string | null; readonly folds: boolean }>
    readonly actions: ReadonlyArray<{ readonly label: string; readonly key: string | null }>
    readonly more: { readonly label: string }
    readonly fold: boolean
  },
  width: number
): { readonly title: string; readonly left: string; readonly right: string; readonly below: string | null } => {
  const facts = s.fold ? s.facts.filter((f) => !f.folds) : s.facts
  const folded = s.fold ? s.facts.length - facts.length : 0
  const status = s.status === null ? [] : [`${s.status.text}${s.status.asInspected === null ? "" : ` · ${s.status.asInspected}`}`]
  // (escaped and cut by the host's `cell`: the title holds the actor's key)
  const title = [...status, s.title].join("   ")
  // (a fact that folds is named by its label, as the web's menu names it: "receipts 0", "provider sqlite")
  const fact = (f: (typeof facts)[number]) => `${f.folds ? `${f.label.toLowerCase()} ` : ""}${f.value}${f.note === null ? "" : ` (${f.note})`}`
  const left = facts.map(fact).join("   ") + (folded > 0 ? `   ⋯ ${folded}` : "")
  const keys = s.fold ? s.more.label : s.actions.map((a) => (a.key === null ? a.label.toLowerCase() : `${a.key} ${a.label.toLowerCase()}`)).join("  ")
  // (three columns between, one free at the right edge)
  if (displayWidth(left) + 4 + displayWidth(keys) <= width) return { title, left, right: keys, below: null }
  return { title, left: truncate(left, width), right: "", below: truncate(keys, width) }
}

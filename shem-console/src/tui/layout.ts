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
 *   truncated to its field, measured on the escaped form: what every text the terminal draws goes through.
 */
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

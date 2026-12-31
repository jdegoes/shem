// The TUI system tier's pure parts (ticket 333): a frame's facts, the fit rule, and a captured frame as ANSI text.
// No OpenTUI and no Bun, so the unit tier reads recorded frames with them (test/unit/tui/frame-facts.test.ts) and the
// frames helper (frames.ts) applies them to each frame it captures.
//
// A frame is asserted on its facts (the connection, the actors' keys, turns, tallies, the status words), never on its
// pixels; and every frame keeps the mock's fit rule (console/mocks/tui/fit.mjs, the parts a frame of today can break):
// nothing past the width, a box's right border on each of its lines, and no word cut at the edge without `…`.
import { copy } from "../../../src/core/copy.ts"
import { statuses } from "../../../src/core/tokens.ts"
import { codePointWidth } from "../../../src/tui/layout.ts"

/** `text` without its SGR escapes (colour and attributes). */
export const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "")

const WORDS = [...new Set(Object.values(statuses).map((s) => s.word))].sort((a, b) => b.length - a.length)

export interface Facts {
  /** The header's connection word (`connected`, `connecting`, `lost: ...`). */
  readonly connection: string | null
  /** Every actor key the frame shows (`create:...`, `arg:...`), as far as it shows it. */
  readonly ids: ReadonlyArray<string>
  /** Every `turn N`. */
  readonly turns: ReadonlyArray<number>
  /** The tallies: `N actors`, `showing N of M`. */
  readonly tallies: { readonly actors: number | null; readonly showing: readonly [number, number] | null }
  /** The status words drawn, each once, in the order first drawn. */
  readonly statuses: ReadonlyArray<string>
  /** Each table row's facts, by its actor's key as shown (cut with … where its column is narrow), in the order the
   *  rows are drawn: a row's facts are tied to its actor, so two rows that swap a turn or a status differ here. */
  readonly rows: Readonly<Record<string, ReadonlyArray<RowFacts>>>
}

/** One table row's facts: its turn (the TURN column), its status words, and its counts (any other number cell). */
export interface RowFacts {
  readonly turn: number | null
  readonly statuses: ReadonlyArray<string>
  readonly counts: ReadonlyArray<number>
}

/** The tables the console draws: each one's column labels (the copy's), in order, and those a header must have. The
 *  Actors list (ticket 345) draws core's heads, of which a narrow list drops some (ticket 422): a header is read by the
 *  labels it has, so a cell ends where the next drawn column starts. */
export const TABLES: ReadonlyArray<{ readonly columns: ReadonlyArray<string>; readonly needs: ReadonlyArray<string> }> = [
  { columns: Object.values(copy.list.heads).filter((h) => h !== copy.list.heads.mark), needs: ["TYPE", "KEY"] },
  { columns: copy.tail.columns, needs: copy.tail.columns }
]
/** Columns that are no fact of a row: the time and the activity, which move on their own. */
const UNREAD = new Set(["TIME", "LAST ACTIVITY", "TYPE", "WIRE", "METHOD", "HANDLE"])

const KEY = /\b(?:create|arg):[^\s│]*/

/** The status words of a cell. */
const wordsOf = (text: string): ReadonlyArray<string> =>
  WORDS.filter((w) => new RegExp(`(?:^|[\\s✓✗✘!◆●·↪⑂‖⏸◷⚠■○◐◌])${w}\\b`).test(text))

/** Each row's facts from its cells, under `columns`; a row without a key is left out. */
export const rowsFromCells = (columns: ReadonlyArray<string>, cells: ReadonlyArray<ReadonlyArray<string>>): Record<string, ReadonlyArray<RowFacts>> => {
  const out: Record<string, Array<RowFacts>> = {}
  for (const row of cells) {
    const key = row.map((c) => KEY.exec(c)?.[0]).find((k) => k !== undefined)
    if (key === undefined) continue
    let turn: number | null = null
    const words: Array<string> = [], counts: Array<number> = []
    for (const [i, c] of row.entries()) {
      const column = columns[i] ?? ""
      if (column === "TURN") { turn = /^\d+$/.test(c.trim()) ? Number(c.trim()) : null; continue }
      if (UNREAD.has(column) || KEY.test(c)) continue
      words.push(...wordsOf(c))
      if (/^\d+$/.test(c.trim())) counts.push(Number(c.trim()))
    }
    ;(out[key] ??= []).push({ turn, statuses: words, counts })
  }
  return out
}

/** A terminal frame's table: its rows' cells, cut at the columns' positions in its header line. */
export const tableOf = (frame: string): { readonly columns: ReadonlyArray<string>; readonly cells: ReadonlyArray<ReadonlyArray<string>> } | null => {
  const lines = plain(frame).split("\n").map((l) => [...l])
  for (const [y, l] of lines.entries()) {
    const text = l.join("")
    for (const table of TABLES) {
      const starts: Array<number> = [], columns: Array<string> = []
      let from = 0
      for (const c of table.columns) {
        const at = text.slice(from).search(new RegExp(`(?<![A-Z])${c}(?![A-Z])`))
        if (at < 0) continue
        columns.push(c); starts.push([...text.slice(0, from + at)].length); from = from + at + c.length
      }
      if (!table.needs.every((c) => columns.includes(c))) continue
      const cells: Array<ReadonlyArray<string>> = []
      for (const row of lines.slice(y + 1)) {
        const r = row.join("")
        if (!/[\p{L}\p{N}]/u.test(r) || /^[└┌]/.test(r)) break
        cells.push(starts.map((s, i) => row.slice(s, i + 1 < starts.length ? starts[i + 1] : row.length).join("").replace(/│\s*$/, "").trim()))
      }
      return { columns, cells }
    }
  }
  return null
}

/** The facts of a frame, in colour (SGR escapes) or without. */
export const factsOf = (frame: string): Facts => {
  const text = plain(frame)
  const lines = text.split("\n")
  const connection = /\b(connected|connecting|lost(?::[^\n]*?)?)\s*$/m.exec(lines[0] ?? "")?.[1]?.trim() ?? null
  const ids = [...text.matchAll(/\b(?:create|arg):[^\s│]*/g)].map((m) => m[0])
  const turns = [...text.matchAll(/\bturn (\d+)\b/g)].map((m) => Number(m[1]))
  const showing = /\bshowing (\d+) of (\d+)\b/.exec(text)
  const actors = /(?:^|[\s│])(\d+) actors\b/.exec(text) ?? (showing === null ? null : /\bof (\d+) actors\b/.exec(text))
  const found: Array<string> = []
  for (const l of lines.slice(1)) for (const w of WORDS) if (new RegExp(`(?:^|[\\s✓✘!◆●·↪‖◷⚠■○◐◌])${w}\\b`).test(l) && !found.includes(w)) found.push(w)
  const table = tableOf(frame)
  return {
    rows: table === null ? {} : rowsFromCells(table.columns, table.cells),
    connection, ids, turns,
    tallies: { actors: actors === null ? null : Number(actors[1]), showing: showing === null ? null : [Number(showing[1]), Number(showing[2])] },
    statuses: found
  }
}

const BOX = /[│┃║]/
const LETTER = /[\p{L}\p{N}]/u

/** A line's cells, by column: a wide character takes two, the second an empty filler (as the terminal draws it, so a
 *  border after a wide character is found in its column; ticket 337). */
const columnsOf = (line: string): ReadonlyArray<string> =>
  [...line].flatMap((c) => (codePointWidth(c.codePointAt(0)!) === 2 ? [c, ""] : [c]))

/** What breaks the fit rule in a frame drawn at `width` columns; empty when it fits. */
export const misfits = (frame: string, width: number): ReadonlyArray<string> => {
  const lines = plain(frame).split("\n")
  const out: Array<string> = []
  for (const [y, l] of lines.entries()) {
    const cells = columnsOf(l)
    if (cells.length > width) out.push(`line ${y}: ${cells.length} columns, past the width ${width}: ${l}`)
  }
  // a box: a line starting ┌ ... ┐; each line down to its └ has its right border in the ┐'s column
  for (const [y, l] of lines.entries()) {
    const cells = columnsOf(l)
    const left = cells.indexOf("┌"), right = cells.lastIndexOf("┐")
    if (left < 0 || right < 0) continue
    for (let b = y + 1; b < lines.length; b++) {
      const row = columnsOf(lines[b]!)
      if (row[left] === "└") break
      if (!BOX.test(row[right] ?? "")) { out.push(`line ${b}: no right border at ${right} (the box at ${left},${y})`); break }
      // a word cut at the box's edge: a letter against the border with a letter before it (fit() ends a cut with …)
      if (LETTER.test(row[right - 1] ?? "") && LETTER.test(row[right - 2] ?? "")) out.push(`line ${b}: a word cut at the edge: ${row.slice(Math.max(0, right - 12), right + 1).join("")}`)
    }
  }
  return out
}

/** The span shapes a captured OpenTUI frame holds (`captureSpans()`), as far as ANSI needs them. */
export interface SpanLike {
  readonly text: string
  readonly fg: { readonly intent: "rgb" | "indexed" | "default"; readonly slot?: number | null }
  readonly attributes: number
}

/** OpenTUI's attribute bits (TextAttributes), the ones ANSI draws here. */
export const BOLD = 1, INVERSE = 1 << 5

/** A captured frame as the ANSI text a terminal would show (SGR for colour, bold and reverse video). */
export const ansiOf = (lines: ReadonlyArray<{ readonly spans: ReadonlyArray<SpanLike> }>): string =>
  lines.map((l) => l.spans.map((s) => {
    const codes = [
      ...(s.attributes & BOLD ? ["1"] : []),
      ...(s.attributes & INVERSE ? ["7"] : []),
      ...(s.fg.intent === "indexed" && typeof s.fg.slot === "number" ? [`38;5;${s.fg.slot}`] : [])
    ]
    return codes.length === 0 ? s.text : `\x1b[${codes.join(";")}m${s.text}\x1b[0m`
  }).join("").trimEnd()).join("\n")

/** How a key the terminal shows (cut with … where its column is narrow) is bound to one of a screen's full keys. */
export type KeyMatch =
  | { readonly _tag: "Unique"; readonly key: string }
  | { readonly _tag: "None" }
  | { readonly _tag: "Ambiguous"; readonly keys: ReadonlyArray<string> }
  | { readonly _tag: "TooShort"; readonly key: string; readonly needs: number; readonly has: number; readonly against: string }

/**
 * Binds `shown` to one of `candidates` (the rows' full keys): a whole key matches itself only; a cut one only when it
 * prefixes exactly one candidate, and is at least as long as the shortest prefix that tells that key apart from every
 * other key on the screen (`screen`: the candidates and any other key drawn there). Anything else is no binding:
 * a cut that prefixes more than one candidate is ambiguous, and one too short to tell its key apart from another key
 * on the screen could bind a row to the wrong actor.
 */
export const matchKey = (shown: string, candidates: ReadonlyArray<string>, screen: ReadonlyArray<string> = candidates): KeyMatch => {
  const cut = shown.endsWith("…")
  const prefix = cut ? shown.slice(0, -1) : shown
  const hits = [...new Set(candidates.filter((k) => (cut ? k.startsWith(prefix) : k === shown)))]
  if (hits.length === 0) return { _tag: "None" }
  if (hits.length > 1) return { _tag: "Ambiguous", keys: hits }
  const key = hits[0]!
  if (!cut) return { _tag: "Unique", key }
  const common = (a: string, b: string) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i }
  let needs = 0, against = ""
  for (const other of new Set([...candidates, ...screen])) {
    if (other === key) continue
    const n = Math.min(key.length, common(key, other) + 1)
    if (n > needs) { needs = n; against = other }
  }
  return [...prefix].length < needs ? { _tag: "TooShort", key, needs, has: [...prefix].length, against } : { _tag: "Unique", key }
}

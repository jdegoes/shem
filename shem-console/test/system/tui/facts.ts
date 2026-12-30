// The TUI system tier's pure parts (ticket 333): a frame's facts, the fit rule, and a captured frame as ANSI text.
// No OpenTUI and no Bun, so the unit tier reads recorded frames with them (test/unit/tui/frame-facts.test.ts) and the
// frames helper (frames.ts) applies them to each frame it captures.
//
// A frame is asserted on its facts (the connection, the actors' keys, turns, tallies, the status words), never on its
// pixels; and every frame keeps the mock's fit rule (console/mocks/tui/fit.mjs, the parts a frame of today can break):
// nothing past the width, a box's right border on each of its lines, and no word cut at the edge without `…`.
import { statuses } from "../../../src/core/tokens.ts"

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
  return {
    connection, ids, turns,
    tallies: { actors: actors === null ? null : Number(actors[1]), showing: showing === null ? null : [Number(showing[1]), Number(showing[2])] },
    statuses: found
  }
}

const BOX = /[│┃║]/
const LETTER = /[\p{L}\p{N}]/u

/** What breaks the fit rule in a frame drawn at `width` columns; empty when it fits. */
export const misfits = (frame: string, width: number): ReadonlyArray<string> => {
  const lines = plain(frame).split("\n")
  const out: Array<string> = []
  for (const [y, l] of lines.entries()) {
    const cells = [...l]
    if (cells.length > width) out.push(`line ${y}: ${cells.length} columns, past the width ${width}: ${l}`)
  }
  // a box: a line starting ┌ ... ┐; each line down to its └ has its right border in the ┐'s column
  for (const [y, l] of lines.entries()) {
    const cells = [...l]
    const left = cells.indexOf("┌"), right = cells.lastIndexOf("┐")
    if (left < 0 || right < 0) continue
    for (let b = y + 1; b < lines.length; b++) {
      const row = [...lines[b]!]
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

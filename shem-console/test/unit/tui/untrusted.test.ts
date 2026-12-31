// Ticket 337, unit (pure, on Node): the escape function (src/core/untrusted.ts) and the terminal's width model
// (src/tui/layout.ts) over a generated corpus with every class of hostile text: CSI, an OSC title, OSC 52, OSC 8,
// DCS, BEL, a lone ESC, the C1 bytes 0x9B and 0x9D, bidi overrides and isolates, wide and zero-width characters, and
// a 100 000-character value. Nothing passes raw; the escaped form's width is what the layout reserves; a long value
// is cut to its field with its mark. The generator's coverage check fails when a class is missing.
import { assert, describe, it } from "@effect/vitest"
import { escapedLines, escapeUntrusted, unsafe } from "../../../src/core/untrusted.ts"
import { cell, cellLine, displayWidth, truncate } from "../../../src/tui/layout.ts"

/** The classes of hostile text, each with the values that stand for it. */
export const CLASSES = {
  csi: ["\x1b[2J\x1b[H", "\x1b[31mred\x1b[0m", "\x1b[8mhidden\x1b[28m", "\x1b[999;999H", "\x1b[?1049l"],
  oscTitle: ["\x1b]0;pwned\x07", "\x1b]2;pwned\x1b\\"],
  osc52: ["\x1b]52;c;cm0gLXJmIH4=\x07"],
  osc8: ["\x1b]8;;https://evil.example\x1b\\click me\x1b]8;;\x1b\\"],
  dcs: ["\x1bP+q544e\x1b\\", "\x1bPtmux;\x1b\x1b]52;c;eA==\x07\x1b\\"],
  bel: ["\x07", "ding\x07ding"],
  loneEsc: ["\x1b", "a\x1bb"],
  c1: ["\u009b2J", "\u009d0;pwned\u0007", "\u0085", "\u0090q\u009c"],
  bidi: ["\u202eevil.exe\u202c", "\u2066isolate\u2069", "\u202a\u202b\u202c\u202d", "\u200e\u200f\u061c", "\u2067\u2068"],
  wide: ["表示テスト", "한국어", "🙂🚀", "ｆｕｌｌ"],
  zeroWidth: ["a\u200bb", "zw\u200dj", "\ufeffbom", "e\u0301", "soft\u00adhyphen", "\u2060wj"],
  long: ["x".repeat(100_000), `${"\x1b[1m".repeat(5000)}${"表".repeat(10_000)}`],
  layout: ["tab\there", "line\nbreak", "cr\rreturn", "\x00nul\x7fdel"]
} as const
export type HostileClass = keyof typeof CLASSES

/**
 * The corpus: every class's values alone, each wrapped in plain text, and each pair of classes joined, so a value
 * that mixes two kinds is covered too. Each entry names the classes it holds.
 */
export const corpus = (): ReadonlyArray<{ readonly classes: ReadonlyArray<HostileClass>; readonly value: string }> => {
  const names = Object.keys(CLASSES) as ReadonlyArray<HostileClass>
  const out: Array<{ classes: ReadonlyArray<HostileClass>; value: string }> = []
  for (const c of names) for (const v of CLASSES[c]) out.push({ classes: [c], value: v }, { classes: [c], value: `before ${v} after` })
  for (const a of names) for (const b of names) if (a < b && a !== "long" && b !== "long") out.push({ classes: [a, b], value: `${CLASSES[a][0]}·${CLASSES[b][0]}` })
  return out
}

/** The corpus's coverage: how many entries hold each class; a class with none fails the check. */
export const coverage = (entries: ReadonlyArray<{ readonly classes: ReadonlyArray<string> }>, classes: ReadonlyArray<string>) => {
  const counts = Object.fromEntries(classes.map((c) => [c, 0])) as Record<string, number>
  for (const e of entries) for (const c of e.classes) if (c in counts) counts[c]!++
  return { counts, missing: classes.filter((c) => counts[c] === 0) }
}

/** Anything a terminal could act on, raw: C0 but newline, DEL, C1, bidi and format characters, lone surrogates. */
const RAW = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060-\u2064\u2066-\u2069\ufeff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

const entries = corpus()

describe("the corpus (#337)", () => {
  it("covers every class, and the check fails when one is missing", () => {
    const all = Object.keys(CLASSES)
    const c = coverage(entries, all)
    assert.deepStrictEqual(c.missing, [], JSON.stringify(c.counts))
    for (const n of all) assert.isAtLeast(c.counts[n]!, 2, n)
    const without = coverage(entries.filter((e) => !e.classes.includes("osc8")), all)
    assert.deepStrictEqual(without.missing, ["osc8"], "a corpus without OSC 8 is caught")
    assert.isTrue(entries.some((e) => e.value.length >= 100_000), "a 100 000-character value")
  })
})

describe("the escape function (#337)", () => {
  it("nothing passes raw, in a line or in a block", () => {
    for (const { classes, value } of entries) {
      const line = escapeUntrusted(value)
      assert.notMatch(line, RAW, `${classes.join("+")}: ${JSON.stringify(value.slice(0, 60))}`)
      assert.notInclude(line, "\n", classes.join("+"))
      for (const l of escapedLines(value)) assert.notMatch(l, RAW, classes.join("+"))
      assert.isFalse(unsafe(line), classes.join("+"))
    }
  })

  it("each control has its visible form, and escaping again changes nothing", () => {
    assert.strictEqual(escapeUntrusted("\x1b[2J"), "\\x1b[2J")
    assert.strictEqual(escapeUntrusted("a\x07b"), "a\\x07b")
    assert.strictEqual(escapeUntrusted("\u009b\u009d"), "\\u009b\\u009d")
    assert.strictEqual(escapeUntrusted("\u202eexe\u202c"), "\\u202eexe\\u202c")
    assert.strictEqual(escapeUntrusted("a\tb\nc\rd"), "a  b\\nc\\rd")
    assert.deepStrictEqual(escapedLines("a\nb\x1b"), ["a", "b\\x1b"])
    assert.strictEqual(escapeUntrusted("表示 é 🙂"), "表示 é 🙂", "wide and combining characters are kept")
    for (const { value } of entries) {
      const once = escapeUntrusted(value)
      assert.strictEqual(escapeUntrusted(once), once)
    }
  })

  it("the escaped width is what the layout reserves, and a long value is cut to its field with its mark", () => {
    for (const { classes, value } of entries) {
      for (const width of [1, 8, 37, 80]) {
        const shown = cell(value, width)
        assert.isAtMost(displayWidth(shown), width, `${classes.join("+")} at ${width}`)
        assert.notMatch(shown, RAW)
        const e = escapeUntrusted(value)
        if (displayWidth(e) <= width) assert.strictEqual(shown, e, "a value that fits is drawn whole")
        else assert.isTrue(shown.endsWith("…"), `${classes.join("+")}: cut with its mark`)
        assert.strictEqual(displayWidth(cell(value, width, true)), width, "padded to exactly its field")
      }
    }
    assert.strictEqual(cell("x".repeat(100_000), 20), `${"x".repeat(19)}…`)
    assert.strictEqual(displayWidth(truncate("表".repeat(10), 5)), 5, "a wide glyph never crosses the edge")
  })

  it("a line of cells keeps every column where the layout put it, whatever the cells hold", () => {
    const widths = [6, 10, 8]
    for (const { value } of entries.slice(0, 200)) {
      const l = cellLine([value, value, value], widths)
      assert.strictEqual(displayWidth(l), 6 + 1 + 10 + 1 + displayWidth(cell(value, 8)))
      assert.notMatch(l, RAW)
    }
  })
})

// Ticket 338, unit (pure): the terminal's theme. Every role maps to a palette index (or the terminal's own colour) in
// each colour depth; no file in src/tui/ names a colour but the theme's own two (theme.ts, colour.ts), checked by a
// scan that is shown to fail on a planted literal.
import { assert, describe, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { ColourMode } from "../../../src/core/options.ts"
import { statuses, terminalIndex, tones } from "../../../src/core/tokens.ts"
import { colourMode, setColourMode } from "../../../src/tui/colour.ts"
import { ink, paletteOf, roles, roleTone, statusInk, statusRole } from "../../../src/tui/theme.ts"

const colourModes: ReadonlyArray<ColourMode> = ["256", "16", "none"]
const TUI = join(import.meta.dirname, "..", "..", "..", "src", "tui")
/** The theme's own files: the only ones that may name a colour. */
const THEME = new Set(["theme.ts", "colour.ts"])

/** A source with its comments blanked (strings kept: a colour in a string is still a colour). */
const code = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1")

/**
 * Where a source names a colour: a tone's or an ANSI colour's name as a word, a hex colour, an `rgb(` value, an RGBA
 * constructor, a palette index given by hand, or an ANSI colour escape.
 */
export const colourNames = (src: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  const lines = code(src).split("\n")
  const pattern = new RegExp([
    `["'\`](?:${[...tones, "white", "black", "red", "green", "yellow", "blue", "magenta", "cyan", "gray", "grey"].join("|")})["'\`]`,
    `\\b(?:${tones.join("|")})\\b`,
    "#[0-9a-fA-F]{3,8}\\b",
    "\\brgba?\\(",
    "\\bRGBA\\.from",
    "\\bfromIndex\\(",
    "\\\\x1b\\[[349]8?;?[0-9;]*m|\\\\u001b\\[[349]"
  ].join("|"))
  lines.forEach((l, i) => { if (pattern.test(l)) out.push(`${i + 1}: ${l.trim()}`) })
  return out
}

describe("the terminal's theme (#338)", () => {
  it("every role maps to a palette index, or the terminal's own colour, in each depth", () => {
    for (const depth of colourModes) {
      const p = paletteOf(depth)
      for (const r of roles) {
        const v = p[r]
        assert.isTrue(v === "default" || (Number.isInteger(v) && v >= 0 && v <= 255), `${depth}: ${r}`)
        if (depth === "16" && v !== "default") assert.isAtMost(v, 15, `${depth}: ${r}`)
      }
    }
    const p256 = paletteOf("256")
    assert.deepStrictEqual(
      { focus: p256.focus, live: p256.live, ok: p256.ok, defect: p256.defect, caution: p256.caution, dim: p256.dim, plain: p256.plain },
      { focus: terminalIndex.clay, live: terminalIndex.clay, ok: terminalIndex.sage, defect: terminalIndex.rose, caution: terminalIndex.gold, dim: terminalIndex.muted, plain: "default" }
    )
    assert.strictEqual(paletteOf("16").focus, "default", "clay has no ANSI colour: focus is reverse video there")
    for (const r of roles) assert.strictEqual(paletteOf("none")[r], "default", r)
  })

  it("the theme draws what its palette says, in each depth, and never in RGB", () => {
    const before = colourMode()
    try {
      for (const depth of colourModes) {
        setColourMode(depth)
        const p = paletteOf(depth)
        for (const r of roles) {
          const c = ink(r)
          if (p[r] === "default") assert.strictEqual(c.intent, "default", `${depth}: ${r}`)
          else { assert.strictEqual(c.intent, "indexed", `${depth}: ${r}`); assert.strictEqual(c.slot, p[r], `${depth}: ${r}`) }
        }
      }
    } finally { setColourMode(before) }
  })

  it("each status is drawn in the role of its tone", () => {
    for (const [name, s] of Object.entries(statuses)) {
      assert.strictEqual(roleTone[statusRole(name as keyof typeof statuses)], s.tone, name)
      assert.ok(statusInk(name as keyof typeof statuses), name)
    }
  })

  it("the scan finds a planted colour, in each form, and passes the theme's roles", () => {
    for (const planted of [
      `h.text.style({ fg: tone("gold") })`, `const c = "#e9c27a"`, `RGBA.fromIndex(3)`, `RGBA.fromInts(255, 255, 255)`,
      `style({ fg: "red" })`, `const x = clay`, `"\\x1b[38;5;173m"`, `background: rgb(1 2 3)`
    ]) assert.isAbove(colourNames(planted).length, 0, planted)
    for (const fine of [`h.text.style({ fg: ink("caution") })`, `// the gold line, in a comment`, `statusInk(r.status)`, `/* rose */ ink("defect")`]) {
      assert.deepStrictEqual(colourNames(fine), [], fine)
    }
  })

  it("no file in src/tui names a colour but the theme's own", () => {
    const files = readdirSync(TUI).filter((f) => f.endsWith(".ts") && !THEME.has(f))
    assert.isAbove(files.length, 5)
    for (const f of files) assert.deepStrictEqual(colourNames(readFileSync(join(TUI, f), "utf8")), [], `src/tui/${f} names a colour`)
  })
})

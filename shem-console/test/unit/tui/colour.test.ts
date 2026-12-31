// Ticket 333, unit: the terminal's colour mode, read from the environment and the flags (src/core/options.ts), and
// what each mode draws (src/tui/colour.ts): 256 by palette index with clay for focus; 16 with no index past 15 and
// focus in reverse video; none with no colour at all. Ticket 394: in every mode plain text is the terminal's default
// foreground (OpenTUI's "default" intent, ESC[39m), never an RGB value, and a tone the mode has no colour for is too.
import { assert, describe, it } from "@effect/vitest"
import { RGBA, TextAttributes } from "@opentui/core"
import { colourModeOf, parseOptions } from "../../../src/core/options.ts"
import { terminalIndex, type Tone } from "../../../src/core/tokens.ts"
import { focus, plain, plainCells, rendererOptions, setColourMode, terminalEnvironment, terminalOptions, tone } from "../../../src/tui/colour.ts"

describe("the colour mode", () => {
  it("is read from NO_COLOR, --no-color, SHEM_CONSOLE_COLORS, COLORTERM and TERM", () => {
    assert.strictEqual(colourModeOf({ NO_COLOR: "1", TERM: "xterm-256color" }), "none")
    assert.strictEqual(colourModeOf({ NO_COLOR: "", TERM: "xterm-256color" }), "256", "an empty NO_COLOR is unset (no-color.org)")
    assert.strictEqual(colourModeOf({ TERM: "xterm-256color" }, true), "none")
    assert.strictEqual(colourModeOf({ SHEM_CONSOLE_COLORS: "16", TERM: "xterm-256color" }), "16")
    assert.strictEqual(colourModeOf({ COLORTERM: "truecolor", TERM: "xterm" }), "256")
    assert.strictEqual(colourModeOf({ TERM: "xterm" }), "16")
    assert.strictEqual(colourModeOf({ TERM: "dumb" }), "none")
    assert.strictEqual(parseOptions(["--url", "http://x", "--no-color"], { TERM: "xterm-256color" }).colour, "none")
    assert.strictEqual(parseOptions(["--url", "http://x"], { TERM: "xterm-256color" }).colour, "256")
  })

  it("each mode's colours", () => {
    const tones = Object.keys(terminalIndex) as Array<Tone>
    try {
      setColourMode("256")
      for (const t of tones) assert.strictEqual(tone(t)?.slot, terminalIndex[t])
      assert.strictEqual(focus().fg?.slot, terminalIndex.clay)
      assert.strictEqual(focus().attributes & TextAttributes.INVERSE, 0)
      setColourMode("16")
      for (const t of tones) assert.isTrue(tone(t).intent === "default" || tone(t).slot <= 15, t)
      assert.strictEqual(tone("clay").intent, "default", "clay has no ANSI colour: the terminal's own")
      assert.strictEqual(tone("sage")?.slot, 2)
      assert.notStrictEqual(focus().attributes & TextAttributes.INVERSE, 0)
      setColourMode("none")
      for (const t of tones) assert.strictEqual(tone(t).intent, "default", t)
      assert.strictEqual(focus().fg.intent, "default")
      assert.notStrictEqual(focus().attributes & TextAttributes.INVERSE, 0)
    } finally { setColourMode("256") }
  })

  it("each mode's default foreground is the terminal's, not an RGB value (ticket 394)", () => {
    const tones = Object.keys(terminalIndex) as Array<Tone>
    try {
      for (const m of ["256", "16", "none"] as const) {
        setColourMode(m)
        assert.strictEqual(plain().intent, "default", m)
        for (const t of tones) assert.notStrictEqual(tone(t).intent, "rgb", `${m}: ${t}`)
        assert.notStrictEqual(focus().fg.intent, "rgb", m)
      }
    } finally { setColourMode("256") }
  })

  it("the frame's post-process puts every RGB cell in the default foreground, and leaves the rest (ticket 394)", () => {
    const cells = [RGBA.fromInts(255, 255, 255), RGBA.fromIndex(173), RGBA.defaultForeground(), RGBA.fromHex("#336699"), RGBA.fromIndex(2)]
    const fg = new Uint16Array(cells.length * 4)
    cells.forEach((c, i) => fg.set(c.buffer, i * 4))
    plainCells({ buffers: { fg } })
    const after = cells.map((_, i) => new RGBA(fg.subarray(i * 4, i * 4 + 4)))
    assert.deepStrictEqual(after.map((c) => c.intent), ["default", "indexed", "default", "default", "indexed"])
    assert.deepStrictEqual(after.map((c) => c.slot), [0, 173, 0, 0, 2])
    assert.deepStrictEqual(rendererOptions.postProcessFns, [plainCells])
  })

  it("OpenTUI is told the terminal takes palette indices in 256 and 16 colours, so it writes no RGB for them (ticket 394)", () => {
    const bare = { TERM: "xterm", HOME: "/h", UNSET: undefined }
    assert.strictEqual(terminalEnvironment(bare, "256").TERM, "xterm-256color")
    assert.strictEqual(terminalEnvironment(bare, "16").TERM, "xterm-256color")
    assert.strictEqual(terminalEnvironment(bare, "none").TERM, "xterm", "no colour: left as it is")
    assert.strictEqual(terminalEnvironment({ TERM: "screen-256color" }, "16").TERM, "screen-256color", "a 256-colour TERM is kept")
    assert.strictEqual(terminalEnvironment(bare, "256").HOME, "/h", "the rest of the environment is kept")
    assert.isFalse("UNSET" in terminalEnvironment(bare, "256"))
    const options = terminalOptions({ TERM: "xterm" })
    assert.deepStrictEqual(options.postProcessFns, [plainCells])
    assert.strictEqual(options.environment?.TERM, "xterm-256color", "the process's mode (256 here) decides")
  })
})

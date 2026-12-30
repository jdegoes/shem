// Ticket 333, unit: the terminal's colour mode, read from the environment and the flags (src/core/options.ts), and
// what each mode draws (src/tui/colour.ts): 256 by palette index with clay for focus; 16 with no index past 15 and
// focus in reverse video; none with no colour at all.
import { assert, describe, it } from "@effect/vitest"
import { TextAttributes } from "@opentui/core"
import { colourModeOf, parseOptions } from "../../../src/core/options.ts"
import { terminalIndex, type Tone } from "../../../src/core/tokens.ts"
import { focus, setColourMode, tone } from "../../../src/tui/colour.ts"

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
      for (const t of tones) assert.isTrue(tone(t) === undefined || tone(t)!.slot! <= 15, t)
      assert.strictEqual(tone("clay"), undefined, "clay has no ANSI colour")
      assert.strictEqual(tone("sage")?.slot, 2)
      assert.notStrictEqual(focus().attributes & TextAttributes.INVERSE, 0)
      setColourMode("none")
      for (const t of tones) assert.strictEqual(tone(t), undefined, t)
      assert.strictEqual(focus().fg, undefined)
      assert.notStrictEqual(focus().attributes & TextAttributes.INVERSE, 0)
    } finally { setColourMode("256") }
  })
})

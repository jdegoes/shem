// Ticket 333, unit: the fact extractor (test/system/tui/facts.ts) reads recorded frames of the real TUI (captured
// by the frames helper at 80×24, as a terminal shows them: test/unit/tui/recorded/*.ansi) for their connection,
// actor ids, turns and tallies, the same in 256 colours and under NO_COLOR; and the fit rule finds a line past the
// width, a missing right border and a word cut at the edge.
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { factsOf, matchKey, misfits, plain } from "../../system/tui/facts.ts"

const recorded = (name: string) => readFileSync(join(import.meta.dirname, "recorded", `${name}.ansi`), "utf8")

describe("a frame's facts", () => {
  for (const screen of ["list", "actor"]) {
    const colour = recorded(`${screen}-256`), none = recorded(`${screen}-no-color`)
    it(`${screen}: the colour frame draws by palette index, the NO_COLOR one by none, and their facts agree`, () => {
      assert.match(colour, /\x1b\[[0-9;]*38;5;\d+m/)
      assert.notMatch(none, /38;5;/)
      assert.deepStrictEqual(factsOf(colour), factsOf(none))
      assert.strictEqual(plain(colour), plain(none), "the same text")
    })
  }

  it("the list: connected, five actors, each one's key", () => {
    const f = factsOf(recorded("list-256"))
    assert.strictEqual(f.connection, "connected")
    assert.strictEqual(f.tallies.actors, 5)
    assert.strictEqual(f.tallies.showing, null)
    assert.strictEqual(f.ids.length, 5)
    for (const id of f.ids) assert.match(id, /^create:[0-9a-f-]+…?$/, "a key, cut with … where its column is narrow")
  })

  it("the list's rows: each one's turn, tied to its key", () => {
    for (const n of ["list-256", "list-no-color"]) {
      const f = factsOf(recorded(n))
      assert.deepStrictEqual(Object.keys(f.rows), [...new Set(f.ids)], `${n}: a row per key, in order`)
      for (const rows of Object.values(f.rows)) assert.deepStrictEqual(rows, [{ turn: 2, statuses: [], counts: [] }], n)
    }
  })

  it("the tail's rows: each event's end, tied to its actor, two rows of one actor in order", () => {
    const f = factsOf([
      "  shem console   ● connected",
      " p pause",
      "┌───────────────────────────────────────────────────────────────────────────┐",
      "│● live   showing 3 of 3                                                    │",
      "│  TIME         ACTOR                    WIRE    METHOD   HANDLE   END      │",
      "│  10:00:00.001 order arg:{\"id\":\"o-1\"}     invoke  pay      —        —        │",
      "│  10:00:00.002 order arg:{\"id\":\"o-1\"}     end     pay      —        ■ interrupted│",
      "│  10:00:00.003 order create:b             end     add      —        ✓ ok     │",
      "└───────────────────────────────────────────────────────────────────────────┘"
    ].join("\n"))
    assert.deepStrictEqual(f.rows, {
      "arg:{\"id\":\"o-1\"}": [{ turn: null, statuses: [], counts: [] }, { turn: null, statuses: ["interrupted"], counts: [] }],
      "create:b": [{ turn: null, statuses: ["ok"], counts: [] }]
    })
  })

  it("the detail: its key, and its turn", () => {
    const f = factsOf(recorded("actor-no-color"))
    assert.strictEqual(f.connection, "connected")
    assert.strictEqual(new Set(f.ids).size, 1)
    assert.isAbove(f.turns.length, 0)
    assert.strictEqual(new Set(f.turns).size, 1)
  })

  it("tallies, status words and a lost connection, from a frame written here", () => {
    const f = factsOf([
      "  shem console   ✘ lost: no answer",
      " p pause   j k move",
      "┌────────────────────────────────────┐",
      "│● live   showing 2 of 40            │",
      "│  call   create:a   turn 3   ✓ ok   │",
      "│  call   arg:{\"id\":\"o-1\"}   ✘ defect│",
      "└────────────────────────────────────┘"
    ].join("\n"))
    assert.strictEqual(f.connection, "lost: no answer")
    assert.deepStrictEqual(f.tallies.showing, [2, 40])
    assert.deepStrictEqual(f.turns, [3])
    assert.deepStrictEqual(f.ids, ["create:a", "arg:{\"id\":\"o-1\"}"])
    assert.deepStrictEqual(f.statuses, ["live", "ok", "defect"])
  })
})

describe("the fit rule", () => {
  it("a recorded frame fits its 80 columns", () => {
    for (const n of ["list-256", "list-no-color", "actor-256", "actor-no-color"]) assert.deepStrictEqual(misfits(recorded(n), 80), [], n)
  })
  it("finds a line past the width, a missing right border and a cut word", () => {
    assert.match(misfits("abcdef", 5).join(), /past the width 5/)
    assert.match(misfits("┌───┐\n│ab │\n│abc \n└───┘", 5).join(), /no right border/)
    assert.match(misfits("┌───┐\n│abc│\n└───┘", 5).join(), /a word cut at the edge/)
    assert.deepStrictEqual(misfits("┌───┐\n│ab…│\n└───┘", 5), [], "a cut that says so")
  })
})

describe("binding a cut key to one actor (matchKey)", () => {
  const a = `arg:{"owner":"pairs-1-tail"}`, b = `arg:{"owner":"pairs-2-tail"}`, c = "create:abc"
  it("unique: a cut that prefixes one key, past the part it shares with every other", () => {
    assert.deepStrictEqual(matchKey(`arg:{"owner":"pairs-1…`, [a, b, c]), { _tag: "Unique", key: a })
    assert.deepStrictEqual(matchKey(c, [a, b, c]), { _tag: "Unique", key: c }, "a whole key matches itself")
    assert.deepStrictEqual(matchKey("create:ab", [a, b, c]), { _tag: "None" }, "a whole key is never a prefix")
    assert.deepStrictEqual(matchKey("create:x…", [a, b, c]), { _tag: "None" })
  })
  it("ambiguous: a cut that prefixes two keys names both", () => {
    assert.deepStrictEqual(matchKey(`arg:{"owner":"pairs-…`, [a, b, c]), { _tag: "Ambiguous", keys: [a, b] })
  })
  it("too short: a cut that prefixes one row's key but not past another key drawn on the screen", () => {
    // (b is drawn on the screen, in the breadcrumb, though not as a row)
    assert.deepStrictEqual(matchKey(`arg:{"owner":"pairs-…`, [a, c], [a, b, c]), { _tag: "TooShort", key: a, needs: 21, has: 20, against: b })
    assert.deepStrictEqual(matchKey(`arg:{"owner":"pairs-1…`, [a, c], [a, b, c]), { _tag: "Unique", key: a })
  })
})


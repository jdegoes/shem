// Decisions 951 and 953, unit: DECISIONS.md's numbers stay unique, and the blocks it reserves for the console's parallel
// build branches hold. Beside the conflict-marker gate, so a collision fails at merge instead of reaching main.
// Each `## N. ...` heading's number appears once; a heading in 960 to 1019 sits in a reserved block, and its entry
// names one of that block's tickets (a branch's decisions are about the tickets it builds). Decision 693 left 509 to
// 516 doubled (main's, then ticket 32's), so those eight may appear twice and no more. In jdegoes/shem, which holds
// `code/` alone, there is no DECISIONS.md and nothing to check.
import { assert, describe, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** Decision 951's blocks: the numbers, the branch, and the tickets its entries are about. */
export const BLOCKS: ReadonlyArray<{ readonly from: number; readonly to: number; readonly branch: string; readonly tickets: ReadonlyArray<number> }> = [
  { from: 960, to: 969, branch: "console-tui-host", tickets: [336, 337, 338, 339, 340, 394] },
  { from: 970, to: 979, branch: "console-web-frame", tickets: [195, 198] },
  { from: 980, to: 989, branch: "console-web-connect", tickets: [197] },
  { from: 990, to: 999, branch: "console-core-live", tickets: [275] },
  { from: 1000, to: 1009, branch: "shem-404", tickets: [404] },
  { from: 1010, to: 1019, branch: "console-web-list", tickets: [200] }
]

/** Numbers decision 693 left doubled: each may head two entries. */
export const DOUBLED: ReadonlySet<number> = new Set([509, 510, 511, 512, 513, 514, 515, 516])

/** What breaks decision 951 in a DECISIONS.md's text: empty when it holds. */
export const decisionProblems = (text: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  const entries = [...text.matchAll(/^## (\d+)\. [^\n]*\n([\s\S]*?)(?=^## \d+\. |(?![\s\S]))/gm)].map((m) => ({ n: Number(m[1]), body: m[0] }))
  const seen = new Map<number, number>()
  for (const e of entries) seen.set(e.n, (seen.get(e.n) ?? 0) + 1)
  for (const [n, count] of seen) if (count > (DOUBLED.has(n) ? 2 : 1)) out.push(`decision ${n}: ${count} headings share the number`)
  for (const e of entries) {
    if (e.n < 960 || e.n > 1019) continue
    const block = BLOCKS.find((b) => e.n >= b.from && e.n <= b.to)!
    const names = block.tickets.some((t) => new RegExp(`(?:#|\\b)${t}\\b`).test(e.body.replace(/^## \d+\. /, "")))
    if (!names) out.push(`decision ${e.n}: in ${block.branch}'s block (${block.from} to ${block.to}) but names none of its tickets (${block.tickets.join(", ")})`)
  }
  return out
}

const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: import.meta.dirname, encoding: "utf8" }).trim()
const file = join(top, "DECISIONS.md")

describe("decision numbers (decision 951)", () => {
  it("DECISIONS.md's numbers are unique, and its reserved blocks hold", () => {
    if (!existsSync(file)) return
    assert.deepStrictEqual(decisionProblems(readFileSync(file, "utf8")), [])
  })

  it("a planted duplicate and a stray number in a block fail; a block's own entry passes", () => {
    const entry = (n: number, body: string) => `## ${n}. A heading\n\n- **Decision:** ${body}\n`
    assert.deepStrictEqual(decisionProblems([entry(950, "ticket 195."), entry(951, "the blocks."), entry(960, "ticket 336's host.")].join("\n")), [])
    assert.deepStrictEqual(decisionProblems([entry(950, "ticket 195."), entry(950, "ticket 336.")].join("\n")),
      ["decision 950: 2 headings share the number"])
    assert.deepStrictEqual(decisionProblems(entry(985, "ticket 336's host.")),
      ["decision 985: in console-web-connect's block (980 to 989) but names none of its tickets (197)"])
    assert.deepStrictEqual(decisionProblems(entry(1001, "#404: init on create.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1012, "ticket 200's saved views.")), [])
    assert.deepStrictEqual(decisionProblems([entry(509, "a."), entry(509, "b.")].join("\n")), [], "decision 693's doubling")
    assert.deepStrictEqual(decisionProblems([entry(509, "a."), entry(509, "b."), entry(509, "c.")].join("\n")),
      ["decision 509: 3 headings share the number"])
  })
})

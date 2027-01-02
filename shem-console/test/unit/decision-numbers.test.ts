// Decisions 951, 953, 954, 974, 1100, 1110, 1120, 1130, 1140, 1150, 1160 and 1201, unit: DECISIONS.md's numbers stay unique, and the blocks reserved for the console's
// parallel build branches hold. Beside the conflict-marker gate, so a collision fails at merge instead of reaching
// main. Each `## N. ...` heading's number appears once, and an entry in a reserved block names one of that block's
// tickets (a branch's decisions are about the tickets it builds). A number may head a second entry only when a
// renumbering entry maps that second entry to a new number ("  - second 509 is 1172: ..."), a number no heading holds:
// decision 693 left 509 to 516 doubled (main's, then ticket 32's), and decision 1171 gave ticket 32's eight their own
// numbers. In jdegoes/shem, which holds `code/` alone, there is no DECISIONS.md and nothing to check.
import { assert, describe, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** The reserved blocks (decisions 951, 953, 954, 974, 1100, 1110, 1120, 1130, 1140, 1150, 1160 and 1201): the numbers, the
 *  branch, and the tickets its entries are about; `null` for the lead's open block, whose entries may name any ticket. */
export const BLOCKS: ReadonlyArray<{ readonly from: number; readonly to: number; readonly branch: string; readonly tickets: ReadonlyArray<number> | null }> = [
  { from: 960, to: 969, branch: "console-tui-host", tickets: [336, 337, 338, 339, 340, 394] },
  { from: 970, to: 971, branch: "console-web-frame", tickets: [195, 198] },
  { from: 974, to: 979, branch: "console-tui-list", tickets: [345] },
  // (436, shem-golem's one temp root, came to this block's agent: decision 989)
  { from: 980, to: 989, branch: "console-web-connect", tickets: [197, 436] },
  { from: 990, to: 999, branch: "console-core-live", tickets: [275] },
  { from: 1000, to: 1009, branch: "shem-404", tickets: [404] },
  { from: 1010, to: 1019, branch: "console-web-list", tickets: [200] },
  // (418, the Intel runner's start budget, came to this block's agent: decision 1022)
  { from: 1020, to: 1029, branch: "console-web-frame", tickets: [195, 198, 418] },
  // (424, the detail's tabs, chip and TYPE column, came to this block's agent: decision 1121)
  { from: 1100, to: 1109, branch: "console-web-detail", tickets: [202, 424] },
  // (426, the Overview's last section at 80×24, came to this block's agent: decision 1122)
  { from: 1110, to: 1119, branch: "console-tui-host", tickets: [344, 426] },
  { from: 1120, to: 1129, branch: "the console's lead (CI and process)", tickets: [335] },
  // (432, the Events table when narrow, the sidebar counts and the rate's gap, came to this block's agent: decision 1124)
  { from: 1130, to: 1139, branch: "console-web-events", tickets: [221, 432] },
  { from: 1140, to: 1149, branch: "console-web-deploys", tickets: [225, 428] },
  // (439, the narrow tables' headers, came to this block's agent after 208: decision 1157)
  { from: 1150, to: 1159, branch: "console-web-dialogs", tickets: [208, 439] },
  // (438, the integration and web tiers' files in parallel, came to this block's agent)
  { from: 1160, to: 1169, branch: "console-run-changed", tickets: [437, 438] },
  // (decision 1201: 1170 to 1189 are the Shem builds', 1171 renumbering into 1172 and up; the console resumes at 1190)
  { from: 1190, to: 1199, branch: "console-status-events", tickets: [451] },
  { from: 1230, to: 1239, branch: "console-key-hints", tickets: [475] },
  // (decision 1201: 1200 and up are the console lead's, who hands out each new console block from them; a block given
  //  out is listed here before this row, and BLOCKS.find takes the first match)
  { from: 1210, to: 1219, branch: "console-changed-evidence", tickets: [453] },
  { from: 1220, to: 1229, branch: "console-invoke-methods", tickets: [461] },
  { from: 1250, to: 1259, branch: "console-web-invocations", tickets: [206] },
  { from: 1240, to: 1249, branch: "console-changed-after-lock", tickets: [471] },
  { from: 1260, to: 1269, branch: "console-no-keepalive, then console-web-fit-458, console-dialog-reason-517, console-reinstall-wait, console-ci-split-510, console-deploys-walk-548, console-actor-list-per-type-520, console-graph-permissions-550, console-header-overflow-560 and console-tui-tab-labels-528", tickets: [508, 458, 517, 525, 510, 548, 520, 550, 560, 528] },
  { from: 1270, to: 1279, branch: "console-web-detail-tabs, then console-tui-detail-347", tickets: [207, 347] },
  { from: 1280, to: 1289, branch: "console-idle-stream-559, then 565, 574 and 575", tickets: [559, 565, 574, 575] },
  // (decision 1291 is ticket 328's, a Golem decision logged in this console block; it stands, and the block names it;
  //  521 took 1293)
  { from: 1290, to: 1299, branch: "console-spend-551, ticket 328's decision 1291, then console-toggle-521, console-budget-557, console-probes-572, console-live-proof-589 (and its follow-up t589b), console-artifacts-reason-615, t591 and t570", tickets: [551, 328, 521, 557, 572, 588, 589, 615, 591, 570] },
  // (decision 1204: 1400 to 1449 are main-18's, the Shem builds', whose own blocks ran out; its decisions name any ticket)
  { from: 1400, to: 1449, branch: "main-18 (the Shem builds)", tickets: null },
  // (decision 1300: 1310 to 1319 are the branch's after the 1260s, from ticket 594; the lead's 1300 to 1309 are the
  //  last row's, the lead's from 1200 up, so they need no row of their own)
  { from: 1310, to: 1319, branch: "console-tui-tab-strip-594 (ticket 594's agent)", tickets: [594] },
  { from: 1200, to: Number.POSITIVE_INFINITY, branch: "the console's lead", tickets: null }
]

/** A renumbering entry's line (decision 1171): the second entry headed `from` is cited as `to` from now on. */
const RENUMBERED = /^ {2}- second (\d+) is (\d+): /gm

/** What breaks decision 951 in a DECISIONS.md's text: empty when it holds. */
export const decisionProblems = (text: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  const entries = [...text.matchAll(/^## (\d+)\. [^\n]*\n([\s\S]*?)(?=^## \d+\. |(?![\s\S]))/gm)].map((m) => ({ n: Number(m[1]), body: m[0] }))
  const seen = new Map<number, number>()
  for (const e of entries) seen.set(e.n, (seen.get(e.n) ?? 0) + 1)
  const renumbered = [...text.matchAll(RENUMBERED)].map((m) => ({ from: Number(m[1]), to: Number(m[2]) }))
  const seconds = new Map<number, number>(), targets = new Map<number, number>()
  for (const r of renumbered) {
    seconds.set(r.from, (seconds.get(r.from) ?? 0) + 1)
    targets.set(r.to, (targets.get(r.to) ?? 0) + 1)
  }
  for (const [n, count] of seen) if (count > 1 + (seconds.get(n) ?? 0)) out.push(`decision ${n}: ${count} headings share the number`)
  for (const r of renumbered) if ((seen.get(r.from) ?? 0) < 2) out.push(`decision ${r.from}: renumbered as ${r.to} but heads ${seen.has(r.from) ? "one entry" : "none"}`)
  for (const [to, count] of targets) {
    if (seen.has(to)) out.push(`decision ${to}: the second ${renumbered.find((r) => r.to === to)!.from}'s new number heads an entry of its own`)
    if (count > 1) out.push(`decision ${to}: the new number of ${count} renumbered entries`)
  }
  for (const e of entries) {
    const block = BLOCKS.find((b) => e.n >= b.from && e.n <= b.to)
    if (block === undefined || block.tickets === null) continue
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
      ["decision 985: in console-web-connect's block (980 to 989) but names none of its tickets (197, 436)"])
    assert.deepStrictEqual(decisionProblems(entry(1001, "#404: init on create.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1012, "ticket 200's saved views.")), [])
    assert.deepStrictEqual(decisionProblems(entry(972, "tickets 407 and 408.")), [], "972 and 973 are no block since decision 954")
    assert.deepStrictEqual(decisionProblems(entry(975, "#345's query bar.")), [])
    assert.deepStrictEqual(decisionProblems(entry(976, "tickets 407 and 408.")),
      ["decision 976: in console-tui-list's block (974 to 979) but names none of its tickets (345)"])
    assert.deepStrictEqual(decisionProblems(entry(1101, "ticket 202's trouble table.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1102, "Cluster's ticket 407.")),
      ["decision 1102: in console-web-detail's block (1100 to 1109) but names none of its tickets (202, 424)"])
    assert.deepStrictEqual(decisionProblems(entry(1050, "Cluster's ticket 407.")), [], "1030 and up outside the blocks: duplicates only")
    assert.deepStrictEqual(decisionProblems(entry(1111, "#344's Overview in the terminal.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1112, "ticket 202's header.")),
      ["decision 1112: in console-tui-host's block (1110 to 1119) but names none of its tickets (344, 426)"])
    assert.deepStrictEqual(decisionProblems(entry(1121, "ticket 335's workflow.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1122, "ticket 344's frame.")),
      ["decision 1122: in the console's lead (CI and process)'s block (1120 to 1129) but names none of its tickets (335)"])
    assert.deepStrictEqual(decisionProblems(entry(1108, "ticket 424's tab strip.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1113, "ticket 426's fold.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1131, "ticket 221's cap.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1132, "ticket 202's header.")),
      ["decision 1132: in console-web-events's block (1130 to 1139) but names none of its tickets (221, 432)"])
    assert.deepStrictEqual(decisionProblems(entry(1135, "ticket 432's narrow Events.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1141, "ticket 225's list.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1142, "ticket 221's cap.")),
      ["decision 1142: in console-web-deploys's block (1140 to 1149) but names none of its tickets (225, 428)"])
    assert.deepStrictEqual(decisionProblems(entry(1151, "ticket 208's dialog shell.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1152, "ticket 225's list.")),
      ["decision 1152: in console-web-dialogs's block (1150 to 1159) but names none of its tickets (208, 439)"])
    assert.deepStrictEqual(decisionProblems(entry(1161, "ticket 437's spawners.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1162, "ticket 208's frame.")),
      ["decision 1162: in console-run-changed's block (1160 to 1169) but names none of its tickets (437, 438)"])
    assert.deepStrictEqual(decisionProblems(entry(1163, "ticket 438's file parallelism.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1191, "ticket 451's status line.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1192, "ticket 453's evidence.")),
      ["decision 1192: in console-status-events's block (1190 to 1199) but names none of its tickets (451)"])
    assert.deepStrictEqual(decisionProblems(entry(1200, "ticket 459's method list.")), [], "the lead's open block takes any ticket")
    // (ticket 453's block, given out of the open one: listed before it, so it holds its entries to 453)
    assert.deepStrictEqual(decisionProblems(entry(1210, "ticket 453's provider evidence.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1211, "ticket 459's method list.")),
      ["decision 1211: in console-changed-evidence's block (1210 to 1219) but names none of its tickets (453)"])
    // (ticket 461's block, given out of the open one: listed before it, so it holds its entries to 461)
    assert.deepStrictEqual(decisionProblems(entry(1220, "ticket 461's Invoke form.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1221, "ticket 459's method list.")),
      ["decision 1221: in console-invoke-methods's block (1220 to 1229) but names none of its tickets (461)"])
    assert.deepStrictEqual(decisionProblems(entry(1900, "ticket 459's method list.")), [], "a number no block is given: the open block again")
    assert.deepStrictEqual(decisionProblems(entry(1999, "no ticket at all.")), [])
    assert.deepStrictEqual(decisionProblems(entry(1180, "Cluster's ticket 443.")), [], "1170 to 1189, the Shem builds': duplicates only")
    assert.deepStrictEqual(decisionProblems([entry(1200, "a."), entry(1200, "b.")].join("\n")),
      ["decision 1200: 2 headings share the number"], "the open block still holds numbers unique")
    assert.deepStrictEqual(decisionProblems(entry(1021, "ticket 336.")),
      ["decision 1021: in console-web-frame's block (1020 to 1029) but names none of its tickets (195, 198, 418)"])
    assert.deepStrictEqual(decisionProblems(entry(1022, "ticket 418's Intel budget.")), [])
    assert.deepStrictEqual(decisionProblems([entry(509, "a."), entry(509, "b.")].join("\n")),
      ["decision 509: 2 headings share the number"], "a doubled number with no renumbering entry fails")
    const remap = (lines: string) => entry(1171, `the second run renumbered.\n${lines}`)
    assert.deepStrictEqual(decisionProblems([entry(509, "a."), entry(509, "b."), remap("  - second 509 is 1172: b.")].join("\n")), [],
      "a doubled number whose second heading a renumbering entry maps passes")
    assert.deepStrictEqual(decisionProblems([entry(509, "a."), entry(509, "b."), entry(509, "c."), remap("  - second 509 is 1172: b.")].join("\n")),
      ["decision 509: 3 headings share the number"])
    assert.deepStrictEqual(decisionProblems([entry(509, "a."), entry(509, "b."), entry(1172, "c."), remap("  - second 509 is 1172: b.")].join("\n")),
      ["decision 1172: the second 509's new number heads an entry of its own"])
    assert.deepStrictEqual(decisionProblems([entry(509, "a."), entry(510, "b."), entry(510, "c."), remap("  - second 509 is 1172: a.\n  - second 510 is 1172: c.")].join("\n")),
      ["decision 509: renumbered as 1172 but heads one entry", "decision 1172: the new number of 2 renumbered entries"])
  })
})

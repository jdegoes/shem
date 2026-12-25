// Decision 719's mid-call bound (ticket 81), offline: src/shem-golem.ts's `writerLost`, its text as it is, run on
// inbox states. A started function call's inbox takes its writer for lost once it has given no sign of life
// (`writerSeen`) for `MID_CALL_BOUND` (FIRST_START + IN_RUN_CAP, 68 s), and never before: its caller then hears
// `Unavailable` (`Unconfirmed`, ran: true) if no element came, or interruption after the elements that came, kept.
// A call never armed (no `writerSeen`: an actor's, a submission's record, a call not begun) is never taken so, nor one
// whose end is in (or held for elements), closed, fenced by its reader's lease, kept, or already lost.
// --mutants: `mid-call-unbounded` (the rule never fires), `lost-early` (the bound halved), `lost-had-ignored` (a
// caller that had elements hears Unavailable too), `lost-drops-elements` (the elements that came are dropped): each
// must fail a case, said in its own words.
//   node scripts/mid-call-check.mjs [--mutants]
import { readFileSync } from "node:fs"
import ts from "typescript"
import { unconfirmedExit } from "shem/provider"

const SRC = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
const BOUND = 60_000 + 8_000
const load = (src) => {
  const from = src.indexOf("const writerLost = "), end = src.indexOf("\n}\n", from) + 3
  if (from < 0 || end < from) throw new Error("writerLost not found in src/shem-golem.ts")
  const bound = /^const MID_CALL_BOUND = FIRST_START \+ IN_RUN_CAP$/m.test(src) && /^const FIRST_START = 60_000$/m.test(src)
  if (!bound) throw new Error("MID_CALL_BOUND is not FIRST_START (60_000) + IN_RUN_CAP in src/shem-golem.ts")
  const js = ts.transpileModule(`${src.slice(from, end)}\nreturn writerLost`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  return new Function("MID_CALL_BOUND", "toJson", "unconfirmedExit", js)(BOUND, (v) => JSON.stringify(v), unconfirmedExit)
}
const base = { handle: "h1", elements: [], lastPoll: 0, watch: { actor: "", key: "fnx", router: "r" }, armed: true, interrupted: false, closed: false, checks: 0 }
const T = 1_000_000
const exitOf = (x) => x.end ? JSON.parse(x.end).exit : undefined
const cases = (lost) => {
  const at = (x, dt) => lost(x, T + dt)
  const armed = { ...base, writerSeen: T }
  const out = []
  const a = at(armed, BOUND - 1)
  out.push([`armed, its writer seen ${BOUND - 1} ms ago: not lost (${a.end ?? "no end"})`, a === armed])
  const u = at(armed, BOUND)
  out.push([`armed, seen ${BOUND} ms ago, no element came: lost, Unavailable Unconfirmed ran (${JSON.stringify(exitOf(u))})`,
    u.writerLostAt === T + BOUND && exitOf(u)?._tag === "Unavailable" && exitOf(u)?.reason?._tag === "Unconfirmed" && exitOf(u)?.ran === true && exitOf(u)?.name === "fnx"])
  const withEls = { ...armed, elements: ["e1", "e2"], base: 3 }
  const e = at(withEls, BOUND + 5)
  out.push([`armed, lost, elements came: interruption after them, kept (${JSON.stringify(exitOf(e))}, ${e.elements?.length} kept)`,
    exitOf(e)?._tag === "Interrupt" && e.elements.length === 2 && e.base === 3])
  const read = { ...armed, base: 4 }
  const r = at(read, BOUND)
  out.push([`armed, lost, elements came and were all read: interruption (${JSON.stringify(exitOf(r))})`, exitOf(r)?._tag === "Interrupt"])
  const gap = { ...armed, ahead: [{ i: 2, value: "late" }], heldEnd: undefined, waiting: { wake: "w", n: 1, chars: 1, count: 1, size: 1 } }
  const g = at(gap, BOUND)
  out.push([`armed, lost with an element ahead of a gap and a producer waiting: interruption, those dropped (${JSON.stringify(exitOf(g))})`,
    exitOf(g)?._tag === "Interrupt" && g.ahead === undefined && g.waiting === undefined])
  const never = [
    ["never armed", { ...base }],
    ["its end in", { ...armed, end: JSON.stringify({ t: "end", handle: "h1", exit: { _tag: "Success" } }) }],
    ["its end held for elements", { ...armed, heldEnd: { end: "x", count: 3 } }],
    ["closed by its reader", { ...armed, closed: true }],
    ["fenced by its reader's lease", { ...armed, keptUntil: T + 5, interrupted: true }],
    ["a kept record", { ...armed, kept: { retention: 1 } }],
    ["lost already", u]
  ]
  for (const [name, x] of never) { const y = at(x, BOUND * 10); out.push([`${name}, seen ${BOUND * 10} ms ago: as it is`, y === x]) }
  return out
}
let failed = false
const got = cases(load(SRC))
const bad = got.filter(([, held]) => !held)
if (bad.length === 0) console.log(`ok - mid-call-bound: ${got.map(([n]) => n).join("; ")}`)
else { failed = true; console.log(`not ok - mid-call-bound: ${bad.map(([n]) => n).join("; ")}`) }
if (process.argv.includes("--mutants")) {
  const mutants = {
    "mid-call-unbounded": ["now - x.writerSeen < MID_CALL_BOUND) return x", "true) return x", "armed, seen 68000 ms ago, no element came: lost"],
    "lost-early": ["now - x.writerSeen < MID_CALL_BOUND) return x", "now - x.writerSeen < MID_CALL_BOUND / 2) return x", "armed, its writer seen 67999 ms ago: not lost"],
    "lost-had-ignored": ["exit: had ? { _tag: \"Interrupt\" } :", "exit: false ? { _tag: \"Interrupt\" } :", "armed, lost, elements came: interruption"],
    "lost-drops-elements": ["return { ...rest, writerLostAt: now,", "return { ...rest, elements: [], writerLostAt: now,", "armed, lost, elements came: interruption after them, kept"]
  }
  for (const [name, [from, to, words]] of Object.entries(mutants)) {
    if (SRC.split(from).length !== 2) { failed = true; console.log(`not ok - mid-call-bound mutant ${name}: it does not apply (src/shem-golem.ts changed)`); continue }
    const m = cases(load(SRC.replace(from, to))).filter(([, held]) => !held)
    const own = m.find(([n]) => n.startsWith(words))
    if (own !== undefined) console.log(`ok - mid-call-bound mutant ${name} caught: ${own[0]}`)
    else { failed = true; console.log(`not ok - mid-call-bound mutant ${name}: not caught in its own words (${m.map(([n]) => n).join("; ") || "passed"})`) }
  }
}
process.exit(failed ? 1 : 0)

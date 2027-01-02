// The server mutant of scripts/end-parity.mjs's end-parity-crash-report (ticket 173), applied to core's build in place
// (../shem/dist/src/shem/internal/execute.js, by hand, before a deploy, which copies core into the component first;
// core's `npm run build` puts it back). It must fail its check:
// - `bare-crash-report`: core's `executeCall` reports a crash of its function's implementation as the Cause's bare
//   text, the function unnamed, as before ticket 173 (end-parity-crash-report: "in other words than defectReport's
//   (bare)"). Core's, Cluster's and Cloudflare's test/crash-report-mutants.mjs judge it on memory, a runner and
//   Miniflare.
//   node scripts/crash-report-mutants.mjs <mutant>    applies it
//   node scripts/crash-report-mutants.mjs --check     each mutant's edit applies once, the core's checkEdits (test.sh's setup part)
//   node scripts/crash-report-mutants.mjs --judge <mutant> <log> --control <control-log>   the verdict on a run of end-parity.mjs with it
//     (only once the control, the same run unmutated, passed its check: else no verdict, exit 2, ticket 625)
// Judged as input-bound-mutants.mjs judges (ticket 171): caught only when its check fails in its words (`expect`) and
// the run fails exactly its set (`exact`), every check named by what precedes its `not ok` line's first ": "; with no
// set yet (null), judged by its words alone, said "recorded, not exact", and the set its run failed printed, which the
// landing that ran it writes in, in the same commit. Exits 0 caught, 1 not, 2 a harness error (no result line for its
// check).
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, controlVerdict } from "../../shem/test/mutant-run.mjs"
const okName = (text) => text.split(": ")[0].trimEnd()

const MUTANTS = {
  "bare-crash-report": ["const crashed = (m) => defect(defectReport(wire.name, m));", "const crashed = (m) => defect(m);"]
}
const JUDGED = {
  "bare-crash-report": { check: "end-parity-crash-report", expect: ["in other words than defectReport's (bare)"], exact: null }
}
const file = new URL("../../shem/dist/src/shem/internal/execute.js", import.meta.url)
const source = readFileSync(file, "utf8")
const name = process.argv[2]
if (name === "--check") {
  // (each mutant's edit as it is applied below, `applied`: the core's shared check, ticket 315; in core's package)
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "shem")
  let failed = checkEdits({ title: "crash-report mutants", root, file: relative(root, fileURLToPath(file)), mutants: Object.entries(MUTANTS).map(([n, [from, to]]) => ({ name: n, edits: [[from, to]] })) }) !== 0
  for (const n of Object.keys(MUTANTS)) if (JUDGED[n] === undefined || !Object.hasOwn(JUDGED[n], "exact")) { failed = true; console.log(`not ok - crash-report mutant ${n}: no JUDGED entry with an exact key`) }
  process.exit(failed ? 1 : 0)
}
if (name === "--judge") {
  const [, , , mutant, logPath, flag, controlPath] = process.argv
  const j = JUDGED[mutant]
  if (j === undefined || logPath === undefined || flag !== "--control" || controlPath === undefined) { console.log(`not ok - --judge: usage: --judge <mutant> <log> --control <control-log>, a mutant of ${Object.keys(JUDGED).join(", ")}`); process.exit(2) }
  // (no verdict over a control that did not pass its check, ticket 625)
  const unjudged = controlVerdict(readFileSync(controlPath, "utf8"), j.check)
  if (unjudged !== null) { console.log(`not ok - control for ${mutant}: HARNESS ERROR, ${unjudged}`); console.log(`not ok - ${mutant}: HARNESS ERROR, no verdict: its control did not pass`); process.exit(2) }
  const lines = readFileSync(logPath, "utf8").split("\n")
  const at = lines.findIndex((l) => l.startsWith(`not ok - ${j.check}`)), passed = lines.some((l) => l.startsWith(`ok - ${j.check}`))
  if (at === -1 && !passed) { console.log(`not ok - ${mutant}: HARNESS ERROR, no result line for ${j.check}`); process.exit(2) }
  if (at === -1) { console.log(`not ok - ${mutant}: not caught, ${j.check} passed`); process.exit(1) }
  const text = lines.slice(at, (i => i === -1 ? undefined : i)(lines.findIndex((l, i) => i > at && /^(ok|not ok) - /.test(l)))).join(" ")
  const hit = j.expect.find((e) => text.includes(e))
  if (hit === undefined) { console.log(`not ok - ${mutant}: not caught by its words, ${j.check} failed otherwise: ${text.slice(0, 400)}`); process.exit(1) }
  const failed = [...new Set(lines.filter((l) => l.startsWith("not ok - ")).map((l) => okName(l.slice("not ok - ".length))))].sort()
  if (!Array.isArray(j.exact)) {
    console.log(`ok - ${mutant} caught by ${j.check}: "${hit}" (recorded, not exact: no set was on record)`)
    console.log(`# ${mutant}: paste into its JUDGED entry: exact: ${JSON.stringify(failed)} (from ${logPath})`)
    process.exit(0)
  }
  const missing = j.exact.filter((c) => !failed.includes(c)), outside = failed.filter((c) => !j.exact.includes(c))
  if (missing.length > 0 || outside.length > 0) { console.log(`not ok - ${mutant}: caught by ${j.check}, but not failing exactly its set: missing ${missing.join("; ") || "none"}; outside it ${outside.join("; ") || "none"}`); process.exit(1) }
  console.log(`ok - ${mutant} caught by ${j.check}: "${hit}", failing exactly ${j.exact.join(", ")}`)
  process.exit(0)
}
const m = MUTANTS[name]
if (m === undefined) { console.error(`a mutant, or --check: ${Object.keys(MUTANTS).join(", ")}`); process.exit(2) }
const made = applied(source, [[m[0], m[1]]])
if (made.why !== undefined) { console.error(`${name}: its line is ${made.why} (the source changed)`); process.exit(1) }
writeFileSync(file, made.text)
console.log(`applied ${name}`)

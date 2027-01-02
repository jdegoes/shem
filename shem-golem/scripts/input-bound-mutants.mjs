// The server mutants of scripts/input-bound.mjs (ticket 111, the input bound), each applied to src/shem-golem.ts in a
// private copy of the package, where the caller's command (a build, a deploy and the check) runs; the package's own
// source is never edited (ticket 329: core's runOnCopy). Each must fail its check:
// - `router-unbounded`: a router sends an actor each element as the body gives it (IB-G1: it held past 7 of the suspended
//   actor's input, and never asked);
// - `port-not-applies`: the port does not apply, so core sends as its input comes (IB-G2: the sender pulled past 16;
//   IB-G3 too);
// - `inwait-not-parked`: the actor answers a `~inwait` at once, not behind its invocation's waiting wires, so the
//   sender hears elements applied that are not (IB-G2: past 7 elements and an ask parked);
// - `taken-at-read`: a function's worker says its run took each element as it reads it from the input slot, not as the
//   run takes it (IB-G3: the sender pulled past 9, the slot never holding 7 untaken);
// - `router-fn-unbounded`: a router sends a function call each element as the body gives it (IB-G4: its input slot
//   held past 7 untaken, or the router read past 9 from the body);
// - `watch-blind`: an actor's watch reads none of its readers (IB-G1, ticket 279: its client gone, the call is never
//   over at the actor, which serves it and arms its watch for good).
//   node scripts/input-bound-mutants.mjs <mutant> -- <command ...>   runs the command in a copy with it applied
//   node scripts/input-bound-mutants.mjs --check     each mutant's line found once (test.sh's setup part)
//   node scripts/input-bound-mutants.mjs --judge <mutant> <log> --control <control-log>   the verdict on a run of input-bound.mjs with it
//     (only once the control, the same run unmutated, passed its check: else no verdict, exit 2, ticket 625)
// Judged as receipt-retention-mutants.mjs judges (ticket 171): caught only when its check fails in its words
// (`expect`) and the run fails exactly its set (`exact`), every check named by what precedes its `not ok` line's
// first ": "; with no set yet (null), judged by its words alone, said "recorded, not exact", and the set its run
// failed printed, which the landing that ran it writes in, in the same commit. Exits 0 caught, 1 not, 2 a harness
// error (no result line for its check).
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, controlVerdict, runOnCopy } from "../../shem/test/mutant-run.mjs"
// (a check's name: what precedes its line's first ": ", as receipt-retention-mutants.mjs's judge names one; the shared
// ok-names.mjs went with ticket 174)
const okName = (text) => text.split(": ")[0].trimEnd()

const MUTANTS = {
  "router-unbounded": ["(value) => inMeter.send(value, Effect.suspend(() => sendWire(actor, invocation.key,", "(value) => ((_: unknown, e: Effect.Effect<void, unknown>) => e)(value, Effect.suspend(() => sendWire(actor, invocation.key,"],
  "port-not-applies": ["      ...(o.inwait !== undefined ? {\n        applies: true as const,", "      ...(o.inwait === null ? {\n        applies: true as const,"],
  "inwait-not-parked": ["        if (retried === undefined && (s.parked ?? []).some((q) => q.key === iw.handle)) return yield* park(wire, iw.handle, {}, undefined)\n", ""],
  "taken-at-read": ["for (const e of sent.elements) input.offer(fromJson(e), () => { taken++ })", "for (const e of sent.elements) { input.offer(fromJson(e)); taken++ }"],
  "router-fn-unbounded": ["(value) => inMeter.send(value, sendToCall(input!, value, false))", "(value) => sendToCall(input!, value, false)"],
  "watch-blind": ["for (const [handle, r] of Object.entries(s0.readers ?? {})) {", "for (const [handle, r] of Object.entries({} as NonNullable<typeof s0.readers>)) {"]
}
const JUDGED = {
  "router-unbounded": { check: "IB-G1 over HTTP", expect: ["of the actor's input unapplied, past 7"], exact: ["IB-G1 over HTTP, the router sends an actor no more than it has room for"] },
  "port-not-applies": { check: "IB-G2 a sender", expect: ["past the bound"], exact: ["IB-G2 a sender in a function's worker sends an actor no more than it has room for"] },
  "inwait-not-parked": { check: "IB-G2 a sender", expect: ["past the bound"], exact: ["IB-G2 a sender in a function's worker sends an actor no more than it has room for"] },
  "taken-at-read": { check: "IB-G3 a sender", expect: ["past the bound"], exact: ["IB-G3 a sender in a function's worker sends a function call no more than its run has taken and room for"] },
  "router-fn-unbounded": { check: "IB-G4 over HTTP", expect: ["past the bound"], exact: ["IB-G4 over HTTP, the router sends a function call no more than its run has taken and room for"] },
  "watch-blind": { check: "IB-G1 over HTTP", expect: ["not over at the actor"], exact: ["IB-G1 over HTTP, the router sends an actor no more than it has room for"] }
}
const file = new URL("../src/shem-golem.ts", import.meta.url)
const source = readFileSync(file, "utf8")
const name = process.argv[2]
if (name === "--check") {
  // (each mutant's edit as it is applied below, `applied`: the core's shared check, ticket 315)
  const root = join(dirname(fileURLToPath(import.meta.url)), "..")
  let failed = checkEdits({ title: "input-bound mutants", root, file: relative(root, fileURLToPath(file)), mutants: Object.entries(MUTANTS).map(([n, [from, to]]) => ({ name: n, edits: [[from, to]] })) }) !== 0
  for (const n of Object.keys(MUTANTS)) if (JUDGED[n] === undefined || !Object.hasOwn(JUDGED[n], "exact")) { failed = true; console.log(`not ok - input-bound mutant ${n}: no JUDGED entry with an exact key`) }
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
// (never in place, ticket 329: the command runs in a private copy of the package holding the edit)
const at = process.argv.indexOf("--")
if (at === -1 || at === process.argv.length - 1) { console.error(`usage: node scripts/input-bound-mutants.mjs ${name} -- <command ...>: the command runs in a private copy of the package with ${name} applied; a mutant is never applied in place (ticket 329)`); process.exit(2) }
const pkg = join(dirname(fileURLToPath(import.meta.url)), "..")
process.exit(runOnCopy(pkg, `golem-${name}`, new Map([[relative(pkg, fileURLToPath(file)), made.text]]), process.argv.slice(at + 1)))

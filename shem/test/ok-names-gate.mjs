// The ok-names gate: code/test-all.mjs fails a combined run whose ok names differ from a package's names file
// (`test/ok-names.txt`); this checks that comparison itself (test/ok-names.mjs), in `npm test`, so it is checked
// without a combined run. Over this package's own names file, and a run log made from it (each name said as often as
// the file says, with a measured ending its name drops):
// - a line dropped from the file, the log still saying it: the difference names it, "<name>: <n> ok, none on its own";
// - a name the file has and the log never says: the difference names it, "<name>: 0 ok, <n> on its own";
// - the file and its own log: no difference;
// - every name in core's, Cluster's and Cloudflare's names files is one a run can say: none holds ": " (a name is what
//   precedes an ok line's first ": "; five written by hand from a check's whole text never matched, 2026-12-19).
//
//   node test/ok-names-gate.mjs             the four cases
//   node test/ok-names-gate.mjs --mutants   also: a control (the module as it is), then each mutant, a copy of the
//                                           module with one edit, judged by its own case's words; a self-test; and a
//                                           name holding ": " planted in a copy of Cluster's names, caught by sayable
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as okNamesModule from "./ok-names.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const LIST = join(HERE, "ok-names.txt")
const EXTRA = "an extra name the run never says"
const FILES = ["shem", "shem-cluster", "shem-cloudflare"].map((p) => join(HERE, "..", "..", p, "test", "ok-names.txt"))
/** The names in these files no run can say, each `<file>: <name>`. */
const unsayable = (files) => files.flatMap(([f, names]) => [...names.keys()].filter((n) => n.includes(": ")).map((n) => `${f}: ${n.slice(0, 80)}`))
const named = (m) => FILES.map((f) => [f.split("/").slice(-3).join("/"), m.readNames(f)])

/** Each case's failure, in its own words, or undefined: `dropped`, `extra`, `matching`, `sayable`. */
const cases = (m) => {
  const all = m.readNames(LIST)
  // (a name ending in ":" is said before its ": " as a mutant runner says one, `caught by <check>:: <words>`, so its line
  // is `<name>: ...`; with the measured ending after it, the ending would end the name: "X: (measured)" says "X")
  const log = [...all].flatMap(([n, c]) => Array.from({ length: c }, () => n.endsWith(":") ? `ok - ${n}: "its words"` : `ok - ${n} (measured)`)).concat(["not ok - a failure is no name", "# a comment"]).join("\n")
  const got = m.okNames(log)
  const [dropped, times] = [...all][0]
  const without = new Map([...all].filter(([n]) => n !== dropped))
  const said = (d) => d.length === 0 ? "no difference" : d.slice(0, 3).join("; ")
  const d1 = m.diffNames(without, got), want1 = `${dropped}: ${times} ok, none on its own`
  const d2 = m.diffNames(new Map([...all, [EXTRA, 1]]), got), want2 = `${EXTRA}: 0 ok, 1 on its own`
  const d3 = m.diffNames(all, got)
  return {
    dropped: d1.length === 1 && d1[0] === want1 ? undefined : `a line dropped from the names file is not named "${want1}": ${said(d1)}`,
    extra: d2.length === 1 && d2[0] === want2 ? undefined : `a name the run never says is not named "${want2}": ${said(d2)}`,
    matching: d3.length === 0 ? undefined : `the names file and its own run differ: ${said(d3)}`,
    sayable: (() => { const u = unsayable(named(m)); return u.length === 0 ? undefined : `a name no run can say (it holds ": "): ${u.slice(0, 3).join("; ")}` })()
  }
}

const own = cases(okNamesModule)
let failed = false
for (const [k, why] of Object.entries(own)) {
  if (why === undefined) console.log(`ok - ok-names gate ${k}: ${k === "dropped" ? "a line dropped from the names file is named, none on its own" : k === "extra" ? "a name the run never says is named, 0 ok" : k === "matching" ? "a names file and its own run do not differ" : "every name in core's, Cluster's and Cloudflare's names files is one a run can say"}`)
  else { failed = true; console.log(`not ok - ok-names gate ${k}: ${why}`) }
}

if (process.argv.includes("--mutants")) {
  const MODULE = join(HERE, "ok-names.mjs")
  const text = readFileSync(MODULE, "utf8")
  // (each mutant: the edit, the case that must fail and its words; selfTest: that case must pass)
  const mutants = [
    { name: "unlisted-unreported", from: "  for (const [n, c] of got) if (!want.has(n)) out.push(`${n}: ${c} ok, none on its own`)\n", to: "", target: "dropped", expect: "a line dropped from the names file is not named" },
    { name: "self-test-unsaid-unreported", from: "  for (const [n, c] of want) if ((got.get(n) ?? 0) !== c) out.push(`${n}: ${got.get(n) ?? 0} ok, ${c} on its own`)\n", to: "", target: "dropped", selfTest: true }
  ]
  const dir = mkdtempSync(join(tmpdir(), "shem-ok-names-gate-"))
  try {
    if (Object.values(own).some((w) => w !== undefined)) { failed = true; console.log("not ok - ok-names gate mutants: HARNESS ERROR, the control (the module as it is) fails a case; no verdict counts") }
    else for (const mu of mutants) {
      if (text.split(mu.from).length !== 2) { failed = true; console.log(`not ok - ok-names gate mutant ${mu.name}: does not apply (its text is not in ok-names.mjs exactly once)`); continue }
      const copy = join(dir, `${mu.name}.mjs`)
      writeFileSync(copy, text.replace(mu.from, mu.to))
      let got
      try { got = cases(await import(pathToFileURL(copy).href)) } catch (e) { failed = true; console.log(`not ok - ok-names gate mutant ${mu.name}: HARNESS ERROR, the copy did not run: ${String(e).slice(0, 200)}`); continue }
      const why = got[mu.target]
      if (mu.selfTest) {
        if (why === undefined) console.log(`ok - ok-names gate self-test ${mu.name}: case ${mu.target} passes, reported not caught, as it must be`)
        else { failed = true; console.log(`not ok - ok-names gate self-test ${mu.name}: case ${mu.target} failed: ${why}`) }
        continue
      }
      if (why !== undefined && why.includes(mu.expect)) console.log(`ok - ok-names gate mutant ${mu.name} caught by case ${mu.target}: "${mu.expect}"`)
      else { failed = true; console.log(`not ok - ok-names gate mutant ${mu.name}: not caught by case ${mu.target}${why !== undefined ? ` (it failed otherwise: ${why})` : ""}`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
  // (the sayable case's mutant: a whole check's text planted as a name, as the five were, in a copy of Cluster's file)
  if (own.sayable === undefined) {
    const planted = named(okNamesModule).map(([f, names], i) => [f, i === 1 ? new Map([...names, ["T67-CL1 a check's name: and the rest of its text", 1]]) : names])
    const u = unsayable(planted)
    if (u.length === 1 && u[0].includes("T67-CL1 a check's name: and the rest")) console.log("ok - ok-names gate mutant planted-whole-text caught by case sayable: a name no run can say")
    else { failed = true; console.log(`not ok - ok-names gate mutant planted-whole-text: not caught by case sayable (${u.length} found)`) }
  }
}
process.exit(failed ? 1 : 0)

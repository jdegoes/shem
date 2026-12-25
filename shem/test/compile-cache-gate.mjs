// The compile-cache gate (ticket 152): no test process the runner (test/run-file.mjs) starts is given a Node compile
// cache folder outside its own run. A cache shared across runs, one folder on the machine for every run, grew to 10 GB
// in 525,420 files, and under two suites' load the writes each process makes to it as it exits held processes past
// their end for minutes, reported hung. Every package's suite runs through this one runner (core, Cluster,
// Cloudflare; Golem's scripts set no compile cache), so the gate runs it.
//
// It runs the runner on a throwaway package of one test file, the probe, which prints `ok` only if its compile cache
// is off (`NODE_DISABLE_COMPILE_CACHE`) or a folder inside its run's folder (its TMPDIR's grandparent), and the runner
// is itself given a shared cache folder to pass on (`NODE_COMPILE_CACHE`), as a shell that sets one would give it.
//
//   node test/compile-cache-gate.mjs             the check; exits 1 if the probe was given a cache outside its run
//   node test/compile-cache-gate.mjs --mutants   also: a control (the runner as it is, passing), then each mutant, the
//                                                runner edited in a copy, must fail in the probe's own words:
//                                                - `machine-cache`: every process given the machine's one folder, as
//                                                  before ticket 152;
//                                                - `inherited-cache`: the runner's own NODE_COMPILE_CACHE passed on.
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), "shem-compile-cache-gate-"))
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }))

// (the throwaway package: its manifest and its one file, the probe)
const pkg = join(scratch, "pkg")
mkdirSync(join(pkg, "test"), { recursive: true }); mkdirSync(join(pkg, "dist", "test"), { recursive: true })
writeFileSync(join(pkg, "test", "manifest.json"), JSON.stringify({ test: { probe: { oks: 1, wall: 1, cpu: 0.1, kind: "timer", deadline: 30 } } }))
writeFileSync(join(pkg, "dist", "test", "probe.js"), `
const { dirname, resolve, sep } = require("node:path")
const run = dirname(dirname(resolve(process.env.TMPDIR)))
const cache = process.env.NODE_COMPILE_CACHE
if (process.env.NODE_DISABLE_COMPILE_CACHE === "1") console.log("ok - the compile cache is off")
else if (cache !== undefined && resolve(cache).startsWith(run + sep)) console.log("ok - the compile cache is the run's own (" + cache + ")")
else console.log("not ok - a test process was given a compile cache folder outside its run: " + cache + " (its run: " + run + ")")
`)
const shared = join(scratch, "shared-node-compile-cache")

/** The runner at `dir` (a folder holding run-file.mjs and its helpers) run on the package: its exit and output. */
const runAt = (dir) => {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e",
    `const { runSuite } = await import(${JSON.stringify(join(dir, "run-file.mjs"))}); await runSuite({ root: ${JSON.stringify(pkg)}, suite: "test", steps: [{ name: "probe", file: "dist/test/probe.js" }] })`],
  { encoding: "utf8", env: { ...process.env, TMPDIR: scratch, NODE_COMPILE_CACHE: shared, SHEM_TEST_WIDTH: "1", SHEM_TEST_FAILURES: join(scratch, "failures") }, timeout: 120_000 })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}
const said = (out) => out.split("\n").find((l) => /^(not )?ok - (the compile cache|a test process)/.test(l)) ?? "(no verdict)"

const helpers = ["run-file.mjs", "budget.mjs", "remove.mjs", "lock.mjs", "hang-report.mjs"]
const copyWith = (name, edits) => {
  const dir = join(scratch, name)
  mkdirSync(dir)
  for (const f of helpers) copyFileSync(join(here, f), join(dir, f))
  let t = readFileSync(join(dir, "run-file.mjs"), "utf8")
  for (const [from, to] of edits) {
    if (t.split(from).length !== 2) { console.log(`not ok - compile-cache gate: mutant ${name}'s edit is not found once (the runner changed): ${from}`); process.exit(1) }
    t = t.replace(from, to)
  }
  writeFileSync(join(dir, "run-file.mjs"), t)
  return dir
}

let failed = false
const control = runAt(here)
if (control.status === 0 && /^ok - the compile cache/m.test(control.out)) console.log(`ok - compile-cache gate: no test process is given a compile cache outside its run (${said(control.out).replace(/^ok - /, "")})`)
else { failed = true; console.log(`not ok - compile-cache gate: ${said(control.out)} (exit ${control.status})\n  ${control.out.split("\n").slice(-12).join("\n  ")}`) }

if (process.argv.includes("--mutants") && !failed) {
  const mutants = [
    { name: "machine-cache", edits: [["cache: compileCacheOf()", "cache: { NODE_COMPILE_CACHE: join(realTmp, \"node-compile-cache\") }"]] },
    { name: "inherited-cache", edits: [["...withoutCompileCache(process.env)", "...process.env"], ["cache: compileCacheOf()", "cache: {}"]] }
  ]
  for (const m of mutants) {
    const r = runAt(copyWith(m.name, m.edits))
    if (/^not ok - a test process was given a compile cache folder outside its run/m.test(r.out)) console.log(`ok - compile-cache gate: mutant ${m.name} caught: "${said(r.out).replace(/^not ok - /, "").slice(0, 120)}"`)
    else { failed = true; console.log(`not ok - compile-cache gate: mutant ${m.name} not caught: ${said(r.out)} (exit ${r.status})`) }
  }
}
process.exit(failed ? 1 : 0)

// The mutant of ticket 326's derived bound, judged by test/trigger-at-first.mjs run on a private copy of this package's
// `src` (`.mut-taf/<label>/src`; `node_modules` resolved from the package above it; SHEM_TAF_SRC), which goes after
// its run:
// - refusal-after-layer: a /fn/ request's bad Trigger-At is refused only after its wait for the functions Layer, not
//   before it (TAF-CF1: "it waited on the functions Layer").
// The control (the copy unmutated) must pass every check. A run that did not bundle its copy (its `# bundled from`
// line), a crash, a timeout and no verdict line are harness errors. A mutant is caught only when its check fails in
// its own words. Prints `ok - ...` or `not ok - ...`; exits 0 every verdict right, 1 a verdict wrong, 2 a harness
// error. `--check`: only that each edit applies once.
//   node test/trigger-at-first-mutants.mjs [--check]
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
const mutants = [
  { name: "refusal-after-layer", check: "TAF-CF1", expect: /it waited on the functions Layer/, edits: [[HOST,
    "if (atHeader !== null && atGiven === undefined) return new Response(",
    "if (atHeader !== null && atGiven === undefined && !path.startsWith(\"/fn/\")) return new Response("]] }
]
if (process.argv.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([f, from]) => readFileSync(join(root, f), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - trigger-at-first mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - trigger-at-first mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits) => {
  const copy = join(root, ".mut-taf", label)
  rmSync(copy, { recursive: true, force: true })
  mkdirSync(copy, { recursive: true })
  try {
    cpSync(join(root, "src"), join(copy, "src"), { recursive: true })
    for (const [file, from, to] of edits) {
      const text = readFileSync(join(copy, file), "utf8")
      if (text.split(from).length !== 2) return { harness: `the edit of ${file} does not apply once: ${JSON.stringify(from)}` }
      writeFileSync(join(copy, file), text.replace(from, to))
    }
    const r = spawnSync(process.execPath, [join(root, "test", "trigger-at-first.mjs")], { cwd: root, encoding: "utf8", env: { ...process.env, SHEM_TAF_SRC: join(copy, "src") }, timeout: 300_000, maxBuffer: 64 * 1024 * 1024 })
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    if (r.error !== undefined) return { harness: r.error.message }
    if (!out.includes(`# bundled from ${join(copy, "src")}`)) return { harness: "its copy was not bundled (no `# bundled from` line naming it)" }
    return { out }
  } finally { rmSync(join(root, ".mut-taf"), { recursive: true, force: true }) }
}
/** The `not ok` block of check `name` (its line and the indented lines under it), undefined when it passed, null when
 *  neither was said. */
const failure = (out, name) => {
  const lines = out.split("\n"), at = lines.findIndex((l) => l.startsWith(`not ok - ${name} `))
  if (at < 0) return lines.some((l) => l.startsWith(`ok - ${name} `)) ? undefined : null
  const block = [lines[at]]
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  "); i++) block.push(lines[i])
  return block.join("\n")
}
const control = runOn("control", [])
if (control.harness !== undefined) { say(`not ok - trigger-at-first-mutants: control: harness error: ${control.harness}`); harness = true }
else if (/^not ok - /m.test(control.out) || !/^ok - TAF-CF5 /m.test(control.out)) { say(`not ok - trigger-at-first-mutants: control: trigger-at-first.mjs unmutated did not pass\n${control.out.split("\n").filter((l) => l.startsWith("not ok") || l.startsWith("  ")).slice(0, 12).join("\n")}`); harness = true }
else say("ok - trigger-at-first-mutants: control passes trigger-at-first.mjs")
for (const m of mutants) {
  const r = runOn(m.name, m.edits)
  if (r.harness !== undefined) { say(`not ok - trigger-at-first-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  if (f === null) { say(`not ok - trigger-at-first-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - trigger-at-first-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!m.expect.test(f)) { say(`not ok - trigger-at-first-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else say(`ok - trigger-at-first-mutant ${m.name}: caught by ${m.check}`)
}
process.exit(harness ? 2 : wrong ? 1 : 0)

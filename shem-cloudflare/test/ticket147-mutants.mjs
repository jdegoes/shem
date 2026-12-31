// The mutant of ticket 147 on Cloudflare (decision 1036), judged by test/ticket147.mjs run on a private copy of this
// package's `src` (`.mut-ticket147/<label>/src`, a folder of its own; `node_modules` resolved from the package above
// it; SHEM_CF147_SRC), which goes after its run, the folder with the last:
// - forgotten-at-once: a call its caller stops is forgotten at once, its fiber only asked to stop, as before the fix
//   (T147-CF1: the call is forgotten while its run's uninterruptible part still runs).
// The control (the copy unmutated) must pass. Each edited file gets a first line logging a mark
// (`shem-mutant-mark <label>`); a run without its mark is a harness error, as are a crash, a timeout and no verdict
// line. A mutant is caught only when its check fails in its own words (`expect`). Prints `ok - ...` or `not ok - ...`;
// exits 0 every verdict right, 1 a verdict wrong, 2 a harness error.
//   node test/ticket147-mutants.mjs
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
const mutants = [
  { name: "forgotten-at-once", check: "T147-CF1", expect: /forgotten while its run's uninterruptible part still ran/, edits: [[HOST,
    "            Effect.runFork(Effect.ensuring(Fiber.interrupt(fiber), Effect.promise(forget)))\n",
    "            Effect.runFork(Fiber.interrupt(fiber))\n            this.ending.delete(handle)\n            await this.fnForget(handle)\n            this.stopped.delete(handle)\n"]] }
]

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits) => {
  const copy = join(root, ".mut-ticket147", label)
  rmSync(copy, { recursive: true, force: true })
  mkdirSync(copy, { recursive: true })
  try {
    cpSync(join(root, "src"), join(copy, "src"), { recursive: true })
    const files = new Map()
    for (const [file, from, to] of edits) {
      const text = files.get(file) ?? readFileSync(join(copy, file), "utf8")
      const at = text.indexOf(from)
      if (at < 0 || text.indexOf(from, at + 1) >= 0) return { harness: `the edit of ${file} does not apply once: ${JSON.stringify(from)}` }
      files.set(file, text.replace(from, to))
    }
    for (const f of edits.length === 0 ? [HOST] : [...files.keys()]) {
      const text = files.get(f) ?? readFileSync(join(copy, f), "utf8")
      writeFileSync(join(copy, f), `console.log("shem-mutant-mark ${label}");\n${text}`)
    }
    const r = spawnSync(process.execPath, [join(root, "test", "ticket147.mjs")], { cwd: root, encoding: "utf8", env: { ...process.env, SHEM_CF147_SRC: join(copy, "src") }, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    if (r.error !== undefined) return { harness: r.error.message }
    if (!out.includes(`shem-mutant-mark ${label}`)) return { harness: "its edited source was not loaded (no mark)" }
    return { out }
  } finally { rmSync(copy, { recursive: true, force: true }) }
}
/** The `not ok` block of check `name` (its line and the indented lines under it), or undefined when it passed. */
const failure = (out, name) => {
  const lines = out.split("\n"), at = lines.findIndex((l) => l.startsWith(`not ok - ${name} `))
  if (at < 0) return lines.some((l) => l.startsWith(`ok - ${name} `)) ? undefined : null
  const block = [lines[at]]
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  "); i++) block.push(lines[i])
  return block.join("\n")
}
const control = runOn("control", [])
if (control.harness !== undefined) { say(`not ok - ticket147-mutants: control: harness error: ${control.harness}`); harness = true }
else if (/^not ok - /m.test(control.out) || !/^ok - T147-CF1 /m.test(control.out)) { say(`not ok - ticket147-mutants: control: ticket147.mjs unmutated did not pass\n${control.out.split("\n").filter((l) => /^(not )?ok - |^  /.test(l)).join("\n")}`); wrong = true }
else say("ok - ticket147-mutants: control passes ticket147.mjs")
for (const m of mutants) {
  const r = runOn(m.name, m.edits)
  if (r.harness !== undefined) { say(`not ok - ticket147-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  if (f === null) { say(`not ok - ticket147-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - ticket147-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!m.expect.test(f)) { say(`not ok - ticket147-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else say(`ok - ticket147-mutant ${m.name}: caught by ${m.check}`)
}
rmSync(join(root, ".mut-ticket147"), { recursive: true, force: true })
process.exit(harness ? 2 : wrong ? 1 : 0)

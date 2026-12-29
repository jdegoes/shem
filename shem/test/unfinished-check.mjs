// Ticket 295: every core suite that calls test/unfinished.ts's `guardUnfinished` fails by name when it runs out of
// work unfinished, each broken by hand (built: dist/test). For each such suite, a copy of its built file beside it
// (`dist/test/.unfinished-<suite>.js`, so its imports resolve as the original's) waits for ever on what never comes, an
// unsettled promise with no timer or I/O, right after its guard, before any check:
// - UF-<suite>: the copy exits 1, saying `not ok - <suite>: the check after "none" never ended`.
// - UF-all: every suite of test/ that ends by `process.exit(0)` calls the guard (children.ts, a child program, aside).
// - UF-named: a toy suite guarded the same way passes a check (`ok - first`), then waits for ever: it names `first`.
// Mutant (--mutants), on a copy of the helper the copies import instead: `no-before-exit` (the guard installs no
// `beforeExit`): UF-named is not caught by name, and must be reported failing ("ran out of work silently").
// Each copy is removed after its run. Prints `ok - <name>` or `not ok - <name>`; exits 1 on a failure.
//   node test/unfinished-check.mjs [--mutants]     (after `npm run build`)
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const dist = join(root, "dist", "test"), src = join(root, "test")
let failed = false
const say = (name, wrong) => { if (wrong === undefined) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong}`) } }
const HELPER = "unfinished.js"
/** A copy of `text` beside the built suites, run, removed: its exit code and its output. */
const runCopy = (name, text) => {
  const path = join(dist, `.unfinished-${name}.js`)
  writeFileSync(path, text)
  try {
    const r = spawnSync(process.execPath, [path], { encoding: "utf8", timeout: 120_000, env: { ...process.env } })
    return { status: r.status, signal: r.signal, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }
  } finally { rmSync(path, { force: true }) }
}
/** The suite's built text with an endless wait right after its guard's call, before any check. */
const broken = (text, suite, helper = HELPER) => {
  const call = `guardUnfinished("${suite}");`
  if (text.split(call).length !== 2) return undefined
  return text.replace(`from "./${HELPER}"`, `from "./${helper}"`).replace(call, `${call}\nawait new Promise(() => { });`)
}
/** Its verdict: exit 1 and the line naming the check after `after`. */
const judged = (r, suite, after) => {
  const line = `not ok - ${suite}: the check after "${after}" never ended`
  if (r.out.includes(line) && r.status === 1) return undefined
  return r.status === 0 ? `it ran out of work silently: exit 0 (${r.out.trim().split("\n").slice(-2).join(" | ").slice(0, 200)})`
    : `exit ${r.status}${r.signal ? ` (${r.signal})` : ""}, not the line ${JSON.stringify(line)}: ${r.out.trim().split("\n").slice(-2).join(" | ").slice(0, 300)}`
}
// (a toy run as the suites are: its exit after its run, which never ends: a promise nothing settles)
const TOY = (helper) => `import { guardUnfinished } from "./${helper}";\nguardUnfinished("toy");\nconsole.log("ok - first");\nnew Promise(() => { }).then(() => process.exit(0));\n`
// (the guarded suites, as their sources call the guard: each must have it built)
const suites = readdirSync(src).filter((f) => f.endsWith(".ts") && f !== "unfinished.ts")
  .filter((f) => /^guardUnfinished\("([^"]+)"\)$/m.test(readFileSync(join(src, f), "utf8")))
  .map((f) => ({ file: f, suite: /^guardUnfinished\("([^"]+)"\)$/m.exec(readFileSync(join(src, f), "utf8"))[1] }))
if (suites.length === 0) say("UF guarded suites", "no suite calls guardUnfinished")
// (UF-all: every suite that ends by `process.exit(0)` calls the guard, so a suite added later cannot go without it;
// children.ts is a child program of children-failure.ts, which ends by running out of work on purpose)
const NOT_SUITES = new Set(["children.ts"])
const unguarded = readdirSync(src).filter((f) => f.endsWith(".ts") && f !== "unfinished.ts" && !NOT_SUITES.has(f))
  .filter((f) => /process\.exit\(0\)/.test(readFileSync(join(src, f), "utf8")) && !suites.some((x) => x.file === f))
say("UF-all every suite that exits 0 by itself calls the guard", unguarded.length === 0 ? undefined : `unguarded: ${unguarded.join(", ")}`)
for (const { file, suite } of suites) {
  if (suite !== file.slice(0, -3)) { say(`UF-${suite}`, `${file} guards under another name`); continue }
  let text
  try { text = readFileSync(join(dist, file.replace(/\.ts$/, ".js")), "utf8") } catch { say(`UF-${suite}`, "not built"); continue }
  const t = broken(text, suite)
  if (t === undefined) { say(`UF-${suite}`, `its built file does not call guardUnfinished("${suite}") once`); continue }
  say(`UF-${suite} left waiting before its first check, it fails by name`, judged(runCopy(suite, t), suite, "none"))
}
say("UF-named a suite left waiting after a check names that check", judged(runCopy("toy", TOY(HELPER)), "toy", "first"))
if (process.argv.includes("--mutants")) {
  const helper = readFileSync(join(dist, HELPER), "utf8")
  const from = /\n\s*process\.on\("beforeExit", \(\) => \{[\s\S]*?\n\s*\}\);\n/
  if (!from.test(helper)) say("mutant no-before-exit", "does not apply: no beforeExit hook in the built helper")
  else {
    const name = ".unfinished-mutant-helper.js", path = join(dist, name)
    writeFileSync(path, helper.replace(from, "\n"))
    try {
      const got = judged(runCopy("toy-mutant", TOY(name)), "toy", "first")
      say("mutant no-before-exit is caught by UF-named", got !== undefined && got.includes("ran out of work silently") ? undefined : `not caught: ${got ?? "passed"}`)
    } finally { rmSync(path, { force: true }) }
  }
}
process.exit(failed ? 1 : 0)

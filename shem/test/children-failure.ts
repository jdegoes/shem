// A failing test body's error reaches stderr (test/children.ts's `runWithChildren`): a body that throws an
// AssertionError, one that rejects with an Error, and one whose Error has a cause of its own, each a program of its own,
// must exit 1 with the error's message on stderr. Before, the cause was printed as an object, the error in it as `[Error]`, and cli-restart's
// failure under load (2026-12-19) said nothing of why.
//
//   node dist/test/children-failure.js             the checks
//   node dist/test/children-failure.js --mutants   also: a control (children.js as it is), then the mutant, a copy of
//                                                  dist/test/children.js printing the cause as it is, which must fail
//                                                  the case of an error with a cause, in its words
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const MARK = "a planted failure 7f3c, its message to be read"
const bodies = {
  assertion: `assert.equal(1, 2, ${JSON.stringify(MARK)})`,
  rejection: `throw new Error(${JSON.stringify(MARK)})`,
  // (an error with a cause of its own, as a spawned command's or a SQLite error has: printed as it is, inside the
  // cause's object, Node showed it as `[Error]` alone, which is what cli-restart's log said)
  caused: `throw new Error(${JSON.stringify(MARK)}, { cause: new Error("what lay under it") })`
}
const said: Record<string, string> = { assertion: "an AssertionError", rejection: "a rejected Error", caused: "an Error with a cause of its own" }
/** A program running `body` through `module`'s runWithChildren: its exit and stderr. */
const runBody = (module: string, body: string) => {
  const src = `import assert from "node:assert/strict"; import { runWithChildren } from ${JSON.stringify(pathToFileURL(module).href)}
runWithChildren(async () => { ${body} })`
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", src], { cwd: here, encoding: "utf8", timeout: 60_000 })
  return { code: r.status, err: r.stderr }
}
/** Each body's failure in its own words, or undefined. */
const cases = (module: string): Record<string, string | undefined> => Object.fromEntries(Object.entries(bodies).map(([k, body]) => {
  const r = runBody(module, body)
  return [k, r.code !== 1 ? `exit ${r.code}, not 1: ${r.err.slice(0, 200)}` : r.err.includes(MARK) ? undefined : `the error's message not on stderr: ${r.err.slice(0, 200)}`]
}))

const MODULE = join(here, "children.js")
const own = cases(MODULE)
let failed = false
for (const [k, why] of Object.entries(own)) {
  if (why === undefined) console.log(`ok - CHILD-FAIL ${k}: a body failing with ${said[k]} exits 1 with its message on stderr`)
  else { failed = true; console.log(`not ok - CHILD-FAIL ${k}: ${why}`) }
}
if (process.argv.includes("--mutants")) {
  const text = readFileSync(MODULE, "utf8")
  const from = "console.error(Cause.pretty(exit.cause));"
  if (Object.values(own).some((w) => w !== undefined)) { failed = true; console.log("not ok - CHILD-FAIL mutants: HARNESS ERROR, the control (children.js as it is) fails; no verdict counts") }
  else if (text.split(from).length !== 2) { failed = true; console.log("not ok - CHILD-FAIL mutant cause-unprinted: does not apply (its text is not in children.js exactly once)") }
  else {
    const dir = mkdtempSync(join(here, ".children-mutant-"))
    try {
      const copy = join(dir, "children.js")
      // (its imports are package names and node: modules, so the copy resolves them as the original does)
      writeFileSync(copy, text.replace(from, "console.error(exit.cause);"))
      const why = cases(copy).caused
      if (why !== undefined && why.includes("the error's message not on stderr")) console.log(`ok - CHILD-FAIL mutant cause-unprinted caught by case caused: "the error's message not on stderr"`)
      else { failed = true; console.log(`not ok - CHILD-FAIL mutant cause-unprinted: not caught by case caused${why !== undefined ? ` (it failed otherwise: ${why})` : ""}`) }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}
process.exit(failed ? 1 : 0)

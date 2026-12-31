// The one step runner of the packages' npm tests: every step runs, each says its own verdict, and the run fails if any
// step failed. A chain joined by `&&` stopped at its first failure and hid every later step's verdict: a mutant batch
// whose control failed once left the whole suite after it unrun (ticket 387's TOC2, 2026-12-30).
//   node ../shem/test/steps.mjs <script>      (from a package: `npm test` runs it under test/lock.mjs)
// reads the package's `<script>` (`test:steps`, the steps joined by " && ", so the one package.json merger merges them
// step by step as before), and runs each step in order through the shell in the package's folder
// (`npm_config_local_prefix`, else the current folder), its output passed through. Before a step:
//   # step <i>/<n>: <command>
// after it:
//   # step <i>/<n>: ok in <s> s: <command>        or        # step <i>/<n>: FAILED (exit <c>) in <s> s: <command>
// and at the end one line, `# steps: summary: <n> steps, <k> failed[: <i> <command>, ...]`. It exits 0 when every step
// passed, else the first failed step's exit code (1 for a step ended by a signal). A step that builds what later steps
// use (`npm run build`) failing makes them fail too, each saying so; they are not skipped.
// A script's steps are not run by `npm run <script>` directly: that is the `&&` chain, which stops.
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const [name] = process.argv.slice(2)
if (name === undefined) { console.error("usage: node steps.mjs <script>"); process.exit(2) }
const dir = process.env.npm_config_local_prefix ?? process.cwd()
const script = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts?.[name]
if (typeof script !== "string" || script.trim() === "") { console.error(`steps: ${join(dir, "package.json")} has no script ${name}`); process.exit(2) }
const steps = script.split(" && ").map((s) => s.trim())
if (steps.some((s) => s === "")) { console.error(`steps: ${name} has an empty step`); process.exit(2) }
const failed = []
steps.forEach((step, i) => {
  const at = `${i + 1}/${steps.length}`
  console.log(`# step ${at}: ${step}`)
  const start = Date.now()
  const r = spawnSync(step, { shell: true, stdio: "inherit", cwd: dir, env: process.env })
  const s = ((Date.now() - start) / 1000).toFixed(1)
  const code = r.status ?? (r.error !== undefined ? 2 : 1)
  if (code === 0) console.log(`# step ${at}: ok in ${s} s: ${step}`)
  else {
    console.log(`# step ${at}: FAILED (exit ${r.status ?? `signal ${r.signal ?? r.error?.message}`}) in ${s} s: ${step}`)
    failed.push({ i: i + 1, step, code })
  }
})
console.log(`# steps: summary: ${steps.length} steps, ${failed.length} failed${failed.length === 0 ? "" : `: ${failed.map((f) => `${f.i} ${f.step}`).join(", ")}`}`)
process.exit(failed.length === 0 ? 0 : failed[0].code)

// The step runner's check (test/steps.mjs), in core's npm test: in a scratch package whose `test:steps` is three steps,
// the middle one failing (exit 3):
// - SR1: every step runs: the third writes its mark after the second failed;
// - SR2: each step says its verdict (1 ok, 2 FAILED (exit 3), 3 ok) and the summary names the failed step;
// - SR3: the run exits with the failed step's code, 3; and with every step passing, 0.
// Mutant "stops at first failure" (a step after a failed one not run, as `&&` did) must fail SR1, in its words.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
let bad = false
const check = (name, ok, why) => { console.log(`${ok ? "ok" : "not ok"} - ${name}${ok ? "" : `: ${why}`}`); if (!ok) bad = true }

/** The runner at `runner` on a scratch package with `steps`; its output, exit and whether the third step's mark exists. */
const runOn = (runner, steps) => {
  const p = mkdtempSync(join(tmpdir(), "shem-steps-check-"))
  try {
    writeFileSync(join(p, "package.json"), JSON.stringify({ name: "steps-check", private: true, scripts: { "test:steps": steps } }))
    const env = { ...process.env }; delete env.npm_config_local_prefix
    const r = spawnSync(process.execPath, [runner, "test:steps"], { cwd: p, encoding: "utf8", env })
    return { out: r.stdout + r.stderr, status: r.status, third: existsSync(join(p, "third")) }
  } finally { rmSync(p, { recursive: true, force: true }) }
}
const STEPS = `node -e "console.log('one')" && node -e "process.exit(3)" && node -e "require('node:fs').writeFileSync('third', '')"`
const sr1 = (r) => r.third ? undefined : "the step after the failed one did not run: its mark is missing"

const real = runOn(join(here, "steps.mjs"), STEPS)
check("SR1 every step runs: the third ran after the second failed", sr1(real) === undefined, sr1(real))
const said = ["# step 1/3: ok in ", "# step 2/3: FAILED (exit 3) in ", "# step 3/3: ok in ", "# steps: summary: 3 steps, 1 failed: 2 node -e"]
const missing = said.filter((s) => !real.out.includes(s))
check("SR2 each step says its verdict, and the summary names the failed one", missing.length === 0, `missing ${JSON.stringify(missing)} in:\n${real.out}`)
const pass = runOn(join(here, "steps.mjs"), `node -e "0" && node -e "require('node:fs').writeFileSync('third', '')"`)
check("SR3 the run exits with the failed step's code (3), and 0 when every step passed", real.status === 3 && pass.status === 0 && pass.out.includes("# steps: summary: 2 steps, 0 failed"), `exits ${real.status} and ${pass.status}`)

// ---- mutant "stops at first failure": a step after a failed one is not run
const M = mkdtempSync(join(tmpdir(), "shem-steps-check-mutant-"))
try {
  const text = readFileSync(join(here, "steps.mjs"), "utf8")
  const from = "  const at = `${i + 1}/${steps.length}`\n"
  if (text.split(from).length !== 2) check("mutant stops-at-first-failure applies once", false, "its edit's text is not in steps.mjs exactly once")
  else {
    writeFileSync(join(M, "steps.mjs"), text.replace(from, "  if (failed.length > 0) return\n" + from))
    const mut = runOn(join(M, "steps.mjs"), STEPS)
    const why = sr1(mut)
    check("mutant stops-at-first-failure caught by SR1: \"the step after the failed one did not run\"", why !== undefined && /did not run/.test(why), `SR1 said ${why ?? "nothing: it passed"}`)
  }
} finally { rmSync(M, { recursive: true, force: true }) }
process.exit(bad ? 1 : 0)

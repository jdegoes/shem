// The mutants of ticket 313's densifying probe, applied to a private copy of the built tests (dist/test/gates.js;
// ../../shem/test/mutant-run.mjs), caught only when GD8 fails in its own words:
// - `densify-never`: the probe starts at its slots (GD8's 1 s), not its floor, and keeps them however sparse it is (the
//   steer does nothing). After GD8's first look its slots are still its 1 s, and GD8 fails as such: by its verdict
//   it could not, since a probe kept at its slots reached one late, at a lower ρ (r313-r1's unlocked batch).
// - `stops-early`: the probe stops sampling 3 s in (its slot set past the run), a probe that stops before its estimate
//   is tight enough to judge the bound. It must give no verdict, and fail.
// - `extend-never`: a crash test too sparse for a verdict never extends its span (`extendWhileSparse` returns at
//   once). GD9's stand-in, sparse for 3 rounds, is extended none.
// - `cap-ignored`: the extension has no cap, so one that never reaches a verdict runs on. GD9's stand-in runs past its
//   cap, and GD9 fails as such.
// The first two act only on a densifying probe and the last two only on the extension; GD1 to GD7 use fixed slots, so
// each fails GD8 or GD9 alone. A control runs the target
// unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit applies once.
// Run after `npm run build`: node test/gates-derive-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEdits, runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const GATES = "dist/test/gates.js"
const targets = { gatesDerive: { test: "dist/test/gates-derive.js", check: "GD8", style: "tap" }, gatesDerive9: { test: "dist/test/gates-derive.js", check: "GD9", style: "tap" } }
const STEER = "const next = now().sparse ? Math.max(floor(), cur / 2) : Math.min(slot, cur * 2);"
const EXTEND = "while (gauge.sparse()) {"
const CAP = "if (performance.now() - began >= cap)"
const GD9 = "GD9 a crash test too sparse for a verdict extends its span with its own calls until the probe gives one, never past its cap"
const FIRST = "const first = densify ? Math.min(slot, early / PROBE_SHARE) : slot;"
const mutants = [
  { name: "densify-never", target: "gatesDerive", file: GATES, edits: [[FIRST, "const first = slot;"], [STEER, "const next = cur;"]],
    expect: "never went below its 1000 ms (" },
  { name: "stops-early", target: "gatesDerive", file: GATES,
    edits: [[STEER, "const next = performance.now() - began > 3000 ? 1e9 : now().sparse ? Math.max(floor(), cur / 2) : Math.min(slot, cur * 2);"]],
    expect: "the probe gave no verdict" },
  { name: "extend-never", target: "gatesDerive9", file: GATES, edits: [[EXTEND, "while (false) {"]],
    expect: "was extended undefined round(s)" },
  { name: "cap-ignored", target: "gatesDerive9", file: GATES, edits: [[CAP, "if (performance.now() - began >= 1e9)"]],
    expect: "a probe never giving a verdict ran" }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cluster gates-derive mutants", root, mutants }))
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-gates-derive-mutants-${process.pid}`)
// (each mutant's exact set of failing checks: GD8 alone, the others' probes fixed; test/mutant-run.mjs, ticket 171). A
// check is named by its line up to its first ": ", and GD8's line has none, so its name is its whole line (r313c)
const GD8 = "GD8 a densifying probe starts at its own cost over its share, and on a file held 80% of the time gives a verdict where its 1 s slots could not"
const EXACT = {
  "densify-never": [GD8],
  "stops-early": [GD8],
  "extend-never": [GD9],
  "cap-ignored": [GD9]
}
process.exit(runBatch({ exact: EXACT, title: "cluster gates-derive", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))

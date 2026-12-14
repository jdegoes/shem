// Runs a suite's test files, side by side, through Shem's test/run-file.mjs (which says how): `npm test`
// (`node test/run.mjs test`) and `npm run properties` (`node test/run.mjs properties`).
//
// test/manifest.json lists every step of each suite, in the order they run one at a time (`SHEM_TEST_WIDTH=1`), with
// what each must print (`oks`: how many `ok - ` lines), its hang deadline (`deadline`, seconds) and what it was
// measured to take (`wall`, `cpu`, `kind`; SHEM_TEST_MEASURE=1 rewrites them). A step is `ENV=value` words, then
// node's own arguments, then the file under test/.
//
//   node test/run.mjs <test|properties> [file ...]   the suite, or only its steps that run the files named
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runSuite } from "../../shem/test/run-file.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const manifest = JSON.parse(readFileSync(join(root, "test", "manifest.json"), "utf8"))

const parse = (step) => {
  const words = step.split(" ")
  const env = {}
  while (/^[A-Z_]+=/.test(words[0])) { const [k, v] = words.shift().split("="); env[k] = v }
  const file = words.pop()
  return { name: step, env, node: words, file: `test/${file}`, bare: file }
}

const [suite, ...only] = process.argv.slice(2)
if (manifest[suite] === undefined) { console.error(`usage: node test/run.mjs <${Object.keys(manifest).join("|")}> [file ...]`); process.exit(2) }
const steps = Object.keys(manifest[suite]).map(parse).filter((s) => only.length === 0 || only.includes(s.bare))
if (steps.length === 0) { console.error(`no step of the ${suite} suite runs ${only.join(", ")}`); process.exit(2) }
await runSuite({ root, suite, steps })

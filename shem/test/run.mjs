// Runs a suite's test files, side by side, through test/run-file.mjs (which says how): `npm test` (`node test/run.mjs`)
// and `npm run properties` (`node test/run.mjs properties`, the property suites each in full).
//
// test/manifest.json lists every file of each suite, in the order they run one at a time (`SHEM_TEST_WIDTH=1`), with
// what each must print (`oks`: how many `ok - ` lines; a file that stops early, say its program waits on something
// that never comes and Node runs out of work, exits zero, so only this catches it), its hang deadline (`deadline`,
// seconds) and what it was measured to take (`wall`, `cpu`, `kind`; SHEM_TEST_MEASURE=1 rewrites them). A file
// `<name>` is `dist/test/<name>.js`; `<name>:fast` is its fast variant (`SHEM_PROPERTY_FAST=1`: each declared shape
// once; its full run is in `npm run properties`).
//
//   node test/run.mjs [test|properties] [file ...]   the suite (`test` by default), or only the files named
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runSuite } from "./run-file.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const manifest = JSON.parse(readFileSync(join(root, "test", "manifest.json"), "utf8"))
const [suite = "test", ...only] = process.argv.slice(2)
if (manifest[suite] === undefined) { console.error("usage: node test/run.mjs [test|properties] [file ...]"); process.exit(2) }
const unknown = only.filter((f) => !(f in manifest[suite]))
if (unknown.length > 0) { console.error(`not in the ${suite} suite: ${unknown.join(", ")}`); process.exit(2) }
const steps = Object.keys(manifest[suite]).filter((name) => only.length === 0 || only.includes(name))
  .map((name) => { const [path, variant] = name.split(":"); return { name, file: `dist/test/${path}.js${variant ? `:${variant}` : ""}` } })
await runSuite({ root, suite, steps })

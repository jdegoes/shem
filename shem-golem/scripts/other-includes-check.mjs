// The other component builds src/shem-golem.ts through other/tsconfig.json, whose `include` lists the files of ../src
// it compiles; rollup's TypeScript plugin transpiles only those, so a module of ../src that the provider imports and
// the list leaves out fails the other component's build ("Expected '{', got 'interface'", a merge of 2026-12-17),
// though `tsc -p other` passes (it follows imports). Every local module src/shem-golem.ts imports (`./x.js`) must be
// listed. Mutant `include-dropped`: one left out of the list, which this must refuse.
//   node scripts/other-includes-check.mjs [--mutants]
import { existsSync, readFileSync } from "node:fs"

const src = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
const config = readFileSync(new URL("../other/tsconfig.json", import.meta.url), "utf8")
const missing = (cfg) => {
  const include = JSON.parse(cfg).include ?? []
  return [...src.matchAll(/from "\.\/([\w-]+)\.js"/g)].map((m) => m[1])
    .filter((n) => existsSync(new URL(`../src/${n}.ts`, import.meta.url)) && !include.includes(`../src/${n}.ts`))
}
let failed = false
const m = missing(config)
if (m.length === 0) console.log("ok - other-includes")
else { failed = true; console.log(`not ok - other-includes: other/tsconfig.json leaves out ${m.map((n) => `../src/${n}.ts`).join(", ")}`) }
if (process.argv.includes("--mutants")) {
  const mutated = config.replace(/\s*"\.\.\/src\/owned-gate\.ts",/, "")
  if (mutated === config) { failed = true; console.log("not ok - other-includes mutant include-dropped: it does not apply") }
  else if (missing(mutated).length > 0) console.log("ok - other-includes mutant include-dropped caught")
  else { failed = true; console.log("not ok - other-includes mutant include-dropped: not caught") }
}
process.exit(failed ? 1 : 0)

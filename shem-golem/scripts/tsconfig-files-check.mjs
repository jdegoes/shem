// Every file a component's entry imports is listed in that component's tsconfig (setup part, static, offline). A
// component's build bundles only the files its tsconfig takes in (`include`, `files`); tsc follows imports past the
// list, so `tsc -p` passes, but the build's bundler cannot parse a TypeScript file left out ("Expression expected"):
// src/turn-beat.ts, missing from other/tsconfig.json, failed `golem build` in the DR-5 fix's live chain fx2. From each
// component's entry (its `src/main.ts`), every relative import, followed transitively (`./x.js` read as `./x.ts`, or
// `./x.d.ts`), must be matched by its tsconfig's list. Mutant (`--mutants`) `file-dropped`: other/tsconfig.json
// without src/turn-beat.ts, caught.
//   node scripts/tsconfig-files-check.mjs [--mutants]
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
/** The components: their directory (where tsconfig.json is) and entry. */
const COMPONENTS = [{ dir: root, entry: "src/main.ts" }, { dir: join(root, "other"), entry: "src/main.ts" }]

/** The files `entry` imports, transitively, by relative path (its own included). */
const importsOf = (entry) => {
  const seen = new Set(), todo = [entry]
  while (todo.length > 0) {
    const f = todo.pop()
    if (seen.has(f)) continue
    seen.add(f)
    const text = readFileSync(f, "utf8")
    for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"'\n]*?(?:from\s+)?["'](\.{1,2}\/[^"']+)["']/g)) {
      const spec = m[1], base = resolve(dirname(f), spec)
      const candidates = spec.endsWith(".js") ? [base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".d.ts"), base] : [base, `${base}.ts`, `${base}.d.ts`]
      const hit = candidates.find((c) => existsSync(c) && c.endsWith(".ts"))
      if (hit !== undefined) todo.push(hit)
    }
  }
  return [...seen]
}
/** Whether `file` is taken in by a tsconfig in `dir` whose `include` and `files` are `list`. */
const listed = (dir, list, file) => list.some((p) => {
  const abs = resolve(dir, p)
  if (p.endsWith("/**/*.ts")) { const prefix = abs.slice(0, -"/**/*.ts".length) + "/"; return file.startsWith(prefix) && file.endsWith(".ts") }
  if (p.endsWith("/*.ts")) { const d = abs.slice(0, -"/*.ts".length); return dirname(file) === d && file.endsWith(".ts") }
  return abs === file
})
const configOf = (dir) => JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8"))
const rule = (configs) => COMPONENTS.flatMap(({ dir, entry }) => {
  const c = configs.get(dir), list = [...(c.include ?? []), ...(c.files ?? [])]
  return importsOf(join(dir, entry)).filter((f) => !listed(dir, list, f)).map((f) => `${relative(root, join(dir, "tsconfig.json"))} does not list ${relative(dir, f)}, which ${relative(root, join(dir, entry))} imports`)
})

let failed = false
const configs = new Map(COMPONENTS.map(({ dir }) => [dir, configOf(dir)]))
const found = rule(configs)
const counted = COMPONENTS.map(({ dir, entry }) => `${relative(root, join(dir, entry)) || entry} ${importsOf(join(dir, entry)).length}`).join(", ")
if (found.length === 0) console.log(`ok - tsconfig-files: every file each component's entry imports is in its tsconfig (${counted})`)
else { failed = true; for (const p of found) console.log(`not ok - tsconfig-files: ${p}`) }
if (process.argv.includes("--mutants")) {
  const other = join(root, "other"), c = configOf(other)
  const include = (c.include ?? []).filter((p) => p !== "../src/turn-beat.ts")
  if (include.length === (c.include ?? []).length) { failed = true; console.log("not ok - tsconfig-files mutant file-dropped: it does not apply") }
  else {
    const m = rule(new Map([...configs, [other, { ...c, include }]]))
    if (m.length > 0) console.log(`ok - tsconfig-files mutant file-dropped caught: ${m[0]}`)
    else { failed = true; console.log("not ok - tsconfig-files mutant file-dropped: not caught") }
  }
}
process.exit(failed ? 1 : 0)

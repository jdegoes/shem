// Every script of this package loads (setup part): each `*.mjs` here and in scripts/ has its imports resolved as Node
// itself resolves them when it runs the script, transitively through this package's own files (`.mjs`, `.js`, `.ts`),
// so a script that cannot load fails setup by its name, before any part runs it. Node runs a `.ts` by stripping its
// types and does not map an import's `.js` to a `.ts` as tsc and esbuild do: src/app.ts's `./app-build.js` resolves
// in a Golem build and in tsc, never from a script (17690db8 pushed scripts/deploys.mjs importing src/app.ts, and its
// part failed to load; this gate, the coordinator's ruling). Followed: static imports and re-exports (`import ... from`,
// `import "..."`, `export ... from`; `import type` skipped, as Node strips it) and dynamic imports of a literal
// (`import("...")`); a dynamic import of anything else is not followed. A relative import must name a file that is
// there; a bare one must resolve from this package (`import.meta.resolve`), and is not followed into its package.
//   node scripts/script-imports-gate.mjs            the check: `ok - script-imports ...` or `not ok - ...` per script
//   node scripts/script-imports-gate.mjs --mutants  also: a script made to import src/app.ts is named, and fails
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

// (a bare import resolves from the file that makes it, as Node resolves it: `import.meta.resolve`'s parent, which
// Node honours only with this flag, so the gate runs itself again under it)
if (!process.execArgv.includes("--experimental-import-meta-resolve")) {
  const r = spawnSync(process.execPath, ["--experimental-import-meta-resolve", "--no-warnings", fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" })
  process.exit(r.status ?? 1)
}

const D = join(dirname(fileURLToPath(import.meta.url)), "..")

/** The specifiers Node loads `text` with: static imports and re-exports (not `import type` / `export type`), and
 *  dynamic imports of a string literal. Template literals and comments are removed first, so that code a script
 *  writes out (a generated file's text, a mutant's) and a commented import are not followed. */
export const specifiersOf = (text) => {
  const code = text.replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1")
  const out = new Set()
  for (const m of code.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\bfrom\s*)?["']([^"']+)["']/gm)) out.add(m[1])
  for (const m of code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) out.add(m[1])
  return [...out]
}

/** Each import of `entry` (an absolute path) that does not resolve, followed through this package's files:
 *  `{ from, spec, why }`. `read(path)` gives a file's text (the mutants give one of their own). */
export const unresolved = (entry, read = (p) => readFileSync(p, "utf8"), exists = existsSync) => {
  const bad = [], seen = new Set()
  const walk = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const spec of specifiersOf(read(file))) {
      if (spec.startsWith("node:")) continue
      if (spec.startsWith(".") || spec.startsWith("/")) {
        const target = resolve(dirname(file), spec)
        if (!exists(target)) { bad.push({ from: relative(D, file), spec, why: `no file ${relative(D, target)} (Node maps no .js to .ts)` }); continue }
        if (/\.(mjs|js|ts)$/.test(target) && !target.includes(`${join("node_modules", "")}`)) walk(target)
        continue
      }
      try { import.meta.resolve(spec, pathToFileURL(file).href) } catch (e) { bad.push({ from: relative(D, file), spec, why: String(e?.code ?? e?.message ?? e) }) }
    }
  }
  walk(entry)
  return bad
}

/** This package's scripts: each `*.mjs` at its top and in scripts/. */
export const scripts = () => [D, join(D, "scripts")].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".mjs") && statSync(join(d, f)).isFile()).map((f) => join(d, f)))

let failed = false
for (const s of scripts()) {
  const bad = unresolved(s)
  if (bad.length === 0) continue
  failed = true
  console.log(`not ok - script-imports: ${relative(D, s)} cannot load: ${bad.map((b) => `${b.from} imports "${b.spec}": ${b.why}`).join("; ")}`)
}
if (!failed) console.log(`ok - script-imports: every script's imports resolve as Node resolves them (${scripts().length} scripts, through this package's own files)`)

if (process.argv.includes("--mutants")) {
  // (a script made to import src/app.ts, as 17690db8's deploys.mjs did: named, through app.ts's ./app-build.js)
  const target = join(D, "scripts", "deploys.mjs")
  const mutated = (p) => p === target ? `const { FnSleep } = await import("../src/app.ts")\n${readFileSync(p, "utf8")}` : readFileSync(p, "utf8")
  const bad = unresolved(target, mutated)
  const caught = bad.some((b) => b.from === join("src", "app.ts") && b.spec === "./app-build.js")
  if (caught) console.log(`ok - script-imports mutant app-ts-imported caught: ${bad[0].from} imports "${bad[0].spec}": ${bad[0].why}`)
  else { failed = true; console.log(`not ok - script-imports mutant app-ts-imported not caught: ${JSON.stringify(bad)}`) }
  // (a commented import is not followed: the gate reads the code, not its comments)
  const commented = unresolved(target, (p) => p === target ? `// await import("../src/app.ts")\n${readFileSync(p, "utf8")}` : readFileSync(p, "utf8"))
  if (commented.length === 0) console.log("ok - script-imports: a commented import of src/app.ts is not followed")
  else { failed = true; console.log(`not ok - script-imports: a commented import was followed: ${JSON.stringify(commented)}`) }
}
process.exit(failed ? 1 : 0)

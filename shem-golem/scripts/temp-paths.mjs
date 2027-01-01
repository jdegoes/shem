// Ticket 436 (from ticket 435's guard): no file of the harness names a fixed temporary directory, the macOS path or the
// Unix one, so nothing fails on another OS before it starts. A directory comes from the harness's root
// (temp-root.mjs: os.tmpdir(), or SHEM_GOLEM_TMP). The pattern is shared: shem-console's
// test/unit/temp-paths.test.ts reads it from here, not a second copy.
// Checks: the package's src/ and scripts/ name none (test.sh's setup part runs this); planted lines, the macOS path,
// a quoted Unix path and a bare one, are caught, and a tmpdir() path is not.
//   node scripts/temp-paths.mjs
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { tempRoot, tempRootRefusal } from "./temp-root.mjs"

// (built from parts, so this file does not name them itself)
const TMP = "tmp"
/** A line naming a fixed temporary directory: the macOS one anywhere, the Unix one quoted. */
export const FIXED = new RegExp(`/private/${TMP}\\b|["'\`]/${TMP}(?:/|["'\`])`)

/** The `file:line: text` of each line in `files` (path, text) naming a fixed temporary directory. */
export const fixedTemps = (files) =>
  files.flatMap(([f, text]) => text.split("\n").flatMap((line, i) => FIXED.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : []))

/** The source files under `dir` of `root` (relative paths), node_modules left out. */
export const sourcesUnder = (root, dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === "node_modules" ? [] : sourcesUnder(root, join(dir, e.name)))
    : /\.(ts|mts|mjs|js|sh)$/.test(e.name) ? [join(dir, e.name)] : [])

/** Planted lines, each to be caught but the last (a tmpdir() path). */
export const PLANTED = [
  ["a.mjs", `const ROOT = "/private/${TMP}"`],
  ["b.ts", `writeFileSync('/${TMP}/x.log', "")`],
  ["c.sh", `cd "/${TMP}"`],
  ["d.mjs", `const dir = join(tmpdir(), "shem-golem-server-")`]
]

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..")
  const files = ["src", "scripts"].flatMap((d) => sourcesUnder(root, d)).map((f) => [relative(root, join(root, f)), readFileSync(join(root, f), "utf8")])
  const found = fixedTemps(files)
  let failed = false
  if (found.length === 0) console.log(`ok - temp-paths: no file of src/ or scripts/ names a fixed temporary directory (${files.length} files)`)
  else { failed = true; console.log(`not ok - temp-paths: take the directory from scripts/temp-root.mjs (os.tmpdir(), or SHEM_GOLEM_TMP):\n${found.map((l) => `#   ${l}`).join("\n")}`) }
  const caught = fixedTemps(PLANTED).map((s) => s.split(":")[0])
  if (caught.join() === "a.mjs,b.ts,c.sh") console.log("ok - temp-paths-planted: the macOS path, a quoted and a bare Unix path caught; a tmpdir() path not")
  else { failed = true; console.log(`not ok - temp-paths-planted: caught ${caught.join(", ") || "none"}, expected a.mjs, b.ts, c.sh`) }
  // (the root: the OS's directory, or SHEM_GOLEM_TMP when it names an absolute directory there already, refused else)
  const here = mkdtempSync(join(tmpdir(), "shem-golem-temp-root-"))
  try {
    const cases = [
      ["unset: the OS's directory", tempRoot({}, "/base"), "/base"],
      ["empty: the OS's directory", tempRoot({ SHEM_GOLEM_TMP: "" }, "/base"), "/base"],
      ["an absolute directory", tempRoot({ SHEM_GOLEM_TMP: `${here}/` }, "/base"), here],
      ["a relative path refused", tempRootRefusal({ SHEM_GOLEM_TMP: "tmp" })?.includes("not an absolute path"), true],
      ["a missing directory refused", tempRootRefusal({ SHEM_GOLEM_TMP: join(here, "missing") })?.includes("not a directory"), true]
    ]
    const wrong = cases.filter(([, got, want]) => got !== want)
    if (wrong.length === 0) console.log(`ok - temp-root: ${cases.map(([what]) => what).join("; ")}`)
    else { failed = true; console.log(`not ok - temp-root: ${wrong.map(([what, got]) => `${what}: got ${JSON.stringify(got)}`).join("; ")}`) }
  } finally { rmSync(here, { recursive: true, force: true }) }
  process.exit(failed ? 1 : 0)
}

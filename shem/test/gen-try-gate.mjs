// The gen-try gate: fails on a JavaScript `try` with a `catch` or `finally` around a `yield*` in a generator.
//
// In Effect 4, a `yield*` inside `Effect.gen` whose effect fails, dies or is interrupted abandons the generator: the
// fiber never resumes it, so a `finally` around that `yield*` does not run and a `catch` does not catch the failure
// (test/gen-try.ts pins this). Cleanup that must happen belongs in `Effect.ensuring`, `Effect.onExit`,
// `Effect.acquireRelease`, `Effect.catch` or `Effect.matchCause`. A `try` whose `catch` or `finally` is only for
// synchronous throws from the code between the yields may stay, if the line of the `try` (or the line above it)
// carries `// gen-try: <reason>`, a reason a reviewer can read.
//
// Flagged: a `try` statement in a generator function (`function*`, the nearest enclosing function) that has
//   - a `catch` or `finally`, and a `yield*` in its `try` block, or
//   - a `finally`, and a `yield*` in its `catch` block (a failure there skips the `finally` too).
// A `yield*` inside a nested function does not count: that function is not this generator.
//
//   node test/gen-try-gate.mjs [dir-or-file ...]   scans .ts/.mts/.tsx/.js/.mjs files (default: src test); exits 1
//                                                   with one line per site when any is unjustified
import { readFileSync, readdirSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// (TypeScript's parser: the package's own, where it is run, else this one's. A package's own that has no compiler API
// in JavaScript, TypeScript 7's native one (Machines'), is passed over for this one's, and the gate says so, one line,
// naming both versions, ticket 640)
const ts = (() => {
  const load = (from) => {
    try {
      const t = createRequire(from)("typescript")
      return { t, usable: typeof t?.createSourceFile === "function" && t.ScriptKind !== undefined, version: t?.version ?? "of no version" }
    } catch { return undefined }
  }
  const own = load(join(process.cwd(), "package.json"))
  if (own?.usable) return own.t
  const core = load(fileURLToPath(import.meta.url))
  if (core?.usable !== true) throw new Error("gen-try gate: no TypeScript with a compiler API in JavaScript, neither the package's nor core's")
  if (own !== undefined) console.log(`# gen-try gate: this package's TypeScript ${own.version} has no compiler API in JavaScript; core's ${core.version} used`)
  return core.t
})()

const JUSTIFIED = /\/\/\s*gen-try:\s*\S/

const isFunctionLike = (node) =>
  ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) ||
  ts.isConstructorDeclaration(node)

// Whether `node` holds a `yield*` of its own generator (not one inside a nested function).
const hasDelegatingYield = (node) => {
  let found = false
  const visit = (n) => {
    if (found || isFunctionLike(n)) return
    if (ts.isYieldExpression(n) && n.asteriskToken !== undefined) { found = true; return }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

const isGenerator = (fn) => fn !== undefined && fn.asteriskToken !== undefined

/** The unjustified sites in one source text: `{ line, column, why }`, lines and columns from 1. */
export const scanText = (text, fileName = "source.ts") => {
  const kind = /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : /\.m?js$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind)
  const lines = text.split("\n")
  const sites = []
  const visit = (node, fn) => {
    if (isFunctionLike(node)) fn = node
    if (ts.isTryStatement(node) && isGenerator(fn)) {
      const why =
        (node.catchClause !== undefined || node.finallyBlock !== undefined) && hasDelegatingYield(node.tryBlock)
          ? `${[node.catchClause && "catch", node.finallyBlock && "finally"].filter(Boolean).join(" and ")} around a yield*`
          : node.finallyBlock !== undefined && node.catchClause !== undefined && hasDelegatingYield(node.catchClause.block)
            ? "finally after a catch that yields*"
            : undefined
      if (why !== undefined) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
        const justified = JUSTIFIED.test(lines[line] ?? "") || JUSTIFIED.test(lines[line - 1] ?? "")
        if (!justified) sites.push({ line: line + 1, column: character + 1, why })
      }
    }
    ts.forEachChild(node, (child) => visit(child, fn))
  }
  visit(source, undefined)
  return sites
}

const SOURCE = /\.(ts|mts|tsx|js|mjs)$/
const SKIP = new Set(["node_modules", "dist", ".wrangler"])

const filesUnder = (path) => {
  if (!statSync(path).isDirectory()) return SOURCE.test(path) && !path.endsWith(".d.ts") ? [path] : []
  return readdirSync(path).filter((name) => !SKIP.has(name)).sort().flatMap((name) => filesUnder(join(path, name)))
}

/** The unjustified sites under the paths given: `{ file, line, column, why }`. */
export const scanPaths = (paths) =>
  paths.flatMap(filesUnder).flatMap((file) => scanText(readFileSync(file, "utf8"), file).map((site) => ({ file, ...site })))

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const paths = args.length > 0 ? args : ["src", "test"]
  const sites = scanPaths(paths)
  for (const { file, line, column, why } of sites) {
    console.error(`${relative(process.cwd(), file)}:${line}:${column}: ${why} in a generator: an Effect failure or interruption skips it; use Effect.ensuring/onExit/acquireRelease/catch/matchCause, or justify with // gen-try: <reason>`)
  }
  if (sites.length > 0) {
    console.error(`gen-try gate: ${sites.length} unjustified site${sites.length === 1 ? "" : "s"}`)
    process.exit(1)
  }
  console.log(`gen-try gate: ok (${paths.join(", ")})`)
}

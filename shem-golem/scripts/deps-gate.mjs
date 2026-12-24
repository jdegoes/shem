// A run tests the dependencies its commit pins, and no others (the coordinator's ruling after ticket 32's full run 4,
// which deployed @golemcloud/effect-golem 2.0.5 from an uncommitted edit of package.json and package-lock.json while
// HEAD pins 2.0.4). The gate, in test.sh's setup part after its reinstall:
// - deps-gate: this package's package.json and package-lock.json are as HEAD has them (`git diff HEAD`), and every
//   package the lockfile lists under node_modules/ is installed at the lockfile's version (an optional one, such as
//   another platform's binary, may be missing; one installed is checked; a local `file:` package, which the lockfile
//   gives no version, is the reinstall's copy). A refusal names the file, or the package
//   and both versions.
// Mutants (`--mutants`), each in a git repository of its own under ~/.tmp holding this package's two files as HEAD has
// them: `build-rewrites-lock`, a build that rewrites both files to another effect-golem and installs it (as golem
// 1.6.5's `golem build` did, mid-run, moving 2.0.4 to 2.0.5; here 9.9.9, since the lockfile gives 2.0.5, ticket 108), must fail the run after its deploy (`depsAfter`, which golem-server.mjs calls after its
// deploy and at its end); `lock-edited`, the lockfile's effect-golem version edited, uncommitted, must be refused naming
// package-lock.json; `manifest-edited`, package.json's, naming package.json; `installed-other`, an installed package
// at a version the lockfile does not give, naming the package.
//   node scripts/deps-gate.mjs [--mutants]
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const FILES = ["package.json", "package-lock.json"]
const git = (dir, args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })

/** What differs from the commit and the lockfile in `dir`, a package directory in a git work tree. */
export const depsProblems = (dir) => {
  const problems = []
  for (const f of FILES) {
    try { git(dir, ["diff", "--quiet", "HEAD", "--", f]) } catch (e) {
      problems.push(e.status === 1 ? `${f} differs from HEAD (uncommitted dependency change)` : `${f}: git diff failed: ${String(e.stderr ?? e.message).trim()}`)
    }
  }
  const lock = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    // (a local package, `file:` and copied at install, has no version in the lockfile: npm run reinstall copies it)
    if (!path.startsWith("node_modules/") || entry.link || entry.version === undefined) continue
    const pkg = join(dir, path, "package.json")
    if (!existsSync(pkg)) { if (!entry.optional) problems.push(`${path.slice(13)}: not installed (package-lock.json gives ${entry.version})`); continue }
    const installed = JSON.parse(readFileSync(pkg, "utf8")).version
    if (installed !== entry.version) problems.push(`${path.slice(13)}: installed ${installed}, package-lock.json gives ${entry.version}`)
  }
  return problems
}

/** After a step of a run (its deploy, which builds; its end): the run's not ok line if the step left this package's
 *  dependencies other than HEAD's, else undefined. In a copy that is no git work tree (a parallel run's clone) the
 *  source's own setup checked them: said, not checked. */
export const depsAfter = (dir, step) => {
  try { git(dir, ["rev-parse", "--is-inside-work-tree"]) } catch { return { note: `deps-gate after ${step}: ${dir} is not a git work tree (a copy): not checked here` } }
  const problems = depsProblems(dir)
  return problems.length === 0 ? {} : { notOk: `not ok - deps-gate after ${step}: ${problems.join("; ")} (a build that rewrote them? golem 1.6.5's build moved the SDK to 2.0.5)` }
}

const report = (problems) => {
  if (problems.length === 0) { console.log("ok - deps-gate: package.json and package-lock.json as HEAD has them, node_modules at the lockfile's versions"); return true }
  console.log(`not ok - deps-gate: ${problems.join("; ")}`)
  return false
}

const main = process.argv[1] === fileURLToPath(import.meta.url)
if (main && process.argv[2] !== "--mutants") process.exit(report(depsProblems(ROOT)) ? 0 : 1)
if (!main) { /* (imported: depsProblems, depsAfter) */ } else {

// (each mutant in a repository of its own: this package's two files as HEAD has them, and node_modules as the lockfile
// gives it for the packages the mutants touch)
const base = join(homedir(), ".tmp")
mkdirSync(base, { recursive: true })
let failed = !report(depsProblems(ROOT))
const head = Object.fromEntries(FILES.map((f) => [f, git(ROOT, ["show", `HEAD:./${f}`])]))
const SDK = "@golemcloud/effect-golem"
/** The SDK version `build-rewrites-lock`'s build moves to: never the lockfile's (the mutant wrote 2.0.5, which changed
 *  nothing once ticket 108 pinned 2.0.5). */
const REWRITTEN = "9.9.9"
const mutants = {
  "lock-edited": { edit: (d) => { const l = JSON.parse(head["package-lock.json"]); l.packages[`node_modules/${SDK}`].version = "0.0.0-mutant"; writeFileSync(join(d, "package-lock.json"), JSON.stringify(l, null, 2) + "\n") }, names: "package-lock.json differs from HEAD" },
  "manifest-edited": { edit: (d) => { const p = JSON.parse(head["package.json"]); p.dependencies[SDK] = "0.0.0-mutant"; writeFileSync(join(d, "package.json"), JSON.stringify(p, null, 2) + "\n") }, names: "package.json differs from HEAD" },
  // (a build that rewrites both files and installs what they name, as golem 1.6.5's did: caught by depsAfter)
  "build-rewrites-lock": { edit: (d) => { const l = JSON.parse(head["package-lock.json"]); l.packages[""].dependencies[SDK] = REWRITTEN; l.packages[`node_modules/${SDK}`].version = REWRITTEN; writeFileSync(join(d, "package-lock.json"), JSON.stringify(l, null, 2) + "\n"); const p = JSON.parse(head["package.json"]); p.dependencies[SDK] = REWRITTEN; writeFileSync(join(d, "package.json"), JSON.stringify(p, null, 2) + "\n"); writeFileSync(join(d, "node_modules", SDK, "package.json"), JSON.stringify({ name: SDK, version: REWRITTEN })) }, after: "deploy", names: "not ok - deps-gate after deploy: package.json differs from HEAD" },
  "installed-other": { edit: (d) => writeFileSync(join(d, "node_modules", SDK, "package.json"), JSON.stringify({ name: SDK, version: "0.0.0-mutant" })), names: `${SDK}: installed 0.0.0-mutant` }
}
for (const [name, m] of Object.entries(mutants)) {
  const d = mkdtempSync(join(base, "deps-gate-"))
  try {
    for (const f of FILES) writeFileSync(join(d, f), head[f])
    // (only what the lockfile lists that this package has installed: each at its own version, so the copy is clean)
    const lock = JSON.parse(head["package-lock.json"])
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!path.startsWith("node_modules/") || entry.link || entry.optional || entry.version === undefined) continue
      mkdirSync(join(d, path), { recursive: true })
      writeFileSync(join(d, path, "package.json"), JSON.stringify({ name: path.slice(13), version: entry.version }))
    }
    git(d, ["init", "-q"]); git(d, ["add", ...FILES]); git(d, ["-c", "user.name=gate", "-c", "user.email=gate@localhost", "commit", "-q", "-m", "base"])
    const clean = depsProblems(d)
    if (clean.length > 0) { console.log(`not ok - deps-gate mutant ${name}: its unmutated copy is refused: ${clean.join("; ")}`); failed = true; continue }
    m.edit(d)
    const said = m.after ? [depsAfter(d, m.after).notOk ?? ""] : depsProblems(d)
    if (said.some((p) => p.startsWith(m.names))) console.log(`ok - deps-gate mutant ${name} caught: ${said.join("; ")}`)
    else { console.log(`not ok - deps-gate mutant ${name} not caught (said: ${said.join("; ") || "nothing"})`); failed = true }
  } finally { rmSync(d, { recursive: true, force: true }) }
}
// (golem-server.mjs checks after its deploy and at its run's end: read in its source, its limit a text check)
const server = readFileSync(join(ROOT, "scripts", "golem-server.mjs"), "utf8")
for (const step of ["deploy", "end"]) {
  if (server.includes(`depsAfter(D, "${step}")`)) console.log(`ok - deps-gate: golem-server.mjs checks after its ${step}`)
  else { console.log(`not ok - deps-gate: golem-server.mjs does not call depsAfter(D, "${step}")`); failed = true }
}
process.exit(failed ? 1 : 0)
}

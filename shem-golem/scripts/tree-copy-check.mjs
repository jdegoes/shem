// Ticket 32's R10, standing: a deploy check builds its revisions in a copy of the package (scripts/tree-copy.mjs) and
// never writes the tree under test, whose write voids the run.
//   node scripts/tree-copy-check.mjs --mutants      the guard's own checks (test.sh's setup):
//     control              a fake deploy that writes golem.yaml and src/deploys-version.ts in its copy leaves the
//                          fixture package byte for byte and mtime for mtime as it was, and its copy has the writes
//     deploy-writes-tree   the same fake writing the fixture itself: the guard names the files it wrote
//     node-modules-linked  a write into a copy's node_modules leaves the fixture as it was; with node_modules linked
//                          (SHEM_TREE_COPY_MUTANT), it is named (ticket 504)
//     npm-marker           scripts/build-markers.mjs's npmMarkerOf gives the marker Golem wrote, for the Golem the
//                          repository declares; mutant hashes-swapped is told apart (ticket 504)
//     static               deploys.mjs, cli-deploy.mjs and deploy-check.mjs take their folder from treeCopy(); a copy
//                          of one with its folder the tree's (the old `new URL("..", import.meta.url)`, or no chdir)
//                          is refused, by name
//   node scripts/tree-copy-check.mjs --snap <file>  the tree's source files' digests and mtimes, written to <file>, once
//                                                   Golem's managed files are deleted from the package (ticket 318)
//   node scripts/tree-copy-check.mjs --same <file>  fails, naming each, if a file changed since --snap (test.sh, after
//                                                   the deploy parts)
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure.
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { codeDir, treeCopy, treeDir } from "./tree-copy.mjs"
import { deleteManaged } from "./scratch-app.mjs"
import { NPM_MARKER_GOLEM, NPM_MARKER_RECORDED, npmMarkerOf } from "./build-markers.mjs"
import { GOLEM_VERSION } from "./env.mjs"

/** Every file under `dir` (code/ by default: the package and every sibling, since a copy reaches its siblings through
 *  links, scripts/tree-copy.mjs), each with what says whether it changed: a source file its digest and mtime; a build
 *  output (anything under node_modules, dist or golem-temp, and *.tsbuildinfo) its size and mtime, no digest, so the
 *  walk over the node_modules trees stays a stat each; a symlink its target. Not walked: .git, a throwaway server's
 *  ports file (golem-server.mjs's, written by each part's server), and the tree under test's own golem-temp/, where
 *  test.sh keeps the run's state (scripts/run-agents.mjs's agents-before.json, `npm run cards`' bundle) by design. */
export const snapOf = (dir = codeDir) => {
  const out = {}
  const own = join(treeDir, "golem-temp")
  const walk = (d, built) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git" || /^golem-server-ports.*\.yaml$/.test(e.name)) continue
      const p = join(d, e.name)
      if (p === own.replace(/\/+$/, "")) continue
      if (e.isSymbolicLink()) { out[relative(dir, p)] = `link ${readlinkSync(p)}`; continue }
      if (e.isDirectory()) walk(p, built || ["node_modules", "dist", "golem-temp"].includes(e.name))
      else if (e.isFile()) {
        const st = statSync(p)
        out[relative(dir, p)] = built || e.name.endsWith(".tsbuildinfo") ? `size ${st.size} ${st.mtimeMs}` : `${createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16)} ${st.mtimeMs}`
      }
    }
  }
  walk(dir, false)
  return out
}
/** The files that differ between two snaps (changed, added or gone). */
export const changedIn = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]).sort()
/** Whether a deploy script's source takes its folder from treeCopy(): why not, or undefined. */
export const staticWhy = (name, text) =>
  !/const dir = treeCopy\(\)|process\.chdir\(treeCopy\(\)\)/.test(text) ? `${name} does not take its folder from treeCopy()`
    : /new URL\("\.\.", import\.meta\.url\)\.pathname|join\(dirname\(fileURLToPath\(import\.meta\.url\)\), "\.\."\)\s*\n/.test(text.replace(/const bin = [^\n]*\n/, "")) ? `${name} still names the tree's folder` : undefined

let failed = false
const check = (name, f) => { try { f(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) } }
const [mode, file] = process.argv.slice(2)
const [, , name = "the part"] = process.argv.slice(2)
// (--snap first deletes Golem's managed files, git-ignored, from the package, so a part is judged as in a fresh tree
// every time: a deploy that runs Golem's check here writes them again, and --same names them; ticket 318, s303d)
if (mode === "--snap") { const gone = deleteManaged(); if (gone.length > 0) console.log(`# tree-copy-check: Golem's managed files deleted first: ${gone.join(", ")}`); const t0 = Date.now(), snap = snapOf(); writeFileSync(file, JSON.stringify(snap)); console.log(`# tree-copy-check: ${Object.keys(snap).length} entries of code/ in ${Date.now() - t0} ms`) }
else if (mode === "--same") check(`tree-unwritten: ${name} wrote nothing to code/ (the package and its siblings; ticket 32's R10)`, () => {
  const t0 = Date.now(), now = snapOf()
  console.log(`# tree-copy-check: ${Object.keys(now).length} entries of code/ in ${Date.now() - t0} ms`)
  const changed = changedIn(JSON.parse(readFileSync(file, "utf8")), now)
  if (changed.length > 0) throw new Error(`the tree changed while they ran: ${changed.slice(0, 20).join(", ")}${changed.length > 20 ? ` and ${changed.length - 20} more` : ""}`)
})
else if (mode === "--mutants") {
  const fixtureCode = mkdtempSync(join(tmpdir(), "tree-copy-fixture-")), fixture = join(fixtureCode, "pkg"), sib = join(fixtureCode, "sib")
  try {
    mkdirSync(fixture); mkdirSync(join(fixture, "src")); mkdirSync(join(fixture, "node_modules"))
    mkdirSync(join(sib, "dist"), { recursive: true }); mkdirSync(join(sib, "node_modules", ".cache"), { recursive: true }); mkdirSync(join(sib, "src"))
    writeFileSync(join(sib, "src", "a.ts"), "export const a = 1\n"); writeFileSync(join(sib, "dist", "a.js"), "export const a = 1\n")
    writeFileSync(join(fixture, "golem.yaml"), "app: x\nagents:\n  a: {}\n"); writeFileSync(join(fixture, "src", "deploys-version.ts"), 'export const DEPLOYS_VERSION = "v1"\n')
    // (a fake deploy: the version file and golem.yaml rewritten, as deploys.mjs and cli-deploy.mjs rewrite them)
    const fake = (dir) => { writeFileSync(join(dir, "src", "deploys-version.ts"), 'export const DEPLOYS_VERSION = "v2"\n'); writeFileSync(join(dir, "golem.yaml"), "app: x\nagents:\n  b: {}\n") }
    check("tree-copy control: a deploy writing its copy leaves the tree as it was", () => {
      const before = snapOf(fixtureCode), copy = treeCopy(fixture, fixtureCode)
      fake(copy)
      const changed = changedIn(before, snapOf(fixtureCode))
      if (changed.length > 0) throw new Error(`the tree changed: ${changed.join(", ")}`)
      if (!readFileSync(join(copy, "src", "deploys-version.ts"), "utf8").includes("v2")) throw new Error("the copy does not hold the write")
    })
    check("tree-copy mutant deploy-writes-tree: a deploy writing the tree is caught, by file", () => {
      const before = snapOf(fixtureCode)
      fake(fixture)
      const changed = changedIn(before, snapOf(fixtureCode))
      if (changed.join(",") !== "pkg/golem.yaml,pkg/src/deploys-version.ts") throw new Error(`the guard named ${JSON.stringify(changed)}, not pkg/golem.yaml and pkg/src/deploys-version.ts`)
    })
    check("tree-copy: a copy's siblings resolve as the tree's (`../sib` from the copy is the sibling)", () => {
      const copy = treeCopy(fixture, fixtureCode)
      if (readFileSync(join(copy, "..", "sib", "src", "a.ts"), "utf8") !== "export const a = 1\n") throw new Error("../sib/src/a.ts not read through the copy")
    })
    check("tree-copy mutant write-through-sibling: a build output written through a sibling's link is caught, by file", () => {
      const before = snapOf(fixtureCode), copy = treeCopy(fixture, fixtureCode)
      writeFileSync(join(copy, "..", "sib", "dist", "b.js"), "x\n"); writeFileSync(join(copy, "..", "sib", "node_modules", ".cache", "c"), "x\n")
      const changed = changedIn(before, snapOf(fixtureCode))
      if (changed.join(",") !== "sib/dist/b.js,sib/node_modules/.cache/c") throw new Error(`the guard named ${JSON.stringify(changed)}, not sib/dist/b.js and sib/node_modules/.cache/c`)
    })
    // (ticket 504: the copy's node_modules is its own, so an install or a build cache writing there never reaches the
    // tree; `node-modules-linked`, the link of before, is caught by file)
    for (const [label, mutant, want] of [["tree-copy: a write into the copy's node_modules leaves the tree as it was", undefined, ""], ["tree-copy mutant node-modules-linked: a write through the copy's linked node_modules is caught, by file", "node-modules-linked", "pkg/node_modules/.package-lock.json"]]) check(label, () => {
      const before = snapOf(fixtureCode), was = process.env.SHEM_TREE_COPY_MUTANT
      if (mutant === undefined) delete process.env.SHEM_TREE_COPY_MUTANT; else process.env.SHEM_TREE_COPY_MUTANT = mutant
      let copy
      try { copy = treeCopy(fixture, fixtureCode) } finally { if (was === undefined) delete process.env.SHEM_TREE_COPY_MUTANT; else process.env.SHEM_TREE_COPY_MUTANT = was }
      writeFileSync(join(copy, "node_modules", ".package-lock.json"), "{}\n")
      const changed = changedIn(before, snapOf(fixtureCode)).join(",")
      if (changed !== want) throw new Error(`the guard named ${JSON.stringify(changed)}, not ${JSON.stringify(want)}`)
    })
    // (Golem's npm-install marker, scripts/build-markers.mjs: npmMarkerOf must give the marker Golem wrote, name and
    // hash, and the repository must declare the Golem it was read from; otherwise the marker that keeps Golem's build
    // from installing in the package is not Golem's, and this fails loudly rather than the deploy part later)
    check("npm-marker: npmMarkerOf gives the npm-install marker Golem wrote, for the Golem the repository declares", () => {
      if (GOLEM_VERSION !== NPM_MARKER_GOLEM) throw new Error(`the marker was read from Golem ${NPM_MARKER_GOLEM}, the repository declares ${GOLEM_VERSION}: read a marker the new Golem writes (golem-temp/task-results/ after a golem build) into NPM_MARKER_RECORDED, and check its scheme in Golem's source`)
      const r = NPM_MARKER_RECORDED, got = npmMarkerOf(r.packageJsonHash, r.packageLockHash)
      if (got.name !== r.name || JSON.stringify(got.marker) !== JSON.stringify(r.marker)) throw new Error(`npmMarkerOf gave ${got.name} ${JSON.stringify(got.marker)}, Golem wrote ${r.name} ${JSON.stringify(r.marker)}`)
    })
    check("npm-marker mutant hashes-swapped: the two files' hashes swapped give a marker Golem did not write", () => {
      const r = NPM_MARKER_RECORDED, got = npmMarkerOf(r.packageLockHash, r.packageJsonHash)
      if (got.marker.hashHex === r.marker.hashHex) throw new Error("not told apart")
    })
    // (the real package: a fresh copy's `npm run cards`, the shortest command that crosses to a sibling, exits 0; the
    // flat copy of before, `copy-no-siblings`, does not, as window8's CLI-D and deploys checks did not)
    for (const [label, env, want] of [["tree-copy: a fresh copy of this package runs npm run cards", {}, 0], ["tree-copy mutant copy-no-siblings: the flat copy's npm run cards fails", { SHEM_TREE_COPY_MUTANT: "copy-no-siblings" }, "nonzero"]]) check(label, () => {
      const r = spawnSync(process.execPath, ["-e", `import("${new URL("./tree-copy.mjs", import.meta.url).href}").then(({ treeCopy }) => { const d = treeCopy(); const c = require("node:child_process").spawnSync("npm", ["run", "cards", "--silent"], { cwd: d, encoding: "utf8" }); process.stdout.write(String(c.status) + "\\n" + (c.stderr || "").slice(-300)); process.exit(0) })`], { encoding: "utf8", env: { ...process.env, ...env } })
      const status = Number(r.stdout.split("\n")[0])
      if (want === 0 ? status !== 0 : status === 0) throw new Error(`npm run cards in the copy exited ${status}: ${r.stdout.split("\n").slice(1).join(" ").slice(0, 300)} ${r.stderr.slice(-200)}`)
    })
    for (const name of ["deploys.mjs", "cli-deploy.mjs", "deploy-check.mjs", "watch-moved.mjs"]) {
      const text = readFileSync(new URL(`./${name}`, import.meta.url), "utf8")
      check(`tree-copy static: ${name} builds in a copy`, () => { const why = staticWhy(name, text); if (why) throw new Error(why) })
      const old = name === "deploys.mjs" ? 'const dir = new URL("..", import.meta.url).pathname' : 'const dir = join(dirname(fileURLToPath(import.meta.url)), "..")'
      const mutant = name === "deploy-check.mjs" || name === "watch-moved.mjs" ? text.replace("process.chdir(treeCopy())", "") : text.replace("const dir = treeCopy()", old)
      check(`tree-copy static mutant: ${name} with its folder the tree's is refused`, () => { if (mutant === text) throw new Error("the mutant changed nothing"); if (staticWhy(name, mutant) === undefined) throw new Error("not refused") })
    }
  } finally { rmSync(fixtureCode, { recursive: true, force: true }) }
} else { console.log("usage: tree-copy-check.mjs --mutants | --snap <file> | --same <file>"); process.exit(2) }
process.exit(failed ? 1 : 0)

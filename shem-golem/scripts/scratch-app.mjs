// A run's deploys go from a scratch copy of this app, outside code/ (ticket 318, the coordinator's ruling): Golem
// 1.6.5's `golem deploy` (and `golem build` without `--skip-check`) applies its check, which writes its managed files
// (AGENTS.md, .agents/skills, the .claude link) into the folder it runs in (ticket 108), so a part that deployed in
// this package wrote the tree, and only in a tree that lacked them (s303d): its verdict depended on the tree's history.
// scripts/golem-server.mjs gives its run a folder for the copies (SCRATCH_ENV, in the run's own directory, deleted
// with it); scripts/deploy.mjs, which every part's deploy goes through, then deploys from a copy (scripts/tree-copy.mjs's
// treeCopy, made from this package as it is at that moment: a check's golem.yaml edits and the ports fragment
// included; removed when the deploy exits) whenever it runs in this package. scripts/deploy-place-gate.mjs refuses any
// script that deploys here otherwise, and tree-copy-check's --snap deletes the managed files first (`deleteManaged`),
// so every run is a fresh tree's.
import { spawnSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { join } from "node:path"
import { treeCopy, treeDir } from "./tree-copy.mjs"
import { rewrite } from "./build-markers.mjs"

/** The run's folder for its deploys' copies, set by scripts/golem-server.mjs. */
export const SCRATCH_ENV = "SHEM_GOLEM_SCRATCH_APP"
/** Golem's managed files, git-ignored (.gitignore). */
export const MANAGED = ["AGENTS.md", ".agents", ".claude"]
const PACKAGE = treeDir.replace(/\/+$/, "")

/** Whether `dir` is in a git work tree: the tree under test, never a copy (each made in a temp folder, no git). */
const inTree = (dir) => spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, encoding: "utf8" }).stdout?.trim() === "true"
/** The folder a deploy run in `cwd` deploys from: a fresh copy of this package when the run has a scratch folder and
 *  `cwd` is this package, in a git work tree or not (a mutant's private copy, core's runOnCopy, has no .git, and its
 *  run is judged by its own tree: deployed in place, Golem's check wrote its managed files there, and tree-unwritten
 *  named them, ticket 493), else `cwd` itself (a user's `npm run deploy`, or a copy already: a deploy check's,
 *  scripts/tree-copy.mjs). A parallel run's clone, this package for its scripts, deploys from a copy too. */
export const deployPlace = (cwd, env = process.env) => {
  if (env[SCRATCH_ENV] === undefined || realpathSync(cwd) !== realpathSync(PACKAGE)) return cwd
  mkdirSync(env[SCRATCH_ENV], { recursive: true })
  const copy = treeCopy(PACKAGE, undefined, env[SCRATCH_ENV])
  // (the package's build made current for the copy's path, so its deploy builds nothing again: Golem's build markers
  // name absolute paths, scripts/build-markers.mjs, as scripts/parallel.mjs does for its clones)
  for (const l of rewrite(PACKAGE, copy.replace(/\/+$/, ""))) console.log(`# deploy: a build marker left as it was (${l}): the copy's deploy builds that step again`)
  return copy
}

/** The files Golem's check rewrites (package.json, package-lock.json) that a deploy left different in `copy` from this
 *  package: ticket 108's SDK move, which scripts/deploy.mjs fails on. */
export const driftIn = (copy) => ["package.json", "package-lock.json"].filter((f) => !existsSync(join(copy, f)) || readFileSync(join(copy, f), "utf8") !== readFileSync(join(PACKAGE, f), "utf8"))

/** Golem's managed files deleted from `dir` (this package by default): the ones that were there. Only a path git
 *  ignores and tracks nothing under is deleted; any other is refused (thrown), never deleted. */
export const deleteManaged = (dir = PACKAGE) => MANAGED.filter((m) => {
  try { lstatSync(join(dir, m)) } catch { return false }
  // (outside a git work tree, a copy's or a parallel run's clone, nothing is tracked: Golem's names are its own)
  const ignored = !inTree(dir) || spawnSync("git", ["check-ignore", "-q", m], { cwd: dir }).status === 0
  const tracked = inTree(dir) && spawnSync("git", ["ls-files", "--", m], { cwd: dir, encoding: "utf8" }).stdout?.trim() !== ""
  if (!ignored || tracked) throw new Error(`${join(dir, m)}: not git-ignored, or tracked: Golem's managed files are not deleted there`)
  rmSync(join(dir, m), { recursive: true, force: true })
  return true
})

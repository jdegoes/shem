// A copy of this package for a deploy check to build its revisions in (ticket 32's R10): scripts/deploys.mjs,
// scripts/cli-deploy.mjs, scripts/deploy-check.mjs and scripts/watch-moved.mjs write golem.yaml, src/deploys-version.ts
// and the cards for each revision they deploy, and a write to the tree under test voids the run (its fingerprint,
// scripts/run-fingerprint.mjs, and the mtime watcher). So each makes a copy at its part's start, from the tree as it
// is then, and writes only that: every entry of the package cloned (`cp -c`, APFS clones, cheap), node_modules too
// (ticket 504: a link there let anything writing the copy's node_modules, an install or a build's cache, write the
// tree's; its clone measured 1.8 to 3.6 s and about 9 MB of disk for shem-golem's 198 MB, 8851 files). The copy is
// removed at exit.
// The package reaches its siblings by relative path (`../shem`, `../shem-cloudflare/node_modules/.bin/esbuild` for
// `npm run cards`), so the copy is `<root>/<package>`, every other entry of code/ a symlink in `<root>` beside it, and
// each `../` resolves as it does in the tree (window8: a flat copy in the temp folder had no `../shem-cloudflare`, and
// every revision's `npm run cards` exited 127). A sibling is the real tree, read through its link: a write through
// one is a write to the tree, and the snapshot each part is judged by (scripts/tree-copy-check.mjs --snap/--same,
// scripts/per-part.mjs) covers all of code/, so it is caught by name (mutant `write-through-sibling`).
// Mutants (scripts/tree-copy-check.mjs --mutants): `deploy-writes-tree`, a deploy writing the tree, caught;
// `node-modules-linked` (SHEM_TREE_COPY_MUTANT), node_modules linked again: a write into the copy's reaches the tree;
// `copy-no-siblings` (SHEM_TREE_COPY_MUTANT), the flat copy again: a fresh copy's `npm run cards` must exit 0, and
// does not.
//   import { treeCopy } from "./tree-copy.mjs"; const dir = treeCopy()   (the copy's path, with a trailing /)
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** The package's own folder (the tree under test). */
export const treeDir = join(fileURLToPath(new URL("..", import.meta.url)))
/** The folder of the package and its siblings (code/). */
export const codeDir = dirname(treeDir.replace(/\/+$/, ""))
/** A fresh copy of the package (`from`), as `<root>/<its name>`, each other entry of `code` (its siblings' folder)
 *  linked in `<root>`, made in `under` (SHEM_GOLEM_COPY_ROOT, else the temp folder; a run's deploy, its scratch folder,
 *  scripts/scratch-app.mjs); removed at exit. Its path, ending in `/`. Throws, naming the entry, if a copy fails. */
export const treeCopy = (from = treeDir, code = dirname(from.replace(/\/+$/, "")), under = process.env.SHEM_GOLEM_COPY_ROOT ?? tmpdir()) => {
  const root = mkdtempSync(join(under, "shem-golem-copy-"))
  process.on("exit", () => { try { rmSync(root, { recursive: true, force: true }) } catch { /* said by nothing: a temp dir */ } })
  const name = basename(from.replace(/\/+$/, ""))
  const to = join(root, name)
  mkdirSync(to)
  for (const e of readdirSync(from)) {
    if (e === "node_modules" && process.env.SHEM_TREE_COPY_MUTANT === "node-modules-linked") { symlinkSync(join(from, e), join(to, e)); continue }
    const r = spawnSync("cp", ["-cRp", join(from, e), join(to, e)], { encoding: "utf8" })
    if (r.status !== 0) throw new Error(`the copy of ${join(from, e)} into ${to}: ${r.stderr || r.error}`)
  }
  if (process.env.SHEM_TREE_COPY_MUTANT !== "copy-no-siblings")
    for (const s of readdirSync(code)) if (s !== name) symlinkSync(join(code, s), join(root, s))
  return `${to}/`
}

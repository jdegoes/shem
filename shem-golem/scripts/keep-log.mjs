// SHEM_GOLEM_KEEP_LOG's rule (ticket 403, decision 1034): the value is a file path, absolute, whose parent folder
// exists and, resolved (symlinks and `..`), lies outside the repository's real git top level; it names no existing
// directory. Anything else is refused by golem-server.mjs before its server starts, quoting the value: `1` made a
// 183 MB file `code/shem-golem/1` in f146o's tree, and its landing held on the tree changed.
//   import { keepLogRefusal } from "./keep-log.mjs"
import { spawnSync } from "node:child_process"
import { existsSync, realpathSync, statSync } from "node:fs"
import { dirname, extname, isAbsolute, resolve, sep, basename } from "node:path"
import { fileURLToPath } from "node:url"

/** The real git top level of this script's own checkout (symlinks resolved). Outside a checkout (a mutant's private
 *  copy, core's runOnCopy: `<copy>/code/shem-golem`, no .git), the folder that holds its `code/`: there git's refusal
 *  threw, and every live mutant run with SHEM_GOLEM_KEEP_LOG ended in a second (ticket 481's first chunk). */
export const repoTop = () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const r = spawnSync("git", ["-C", here, "rev-parse", "--show-toplevel"], { encoding: "utf8" })
  return realpathSync(r.status === 0 ? r.stdout.trim() : resolve(here, "..", "..", ".."))
}

/** Why `value` may not be SHEM_GOLEM_KEEP_LOG, or undefined if it may. `top` is the repository's real top level. */
export const keepLogRefusal = (value, top = repoTop()) => {
  const q = JSON.stringify(value)
  if (typeof value !== "string" || value === "") return `SHEM_GOLEM_KEEP_LOG=${q}: not a path`
  if (!isAbsolute(value)) return `SHEM_GOLEM_KEEP_LOG=${q}: not an absolute path (it must be a file outside the repository)`
  const parent = dirname(resolve(value))
  if (!existsSync(parent)) return `SHEM_GOLEM_KEEP_LOG=${q}: its folder ${JSON.stringify(parent)} does not exist (it is not made)`
  if (!statSync(parent).isDirectory()) return `SHEM_GOLEM_KEEP_LOG=${q}: ${JSON.stringify(parent)} is not a folder`
  const realParent = realpathSync(parent)
  const realTop = realpathSync(top)
  if (realParent === realTop || realParent.startsWith(realTop + sep)) return `SHEM_GOLEM_KEEP_LOG=${q}: inside the repository (${JSON.stringify(realParent)} is under ${JSON.stringify(realTop)})`
  const target = resolve(realParent, basename(value))
  if (existsSync(target) && statSync(target).isDirectory()) return `SHEM_GOLEM_KEEP_LOG=${q}: names a directory (it must be a file)`
  // (an existing file that is a symlink is written through: where it leads is judged too)
  if (existsSync(target)) {
    const real = realpathSync(target)
    if (real.startsWith(realTop + sep)) return `SHEM_GOLEM_KEEP_LOG=${q}: leads inside the repository (${JSON.stringify(real)})`
  }
  return undefined
}

/** The kept log of `part` in a run of server parts (per-part.mjs, ticket 466): with several, the part's name goes
 *  before the file's extension (`golem-server.log`: `golem-server-shared.log`), so each part's server keeps its own;
 *  one path for all had each part's copy written over the last's, losing the shared part's hang in ticket 289's run.
 *  A run of one server part keeps `value` as given. */
export const keepLogOfPart = (value, part, many) => {
  if (!many) return value
  const ext = extname(value)
  return `${value.slice(0, value.length - ext.length)}-${part}${ext}`
}

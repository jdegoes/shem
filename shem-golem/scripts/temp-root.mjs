// Ticket 436: where the harness keeps its directories. One root for every one of them: the version's `golem` link
// (golem-version.mjs, `shem-golem-bin-<version>`), each throwaway server's data and log (golem-server.mjs,
// `shem-golem-server-*`), the failed runs' evidence (`shem-golem-failed/`), the parallel run's folder and its kept
// artifacts (parallel.mjs, `shem-golem-parallel-*`, `shem-golem-artifacts-<version>`), and the stand-ins of the lock and
// keep-log checks. It is the OS's temporary directory (os.tmpdir(): TMPDIR, else /tmp on Linux), or SHEM_GOLEM_TMP
// when set, an absolute directory there already. It was a fixed macOS path, which on Linux failed with EACCES.
// (No path under the root is a Unix socket's: the servers listen on TCP ports, so a long root, as macOS's
// /var/folders/..., meets no socket path limit; checked on a server's data directory, the ticket's Log.)
//   node scripts/temp-root.mjs      (prints the root)
import { existsSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** The variable that overrides the root. */
export const TEMP_ENV = "SHEM_GOLEM_TMP"

/** Why `env`'s SHEM_GOLEM_TMP cannot be the root, or undefined (unset or empty: the OS's directory is used). */
export const tempRootRefusal = (env = process.env) => {
  const v = env[TEMP_ENV]
  if (v === undefined || v === "") return undefined
  if (!isAbsolute(v)) return `${TEMP_ENV}=${JSON.stringify(v)} is not an absolute path`
  if (!existsSync(v) || !statSync(v).isDirectory()) return `${TEMP_ENV}=${JSON.stringify(v)} is not a directory there already`
  return undefined
}

/** The harness's root: SHEM_GOLEM_TMP when set, else `base` (os.tmpdir()); refused with an Error when the override is
 *  not an absolute directory. No trailing slash, so `${root}/${prefix}` checks hold. */
export const tempRoot = (env = process.env, base = tmpdir()) => {
  const why = tempRootRefusal(env)
  if (why !== undefined) throw new Error(`${why} (shem-golem's README, Test: where the harness keeps its directories)`)
  return resolve(env[TEMP_ENV] || base)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(tempRoot())

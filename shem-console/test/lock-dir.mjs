// The console's test lock (ticket 446): one folder for the whole machine, under the OS's temporary directory, so a
// suite run and a repeat batch started from any worktree of the repository queue behind each other. A lock in the
// package's own folder held only within one worktree: batches beside a run elsewhere never waited, and loaded the
// machine past its tiers' timeouts. $SHEM_CONSOLE_LOCK_DIR overrides it, so a test's nested runs lock apart.
import { mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** The folder whose lock the runner takes: the same for every worktree (decision 1169's law: the result never
 *  depends on `_packageDir`), unless the environment names another. */
export const lockDirFor = (_packageDir, env = process.env, base = tmpdir()) =>
  env.SHEM_CONSOLE_LOCK_DIR || join(base, "shem-console-test-lock")

/** `lockDirFor`'s folder, made if absent. */
export const lockDir = (packageDir, env = process.env, base = tmpdir()) => {
  const dir = lockDirFor(packageDir, env, base)
  mkdirSync(dir, { recursive: true })
  return dir
}

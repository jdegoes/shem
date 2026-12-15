// Delete a test's folder whatever it left there. A test that stops between making a folder read-only and making it
// writable again (properties/workspace's read-only shapes do this on purpose) leaves a folder nothing can be deleted
// from: `rmSync` then throws ENOTEMPTY or EACCES. `remove` gives every folder under `path` its owner's write
// permission back, deletes the lot, and says which folders it had to unlock, so the caller can report that as the
// test's failure rather than crash. It never throws: what still cannot be deleted is returned as `error`.

import { chmodSync, lstatSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"

/** Delete `path`; `{ locked }` names the folders that had lost their owner's write or search permission. */
export const remove = (path) => {
  try { rmSync(path, { recursive: true, force: true }); return { locked: [] } }
  catch { /* (unlock and try again, below) */ }
  const locked = []
  const unlock = (p) => {
    let st
    try { st = lstatSync(p) } catch { return }
    if (!st.isDirectory()) return
    if ((st.mode & 0o700) !== 0o700) { locked.push(p); try { chmodSync(p, st.mode | 0o700) } catch { return } }
    let names = []
    try { names = readdirSync(p) } catch { return }
    for (const n of names) unlock(join(p, n))
  }
  unlock(path)
  try { rmSync(path, { recursive: true, force: true }); return { locked } }
  catch (e) { return { locked, error: `${e.code ?? e.message}` } }
}

// The agents' keys in one of a Golem server's oplog databases (scripts/run-agents.mjs reads each with this; its check,
// scripts/oplog-read-check.mjs). `readKeys(kv, f)` returns `{ keys }` (the agents' full ids it holds), `{ gone: true }`
// (deleted meanwhile), or `{ error }` (it could not be read: a failure of the look, never an empty answer).
//
// A database is read read-only. One in WAL mode that the server has closed has no -wal or -shm file, which a read-only
// connection cannot make (SQLITE_CANTOPEN, 14): with no -wal file, everything is in the database itself, so it is read
// as immutable, and that read decides. A database Golem has just made, in WAL mode with no table committed yet, holds
// no agent: read-only it fails with 14, as immutable with "no such table: index_storage" (seen in a combined run's
// sweep, 2026-12-15, beside a running test; an earlier one, 2026-12-14, said "no such table" both ways). But a -wal
// file that appears while it is read as immutable may hold what the read did not see: then it is read read-only again,
// which now can.
// (`.timeout`: a database Golem is writing that moment is waited for, SQLite's busy timeout, up to 10 s; without it a
// read-only look failed at once with "database is locked", seen once in a parallel run's sweep, 2026-12-14, on a
// database whose table was not yet committed)
// (an agent's entries, or its presence marker: `durable-worker-oplog` in the primary, `durable-worker-c<n>-oplog` and
// `durable-worker-b<n>-oplog` in the archives, each with its `-present` twin)
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

const QUERY = "select distinct key from index_storage where namespace glob 'durable-worker-oplog' or namespace glob 'durable-worker-oplog-present' or namespace glob 'durable-worker-[cb][0-9]*-oplog' or namespace glob 'durable-worker-[cb][0-9]*-oplog-present'"
const first = (e) => String(e.stderr ?? e.message).split("\n")[0]
const NO_TABLE = /no such table: index_storage/

export const readKeys = (kv, f) => {
  const path = join(kv, f)
  const read = (how) => execFileSync("sqlite3", ["-cmd", ".timeout 10000", `file:${path}?${how}`, QUERY], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 })
  const keys = (out) => ({ keys: out.split("\n").filter(Boolean) })
  let ro
  try { return keys(read("mode=ro")) } catch (e) { ro = first(e) }
  if (!existsSync(path)) return { gone: true }
  if (existsSync(`${path}-wal`)) return { error: ro }
  let imm
  try { return keys(read("immutable=1")) } catch (e) { imm = first(e) }
  if (!existsSync(path)) return { gone: true }
  if (existsSync(`${path}-wal`)) {
    // (a -wal file made meanwhile: read-only can read it now)
    try { return keys(read("mode=ro")) } catch (e) { return existsSync(path) ? { error: `${ro}; as immutable: ${imm}; read-only again, a -wal file there now: ${first(e)}` } : { gone: true } }
  }
  // (no -wal file before or after: the immutable read saw all there is, and no table holds no agent)
  if (NO_TABLE.test(imm)) return { keys: [] }
  return { error: `${ro}; as immutable: ${imm}` }
}

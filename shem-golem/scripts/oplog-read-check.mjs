// The check of scripts/oplog-read.mjs, the sweep's reader of oplog databases, on databases made here (no server: test.sh's
// setup part runs it). Each case is made as Golem leaves one:
//   oplog-read-fresh     a database Golem has just made: WAL mode, no table committed yet, closed, so no -wal file.
//                        Read-only, sqlite3 fails with SQLITE_CANTOPEN (14), as immutable with "no such table"; it holds
//                        no agent, and the look must say so, not fail (a combined run's sweep failed on one, 2026-12-15)
//   oplog-read-agents    a closed WAL database with agents' entries and a presence marker: their keys, and only theirs
//   oplog-read-garbage   a file that is no database: an error, never an empty answer
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readKeys } from "./oplog-read.mjs"

const dir = mkdtempSync(join(tmpdir(), "shem-oplog-read-"))
let failed = 0
const check = (name, ok, why) => { if (ok) console.log(`ok - ${name}`); else { failed++; console.log(`not ok - ${name}: ${why}`) } }
const sql = (f, q) => execFileSync("sqlite3", [join(dir, f), q], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
try {
  // (a fresh one: WAL mode set, nothing else; sqlite3 removes its -wal and -shm files as it closes)
  const fresh = `durable-oplog-${"a".repeat(64)}.db`
  sql(fresh, "pragma journal_mode=wal;")
  let ro = ""
  try { execFileSync("sqlite3", [`file:${join(dir, fresh)}?mode=ro`, "select key from index_storage"], { stdio: ["ignore", "pipe", "pipe"] }) } catch (e) { ro = String(e.stderr) }
  const r1 = readKeys(dir, fresh)
  check("oplog-read-fresh: a database just made, its read-only open failing with code 14, holds no agent",
    /\(14\)/.test(ro) && r1.error === undefined && r1.keys?.length === 0,
    `read-only said ${JSON.stringify(ro.trim())}; the reader said ${JSON.stringify(r1)}`)

  const full = `durable-oplog-${"b".repeat(64)}.db`
  sql(full, "pragma journal_mode=wal; create table index_storage (namespace text, key text, value blob); insert into index_storage values ('durable-worker-oplog', 'c1:A(\"x\")', x'00'), ('durable-worker-oplog-present', 'c1:B(\"y\")', x'00'), ('other', 'c1:C(\"z\")', x'00');")
  const r2 = readKeys(dir, full)
  check("oplog-read-agents: a closed database's agents, entries and presence markers, and only theirs",
    r2.error === undefined && JSON.stringify([...r2.keys].sort()) === JSON.stringify(['c1:A("x")', 'c1:B("y")']), `the reader said ${JSON.stringify(r2)}`)

  const junk = `durable-oplog-${"c".repeat(64)}.db`
  writeFileSync(join(dir, junk), "not a database, and long enough to have a header of sorts".repeat(100))
  const r3 = readKeys(dir, junk)
  check("oplog-read-garbage: a file that is no database is an error, not an empty answer", typeof r3.error === "string", `the reader said ${JSON.stringify(r3)}`)
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed === 0 ? 0 : 1)

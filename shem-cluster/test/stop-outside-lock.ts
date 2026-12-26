/**
 * Stopping a process that shares a Cluster SQLite file (SIGSTOP) only outside the file's write lock (ticket 159): a
 * process stopped holding it freezes every other writer on the file, the runners' heartbeats among them, and their
 * shards lapse (a limit of one SQLite file, decision 799, checked in `frozen-writer.ts`). A test that stops a caller to
 * check what a stall past its lease means (`audit5-stall.ts`, `audit6-stall.ts`) must not land in that limit instead.
 */
import type { ChildProcess } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { Effect } from "effect"

/** Whether a writer holds the file's write lock now: `BEGIN IMMEDIATE` on a connection of the caller's own, waiting
 *  for no one, then rolled back. */
export const writeLockHeld = (sqlite: string): boolean => {
  const db = new DatabaseSync(sqlite)
  try {
    db.exec("pragma busy_timeout = 0")
    try { db.exec("begin immediate") } catch (e) { if (/locked|busy/i.test(String(e))) return true; throw e }
    db.exec("rollback")
    return false
  } finally { db.close() }
}

/** Stop `child`, and while the file's write lock is held with it stopped, resume it for 5 ms and stop it again, until
 *  the lock is free with it stopped; the stops retried. A lock held through 2,000 stops fails by name. (The lock may be
 *  another writer's, this process's runner among them: a retry then costs 5 ms, and the probe asks again.) */
export const stopOutsideWriteLock = (child: ChildProcess, sqlite: string): Effect.Effect<number> => Effect.gen(function* () {
  child.kill("SIGSTOP")
  let retries = 0
  while (writeLockHeld(sqlite)) {
    if (retries >= 2_000) return yield* Effect.die(new Error(`the control: the file's write lock stayed held with the process stopped, over ${retries} stops`))
    retries++
    child.kill("SIGCONT")
    yield* Effect.sleep(5)
    child.kill("SIGSTOP")
  }
  return retries
})

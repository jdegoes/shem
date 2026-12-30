// A test application's ledger beside its store (test/cli-app-sqlite.ts, test/cli-app-restart.ts) and the tests' reads
// of it (test/cli.ts, test/cli-restart.ts), ticket 323. The application made its table as its module loaded, on a
// connection with no busy timeout, while the test read the ledger every 25 ms from the moment it spawned it: a read at
// the instant of the CREATE failed the load ("cannot load ...: database is locked", exit 2; s314n's CLI12). Now neither
// waits in SQLite (a busy timeout blocks the event loop, ticket 304): the application makes its table as its Layer
// starts, then writes `<file>.ready`, and each of its statements is tried again after an `Effect.sleep` while another
// connection holds the file; the tests read only past `<file>.ready` (a file looked at, no lock taken), on a read-only
// connection, a read refused while the application commits given as not yet, for the caller to look again.
import { existsSync, writeFileSync } from "node:fs"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { Effect } from "effect"

const isBusy = (e: unknown) => typeof e === "object" && e !== null &&
  ((e as { errcode?: unknown }).errcode === 5 || /database is locked/.test(String((e as { message?: unknown }).message)))
// (SQLite's own busy pauses, ms, the ones ticket 304's store waits between its tries)
const PAUSES = [1, 2, 5, 10, 15, 20, 25, 25, 25, 50, 50, 100]

/** The application's side: its ledger at `file` (opening it takes no lock). `retried` runs one statement (autocommit,
 *  so a refusal means the lock was never taken and a try starts afresh), again after a pause the event loop runs in
 *  while the file is held, its first such pause noted in `<file>.busy` (test/cli.ts's CLI20 waits for it); `made` makes
 *  the table (`schema`), then writes `<file>.ready`. */
export const ledgerOf = (file: string, schema: string) => {
  const db = new DatabaseSync(file)
  let waited = false
  const retried = <A>(f: (db: DatabaseSync) => A): Effect.Effect<A> => {
    const attempt = (n: number): Effect.Effect<A> => Effect.suspend(() => {
      try { return Effect.succeed(f(db)) } catch (e) {
        if (!isBusy(e)) return Effect.die(e)
        if (!waited) { waited = true; writeFileSync(`${file}.busy`, "") }
        return Effect.andThen(Effect.sleep(PAUSES[Math.min(n, PAUSES.length - 1)]!), attempt(n + 1))
      }
    })
    return attempt(0)
  }
  const made = Effect.andThen(retried((d) => d.exec(schema)), Effect.sync(() => writeFileSync(`${file}.ready`, "")))
  return { retried, made }
}

/** The tests' side: the rows `sql` reads from the ledger at `file`, or undefined while the application has not made it
 *  (no `<file>.ready`) or holds it to commit (a refused read, no busy timeout): the caller looks again. */
export const ledgerRows = <A>(file: string, sql: string, ...params: Array<SQLInputValue>): Array<A> | undefined => {
  if (!existsSync(`${file}.ready`)) return undefined
  const db = new DatabaseSync(file, { readOnly: true })
  try { return db.prepare(sql).all(...params) as Array<A> } catch (e) { if (isBusy(e)) return undefined; throw e } finally { db.close() }
}

/** `ledgerRows` until it gives rows, looked at every 25 ms; by `what`, within `ms`. */
export const ledgerSettled = async <A>(what: string, read: () => Array<A> | undefined, ms = 30_000): Promise<Array<A>> => {
  for (const until = Date.now() + ms; ; await new Promise((go) => setTimeout(go, 25))) {
    const rows = read()
    if (rows !== undefined) return rows
    if (Date.now() > until) throw new Error(`${what}: the ledger not readable within ${ms} ms`)
  }
}

/**
 * The worker thread that owns a SQLite file's one writing connection in this process (`openFile`, shem-cluster.ts;
 * ticket 443). `node:sqlite` is synchronous: a commit's WAL write and `F_FULLFSYNC` (decision 479) ran on the event
 * loop, and while the disk was busy with other processes' flushes the loop stopped for seconds, no HTTP answered and no
 * timer fired (adversarial67's ADV67-1: a 3 s timeout that fired after 6.9 s, with 0 bytes). Here the connection runs
 * off the loop. The main thread asks for ops in order on one port and the worker answers each in that order:
 *
 * - a synchronous op (a statement inside a transaction, a `BEGIN`, a read) is answered while the main thread waits on
 *   `flag` (`Atomics.wait`): it makes no IO to speak of, so the wait is short;
 * - an asynchronous op (a `COMMIT`, which writes and flushes the WAL) is answered as a message the main thread hears
 *   on its loop, which runs meanwhile.
 *
 * The main thread never asks for a synchronous op while an asynchronous one is unanswered (it is refused there as a
 * busy file), so a synchronous answer is always the next message on the port.
 *
 * The worker is started from its source, `(${sqliteWorker})()` evaluated (`eval: true`), not from a file of its own:
 * a bundled application has no file beside Cluster's code, and a worker started from one there could not start
 * (ticket 464: the console's bundle). So `sqliteWorker` is self-contained: it refers to nothing outside its body but
 * Node's builtins, which it takes from `process.getBuiltinModule`, and the types below, which compile to nothing.
 */
import type { MessagePort } from "node:worker_threads"
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite"

/** An op: `exec` (a script), `prepare` (a statement, by id), a statement's `run`, `all`, `get` or `columns`, `open`,
 *  `close`; `hold` (tests only: the next `COMMIT` waits `ms` first, as one waits on a busy disk). */
export type Op =
  | { readonly t: "open"; readonly path: string; readonly busy: number; readonly init?: string }
  | { readonly t: "exec"; readonly sql: string }
  | { readonly t: "prepare"; readonly id: number; readonly sql: string }
  | { readonly t: "finalize"; readonly id: number }
  | { readonly t: "run" | "all" | "get"; readonly id: number; readonly args: ReadonlyArray<unknown>; readonly bigints: boolean; readonly arrays: boolean }
  | { readonly t: "columns"; readonly id: number }
  | { readonly t: "hold"; readonly ms: number }
  // (tests only: the worker answers a synchronous call after `ms`, as on a disk too busy to answer, ticket 474)
  | { readonly t: "stall"; readonly ms: number }
  | { readonly t: "close" }
/** An answer: the op's value, or its error (as `node:sqlite` threw it: message, `errcode`, `code`, `errstr`), and
 *  whether a transaction is open on the connection after it. */
export type Answer = { readonly ok: true; readonly value: unknown; readonly tx: boolean } | { readonly ok: false; readonly error: { readonly message: string; readonly errcode?: number; readonly code?: string; readonly errstr?: string }; readonly tx: boolean }

/** The worker's body, run in the worker thread (self-contained: see above). */
export function sqliteWorker(): void {
  const { parentPort, workerData } = process.getBuiltinModule("node:worker_threads") as typeof import("node:worker_threads")
  const { port, flag } = workerData as { readonly port: MessagePort; readonly flag: Int32Array }
  let db: DatabaseSync | undefined
  const statements = new Map<number, StatementSync>()
  let hold = 0
  const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

  const run = (op: Op): unknown => {
    switch (op.t) {
      case "open": {
        const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
        db = new DatabaseSync(op.path)
        // (tests only: what a build default or a preload would make a new connection start with, `test/synchronous.ts`)
        if (op.init !== undefined) db.exec(op.init)
        db.exec(`pragma busy_timeout = ${op.busy}`)
        return undefined
      }
      case "exec":
        if (hold > 0 && /^\s*commit\b/i.test(op.sql)) { const ms = hold; hold = 0; sleep(ms) }
        db!.exec(op.sql); return undefined
      case "prepare": statements.set(op.id, db!.prepare(op.sql)); return undefined
      case "finalize": statements.delete(op.id); return undefined
      case "columns": return statements.get(op.id)!.columns()
      case "hold": hold = op.ms; return undefined
      case "stall": Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, op.ms); return undefined
      case "close": statements.clear(); if (db?.isOpen) db.close(); return undefined
      default: {
        const s = statements.get(op.id)!
        s.setReadBigInts(op.bigints)
        if (op.t !== "run") s.setReturnArrays(op.arrays)
        const args = op.args as Array<SQLInputValue>
        if (op.t === "run") { const r = s.run(...args); return { changes: r.changes, lastInsertRowid: r.lastInsertRowid } }
        return op.t === "all" ? s.all(...args) : s.get(...args)
      }
    }
  }

  // (`fail`, tests only: the op's failure as the main thread's test hook gave it, answered in its turn without the op
  // being made, so that a failed COMMIT leaves its transaction open, as many of SQLite's do, ticket 554)
  port.on("message", (m: { readonly op: Op; readonly sync: boolean; readonly fail?: Extract<Answer, { readonly ok: false }>["error"] }) => {
    let answer: Answer
    if (m.fail !== undefined) {
      // (a COMMIT held, `hold`: its failure answered once the hold is over, as a busy disk's would be)
      if (hold > 0 && m.op.t === "exec" && /^\s*commit\b/i.test(m.op.sql)) { const ms = hold; hold = 0; sleep(ms) }
      answer = { ok: false, error: m.fail, tx: db?.isOpen === true && db.isTransaction }
    }
    else try { answer = { ok: true, value: run(m.op), tx: db?.isOpen === true && db.isTransaction } } catch (e) {
      const x = e as { message?: string; errcode?: number; code?: string; errstr?: string }
      answer = { ok: false, error: { message: String(x?.message ?? e), ...(x?.errcode !== undefined ? { errcode: x.errcode } : {}), ...(x?.code !== undefined ? { code: x.code } : {}), ...(x?.errstr !== undefined ? { errstr: x.errstr } : {}) }, tx: db?.isOpen === true && db.isTransaction }
    }
    port.postMessage(answer)
    if (m.sync) { Atomics.store(flag, 0, 1); Atomics.notify(flag, 0) }
    if (m.op.t === "close") { port.close(); parentPort?.close() }
  })
}

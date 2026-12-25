/**
 * The thread a SQLite file's one connection lives on (`sqlite-thread.ts`, ticket 113): it opens the file with
 * `node:sqlite` and makes each statement the provider asks, one at a time, in the order asked. A statement asked
 * synchronously is answered on `sync`, the asker waiting on `flag`; one asked asynchronously (a commit, whose sync to
 * stable storage may take hundreds of milliseconds on a loaded disk) is answered on `later`, the asker's event loop
 * free meanwhile. Either way the statement itself, and the commit's sync, run here exactly as they ran on the asker's
 * thread before: the same connection, the same pragmas, the lock let go only once the sync has returned.
 */
import type { MessagePort } from "node:worker_threads"

const { parentPort, workerData } = process.getBuiltinModule("node:worker_threads") as typeof import("node:worker_threads")
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")

type Data = { readonly path: string; readonly flag: SharedArrayBuffer; readonly requests: MessagePort; readonly sync: MessagePort; readonly later: MessagePort; readonly why: SharedArrayBuffer }
const { path, flag, requests, sync, later } = workerData as Data
const signal = new Int32Array(flag)
/** Why the thread ended, if by a failure of its own: written where the asker reads it without its event loop. */
const why_ = new Uint8Array(workerData.why as SharedArrayBuffer)
const said = (why: string) => { const bytes = new TextEncoder().encode(why).subarray(0, why_.length - 1); why_.fill(0); why_.set(bytes) }
// (the thread ending, by any failure of its own, even before it has started: the asker waiting is woken, and told,
// never left waiting)
process.on("exit", (code) => {
  if (why_[0] === 0) said(`the thread exited (code ${code})`)
  if (Atomics.load(signal, 2) === 0) { Atomics.store(signal, 2, 2); Atomics.notify(signal, 2) }
  Atomics.store(signal, 0, 2)
  Atomics.notify(signal, 0)
})
let db: import("node:sqlite").DatabaseSync
try { db = new DatabaseSync(path) } catch (e) { said(`the thread could not open ${path}: ${e instanceof Error ? e.message : String(e)}`); throw e }
// (started: the file open, and every failure from here on reported)
Atomics.store(signal, 2, 1)
Atomics.notify(signal, 2)
const statements = new Map<number, import("node:sqlite").StatementSync>()
let ids = 0

/** A failure as the asker can rebuild it: SQLite's codes kept (`isBusy`, `withErrno`, `classifySqliteError`). */
const failure = (e: unknown) => {
  const x = e as { message?: unknown; name?: unknown; code?: unknown; errcode?: unknown; errstr?: unknown }
  return { message: String(x?.message ?? e), name: typeof x?.name === "string" ? x.name : "Error", code: x?.code, errcode: x?.errcode, errstr: x?.errstr }
}
/** A test's pause inside a commit (`slowCommits`), however it is asked (with `later`, or synchronously, which would
 *  stop the asker's event loop for it: `test/commit-thread.ts`'s mutant `sync-on-main`): before the statement, or after
 *  it with the sync made. */
let slow: { readonly before: number; readonly after: number } | undefined
/** A test's quirks of the handshake (`test/sqlite-thread.ts` ST1): each answer's notify made `lateNotify` ms after its
 *  flag is raised; each answer posted `lateReply` ms after it, as a slow delivery into the port would leave it. */
let quirks = { lateNotify: 0, lateReply: 0 }
const pause = (ms: number) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

type Request =
  | { readonly op: "exec"; readonly sql: string; readonly n?: number }
  | { readonly op: "prepare"; readonly sql: string }
  | { readonly op: "run" | "all" | "get"; readonly id: number; readonly args: ReadonlyArray<unknown>; readonly bigints: boolean; readonly arrays: boolean; readonly n?: number }
  | { readonly op: "columns"; readonly id: number }
  | { readonly op: "finalize"; readonly id: number }
  | { readonly op: "slow"; readonly before: number; readonly after: number }
  | { readonly op: "quirks"; readonly lateNotify: number; readonly lateReply: number }
  | { readonly op: "close" }

const answer = (r: Request): unknown => {
  switch (r.op) {
    case "exec": db.exec(r.sql); return undefined
    case "prepare": { const id = ++ids; statements.set(id, db.prepare(r.sql)); return id }
    case "run": case "all": case "get": {
      const s = statements.get(r.id)!
      s.setReadBigInts(r.bigints)
      s.setReturnArrays(r.arrays)
      const args = r.args as Array<import("node:sqlite").SQLInputValue>
      if (r.op === "run") { const x = s.run(...args); return { changes: x.changes, lastInsertRowid: x.lastInsertRowid } }
      return r.op === "all" ? s.all(...args) : s.get(...args)
    }
    case "columns": return statements.get(r.id)!.columns().length
    case "finalize": statements.delete(r.id); return undefined
    case "quirks": quirks = { lateNotify: r.lateNotify, lateReply: r.lateReply }; return undefined
    case "slow": slow = r.before > 0 || r.after > 0 ? { before: r.before, after: r.after } : undefined; return undefined
    case "close": statements.clear(); db.close(); return undefined
  }
}
/** One request, answered. */
const handle = (r: Request): void => {
  // (statements the asker let go)
  const free = (r as { readonly free?: ReadonlyArray<number> }).free
  if (free !== undefined) for (const id of free) statements.delete(id)
  // (`n`: asked asynchronously, answered on `later` under that number)
  const asked = "n" in r && r.n !== undefined ? r.n : undefined
  const commit = slow !== undefined && r.op === "exec" && /^\s*(commit|end)\b/i.test(r.sql)
  if (commit) pause(slow!.before)
  let reply: { readonly n?: number; readonly ok: boolean; readonly value?: unknown; readonly error?: unknown; readonly inTx: boolean }
  try {
    const value = answer(r)
    if (commit) pause(slow!.after)
    reply = { n: asked, ok: true, value, inTx: r.op !== "close" && db.isOpen && db.isTransaction }
  } catch (e) {
    reply = { n: asked, ok: false, error: failure(e), inTx: r.op !== "close" && db.isOpen && db.isTransaction }
  }
  if (asked !== undefined) { later.postMessage(reply); return }
  // (the reply posted before the flag is raised; the asker, woken, takes it once it is in the port)
  if (quirks.lateReply > 0) { Atomics.store(signal, 0, 1); pause(quirks.lateReply); sync.postMessage(reply) }
  else { sync.postMessage(reply); Atomics.store(signal, 0, 1) }
  pause(quirks.lateNotify)
  Atomics.notify(signal, 0)
}
// (the requests taken as they come, the thread waiting on the count of them, `signal[1]`, which the asker raises after
// each: no event loop between, whose wake-up cost a statement three times its own time. A short spin first, as a
// statement's next usually follows at once)
const { receiveMessageOnPort } = process.getBuiltinModule("node:worker_threads") as typeof import("node:worker_threads")
const SPIN = 0.05
try {
  // (`handled`: the requests taken, as the asker counts them in `signal[1]`, both wrapping alike. One counted is posted,
  // and may still be on its way into the port by some microseconds: taken once it is there, never waited past, which
  // left the thread asleep with a request asked, `test/sqlite-thread.ts` ST1)
  let handled = 0
  let n = 0
  for (;;) {
    if (Atomics.load(signal, 1) === handled) {
      const until = performance.now() + SPIN
      while (Atomics.load(signal, 1) === handled && performance.now() < until) { /* (spin) */ }
      if (Atomics.load(signal, 1) === handled) Atomics.wait(signal, 1, handled)
      continue
    }
    const m = receiveMessageOnPort(requests)
    if (m === undefined) { if (++n % 64 === 0) pause(0.02); continue }
    handled = (handled + 1) | 0
    const r = m.message as Request
    handle(r)
    if (r.op === "close") break
  }
} catch (e) {
  said(`the thread failed: ${e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ""}` : String(e)}`)
  Atomics.store(signal, 0, 2)
  Atomics.notify(signal, 0)
  throw e
}
requests.close(); sync.close(); later.close(); parentPort?.close()

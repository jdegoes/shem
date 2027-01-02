/**
 * The child of `test/group-crash.ts`: makes one of its workloads (`VARIANTS`) of writes on the provider's SQL client
 * and `Store`, and counts every call on the provider's writing connection (each `exec`, and each prepared statement's
 * `run`, `all` and `get`, heard through its test hook `statement`: ticket 443 moved the connection into a worker) from
 * the workload's start. At the `at`th call it is killed (`kill`: SIGKILL, as it is about to make it), or
 * the call fails as a disk's I/O error would (`fault`: a `COMMIT`, or a statement, not made; any other call is made).
 * A `COMMIT` made off the loop is answered failed by the connection's worker, in its turn, so the failure is in flight
 * until then, as a real one is (the provider's hook, ticket 554: before it, the hook's throw failed it before it was
 * asked, and other work ran before its failure was heard, which a real failure never lets happen). A run that ends (`at` 0, or past its last call) prints how many calls it made. Each answer is written to the answers file
 * the moment it is heard (`ok <key>`, or `refused <key>`, with ` unique` if refused by a unique constraint alone, as a
 * typed failure: one that is also a defect, a failed commit's, tells its caller nothing of a duplicate); once the workload has ended, a last transaction writes the row
 * `final` (a connection left inside a transaction loses it). Each point met, a write interrupted at its own or the
 * holder let go after the workload's tries, is printed `met <key> <point>` or `met tries <k>` (ticket 310).
 *
 * Usage: node group-crash-child.js <file> <answers file> <variant> <kill|fault> <at>
 */
import { spawn } from "node:child_process"
import { openSync, writeSync } from "node:fs"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { dupOf, VARIANTS, type Write } from "./group-crash.js"
import { childWrites } from "./writes.js"

import { existsSync, writeFileSync } from "node:fs"
const [file, answersFile, variant, mode, atArg] = process.argv.slice(2) as [string, string, string, "kill" | "fault", string]
const at = Number(atArg)
const v = VARIANTS[variant]!
const answers = openSync(answersFile, "a")
let calls = 0, counting = false
// (the holder let go once the workload has made `v.tries` tries of a `BEGIN` refused for it: at the next, before it is
// made, it is told to, and that try waits until it has. The `BEGIN`s made while it holds the lock are the refused ones)
const release = `${file}.release`, released = `${file}.released`
let begins = 0, letGo = false
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const tries = (c: { readonly kind: string; readonly sql: string }) => {
  if (v.tries === undefined || letGo || c.kind !== "exec" || !/^\s*begin\s+immediate\b/i.test(c.sql)) return
  if (++begins <= v.tries) return
  letGo = true
  writeFileSync(release, "")
  const until = Date.now() + 30_000
  while (!existsSync(released)) { if (Date.now() > until) throw new Error("the holder did not let the lock go"); sleepSync(2) }
  console.log(`met tries ${begins - 1}`)
}
// (each write's fiber, as it starts, and the writes interrupted, once each, at their point)
const byFiber = new Map<unknown, number>()
const fibers: Array<Fiber.Fiber<unknown, unknown>> = []
const hit = new Set<number>()
// (a fiber told by the hook, else the write's own, once it is forked: one met before its fork returned waits for it)
const waiting = new Set<number>()
const interruptAt = (i: number | undefined, point: string, fiber?: unknown) => {
  if (!counting || i === undefined || v.writes[i]?.interrupt !== point || hit.has(i)) return
  hit.add(i)
  console.log(`met ${v.writes[i]!.key} ${point}`)
  const f = (fiber ?? fibers[i]) as Fiber.Fiber<unknown, unknown> | undefined
  if (f === undefined) waiting.add(i)
  else Effect.runFork(Fiber.interrupt(f))
}
const counted = (c: { readonly kind: string; readonly sql: string; readonly params?: ReadonlyArray<unknown> }) => {
  if (counting) tries(c)
  // (a write's first statement: the one that carries its key)
  if (counting && c.kind !== "exec") { const i = v.writes.findIndex((w) => w.interrupt === "body" && (c.params ?? []).includes(w.key)); if (i >= 0) interruptAt(i, "body") }
  {
    if (counting && ++calls === at) {
      if (mode === "kill") process.kill(process.pid, "SIGKILL")
      const sql = c.sql
      if (/^\s*(COMMIT|insert)\b/i.test(sql)) throw Object.assign(new Error("disk I/O error (injected)"), { errcode: 10, code: "ERR_SQLITE_ERROR" })
    }
    if (counting && process.env.GROUP_CRASH_TRACE) console.error(`${calls} ${c.kind} ${c.sql.slice(0, 60)}`)
  }
}
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { statement: counted }

const scope = await Effect.runPromise(Scope.make())
const ctx = await Effect.runPromise(Layer.buildWithScope(Layer.merge(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)), scope) as Effect.Effect<Context.Context<SqlClient.SqlClient | ShemProvider.Store>>)
const sql = Context.get(ctx, SqlClient.SqlClient), store = Context.get(ctx, ShemProvider.Store)
await Effect.runPromise(sql.unsafe("create table if not exists t (k text primary key)"))
await Effect.runPromise(store.save("warm", "x"))
await Effect.runPromise(sql.unsafe("insert into t (k) values ('taken')"))

const insert = (k: string) => sql.unsafe("insert into t (k) values (?)", [k])
// (the provider's own reference, by its key: urgent work, as a lease refresh is, which a waiting write lends to)
const Urgent = Context.Reference<boolean>("shem/cluster/urgent", { defaultValue: () => false })
const make = (w: Write): Effect.Effect<unknown, unknown> => {
  switch (w.kind) {
    case "tx": return sql.withTransaction(Effect.andThen(insert(w.key), Effect.yieldNow))
    case "urgent tx": return Effect.provideService(sql.withTransaction(Effect.andThen(insert(w.key), Effect.yieldNow)), Urgent, true)
    case "tx fails": return sql.withTransaction(Effect.andThen(Effect.andThen(insert(w.key), Effect.yieldNow), Effect.fail("refused")))
    // (the transaction's fiber's own store write, then its row)
    case "tx with store": return sql.withTransaction(Effect.andThen(Effect.andThen(store.save(w.key, "v"), Effect.yieldNow), insert(w.key)))
    case "tx with store fails": return sql.withTransaction(Effect.andThen(Effect.andThen(store.save(w.key, "v"), insert(w.key)), Effect.fail("refused")))
    case "statement": return insert(w.key)
    case "statement fails": return insert("taken")
    case "statement dup": case "tx dup": {
      const dup = insert(dupOf(w)!)
      return w.kind === "tx dup" ? sql.withTransaction(Effect.andThen(Effect.yieldNow, dup)) : dup
    }
    case "store": return store.save(w.key, "v")
    case "read": return sql.unsafe("select count(*) as n from t")
    // (the same fiber: a transaction that lands, then one that fails, each rolled back or committed on its own)
    case "pair": return Effect.andThen(sql.withTransaction(insert(w.key)), Effect.flip(sql.withTransaction(Effect.andThen(insert(`${w.key}b`), Effect.fail("refused")))))
    // (the same fiber, whatever its first transaction's outcome: a failed COMMIT's fiber must still roll its next back)
    case "again": return Effect.andThen(Effect.ignore(sql.withTransaction(insert(w.key))), Effect.flip(sql.withTransaction(Effect.andThen(insert(`${w.key}b`), Effect.fail("refused")))))
  }
}
// (another process holding the file's write lock as the workload begins, and saying it waits its turn: the workload's
// first writes wait for it between tries, lending the connection to plain reads; it lets the lock go once told to,
// after the workload's tries, `tries`)
const holder = v.tries === undefined ? undefined : await new Promise<ReturnType<typeof spawn>>((resolve) => {
  const p = spawn(process.execPath, [...childWrites(`
    const { existsSync, writeFileSync } = await import("node:fs")
    const db = writer(${JSON.stringify(file)})
    await whenFree(db, () => db.exec("begin immediate")); db.exec("insert into t (k) values ('held')"); console.log("held")
    const parent = process.ppid
    const look = setInterval(() => {
      // (its parent killed at a call, as a kill run does: it ends too, its lock let go, so that no run is left waiting)
      try { process.kill(parent, 0) } catch { process.exit(0) }
      if (!existsSync(${JSON.stringify(release)})) return; clearInterval(look); db.exec("commit"); db.close(); writeFileSync(${JSON.stringify(released)}, ""); process.exit(0) }, 2)`)], { stdio: ["ignore", "pipe", "pipe"] })
  // (its stderr its own pipe, forwarded: inherited, it held the child's open after a kill, and the run waited on it)
  p.stderr!.on("data", (d) => process.stderr.write(d))
  p.stdout!.once("data", () => resolve(p))
})
// (each write interrupted at its point, the provider's test hooks telling each as its fiber reaches it: as it asks for
// the connection, as it is given it (not lent), and as its answer waits for its group's commit)
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  statement: counted,
  asked: (fiber: unknown) => { interruptAt(byFiber.get(fiber), "queued", fiber) },
  conn: (_queue: string, lent: boolean, _asked: number, _given: number, _order: number, fiber: unknown) => { if (!lent) interruptAt(byFiber.get(fiber), "given", fiber) },
  grouped: (fiber: unknown) => { interruptAt(byFiber.get(fiber), "member", fiber) }
}
counting = true
await Effect.runPromise(Effect.gen(function* () {
  for (const [i, w] of v.writes.entries()) {
    const f = yield* Effect.forkChild(Effect.tap(Effect.exit(Effect.withFiber((self) => { byFiber.set(self, i); return make(w) })), (x) => Effect.sync(() => {
      if (process.env.GROUP_CRASH_TRACE && Exit.isFailure(x)) console.error(`${w.key}: ${String(x.cause).replace(/\s+/g, " ").slice(0, 500)}`)
      if (!Exit.hasInterrupts(x)) writeSync(answers, `${Exit.isSuccess(x) ? "ok" : "refused"} ${w.key}${Exit.isFailure(x) && /UNIQUE/.test(String(x.cause)) && !/Die\(/.test(String(x.cause)) ? " unique" : Exit.isFailure(x) && /within a transaction/.test(String(x.cause)) ? " nested" : ""}\n`)
    })))
    fibers[i] = f
    if (waiting.delete(i)) Effect.runFork(Fiber.interrupt(f))
    // (one at a time: a group of one member each)
    if (v.serial) yield* Fiber.await(f)
  }
  for (const f of fibers) yield* Fiber.await(f)
}))
counting = false
await Effect.runPromise(Effect.exit(sql.withTransaction(insert("final"))))
console.log(`calls ${calls}`)
holder?.kill("SIGKILL")
process.exit(0)

/**
 * The child of `test/group-crash.ts`: makes one of its workloads (`VARIANTS`) of writes on the provider's SQL client
 * and `Store`, and counts every call into `node:sqlite` (each `exec`, and each prepared statement's `run`, `all` and
 * `get`) from the workload's start. At the `at`th call it is killed (`kill`: SIGKILL, as it is about to make it), or
 * the call fails as a disk's I/O error would (`fault`: a `COMMIT`, or a statement, before it is made; any other call is
 * made). A run that ends (`at` 0, or past its last call) prints how many calls it made. Each answer is written to the answers file
 * the moment it is heard (`ok <key>`, or `refused <key>`, with ` unique` if refused by a unique constraint alone, as a
 * typed failure: one that is also a defect, a failed commit's, tells its caller nothing of a duplicate); once the workload has ended, a last transaction writes the row
 * `final` (a connection left inside a transaction loses it).
 *
 * Usage: node group-crash-child.js <file> <answers file> <variant> <kill|fault> <at>
 */
import { spawn } from "node:child_process"
import { openSync, writeSync } from "node:fs"
import { DatabaseSync, StatementSync } from "node:sqlite"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { dupOf, VARIANTS, type Write } from "./group-crash.js"

const [file, answersFile, variant, mode, atArg] = process.argv.slice(2) as [string, string, string, "kill" | "fault", string]
const at = Number(atArg)
const v = VARIANTS[variant]!
const answers = openSync(answersFile, "a")
let calls = 0, counting = false
const counted = (proto: any, name: string) => {
  const orig = proto[name]
  proto[name] = function (...args: Array<unknown>) {
    if (counting && ++calls === at) {
      if (mode === "kill") process.kill(process.pid, "SIGKILL")
      const sql = typeof args[0] === "string" ? args[0] : String((this as { sourceSQL?: string }).sourceSQL ?? "")
      if (/^\s*(COMMIT|insert)\b/i.test(sql)) throw Object.assign(new Error("disk I/O error (injected)"), { errcode: 10, code: "ERR_SQLITE_ERROR" })
    }
    if (counting && process.env.GROUP_CRASH_TRACE) console.error(`${calls} ${name} ${typeof args[0] === "string" ? args[0].slice(0, 60) : String((this as { sourceSQL?: string }).sourceSQL ?? "").slice(0, 60)}`)
    return orig.apply(this, args)
  }
}
counted(DatabaseSync.prototype, "exec")
for (const m of ["run", "all", "get"]) counted(StatementSync.prototype, m)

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
// first writes wait for it between tries, lending the connection to plain reads)
const holder = v.held === undefined ? undefined : await new Promise<ReturnType<typeof spawn>>((resolve) => {
  const p = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 5000")
    db.exec("begin immediate"); db.exec("insert into t (k) values ('held')"); console.log("held")
    setTimeout(() => { db.exec("commit"); db.close(); process.exit(0) }, ${v.held})`], { stdio: ["ignore", "pipe", "inherit"] })
  p.stdout!.once("data", () => resolve(p))
})
// (each time the connection is given, in the order the workload's writes were made: the write given it, if marked,
// is interrupted that moment)
const fibers: Array<Fiber.Fiber<unknown, unknown>> = []
let gives = 0
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  conn: (_queue: string, lent: boolean) => {
    if (!counting || lent) return
    const i = gives++
    if (v.writes[i]?.interrupt === "given" && fibers[i] !== undefined) Effect.runFork(Fiber.interrupt(fibers[i]!))
  }
}
counting = true
await Effect.runPromise(Effect.gen(function* () {
  for (const w of v.writes) {
    const f = yield* Effect.forkChild(Effect.tap(Effect.exit(make(w)), (x) => Effect.sync(() => {
      if (process.env.GROUP_CRASH_TRACE && Exit.isFailure(x)) console.error(`${w.key}: ${String(x.cause).replace(/\s+/g, " ").slice(0, 500)}`)
      if (!Exit.hasInterrupts(x)) writeSync(answers, `${Exit.isSuccess(x) ? "ok" : "refused"} ${w.key}${Exit.isFailure(x) && /UNIQUE/.test(String(x.cause)) && !/Die\(/.test(String(x.cause)) ? " unique" : Exit.isFailure(x) && /within a transaction/.test(String(x.cause)) ? " nested" : ""}\n`)
    })))
    fibers.push(f)
    // (interrupted as soon as it waits: in the queue, handed the connection, or in its group)
    if (typeof w.interrupt === "number") yield* Effect.forkChild(Effect.andThen(Effect.yieldNow, Effect.andThen(Effect.sleep(w.interrupt), Fiber.interrupt(f))))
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

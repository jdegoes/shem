/**
 * Ticket 554: a write made outside a transaction is made in one of its own (`BEGIN IMMEDIATE`, it, `COMMIT`, the
 * client's alone path). Before this ticket the rollback of its failed `COMMIT`, and the release of its turn, ran in
 * the fiber's continuation after the commit: a caller interrupted while the `COMMIT` was made never ran them, and a
 * `COMMIT` that failed then left the connection inside the transaction. Every later statement was answered ok inside
 * it and never committed, and every later `BEGIN` refused as nested (ticket 310's group-crash, `interrupt1` with a
 * fault at its 18th call). Now they run in the commit's own promise.
 * Here the provider's test hook `statement` fails the `COMMIT`, answered by the worker in its turn without making it
 * (the transaction left open, as many of SQLite's failed commits leave it), and the commit is held first
 * (`holdCommit`), so the caller is interrupted while it is in flight, deterministically; then a statement, a
 * transaction and a `Store` write are each answered ok and found in the file, read on a connection of its own:
 * - IC-1 the caller interrupted while its `COMMIT` is in flight;
 * - IC-2 its control, the caller not interrupted, answered with the commit's failure.
 * On main's build before this ticket IC-1 answered the later statement ok and lost it, and refused the later
 * transaction as nested.
 * Its mutant (test/interrupted-commit-mutants.mjs): `rollback-in-continuation` puts the rollback and the turn's
 * release back in the fiber's continuation.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

/** How long the failing `COMMIT` is held in the worker before its failure is answered (ms): the caller is interrupted
 *  meanwhile, as soon as the commit is asked. Its length makes no difference to the outcome, only to when. */
const HOLD = 300
/** The most a write may take to be answered here (ms): on a connection left inside a transaction with its turn held, a
 *  write waits for it forever. A write here is answered within milliseconds. */
const ANSWER_BOUND = 30_000

type Conn = { readonly holdCommit: (ms: number) => void }
const conns = new Map<string, Conn>()
/** Armed: the next `COMMIT` fails, and `asked` is told once it has been asked. */
let armed: { readonly asked: () => void } | undefined
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  opened: (path: string, db: Conn) => { conns.set(path, db) },
  statement: (c: { readonly sql: string }) => {
    if (armed === undefined || !/^\s*commit\s*$/i.test(c.sql)) return
    const a = armed
    armed = undefined
    a.asked()
    throw Object.assign(new Error("disk I/O error (injected)"), { errcode: 10, code: "ERR_SQLITE_ERROR" })
  }
}

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(Effect.ensuring(body, Effect.sync(() => { armed = undefined })), "180 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ic-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))

/** `e`'s exit, or undefined: not answered within `ANSWER_BOUND`. */
const answered = <A, E>(e: Effect.Effect<A, E>) => Effect.map(Effect.timeoutOption(Effect.exit(e), ANSWER_BOUND), (o) => o._tag === "Some" ? o.value : undefined)
const said = (x: Exit.Exit<unknown, unknown>) => Exit.isSuccess(x) ? "ok" : String(x.cause).replace(/\s+/g, " ").slice(0, 300)

/** One case: a write made alone whose `COMMIT` fails, its caller interrupted while it is in flight (`interrupt`), then
 *  the writes after it. Its client and store are closed only if every answer agreed with the file: a store with a
 *  write never answered would wait for it as it closes, and the process ends instead. */
const run = (file: string, interrupt: boolean) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* (Layer.buildWithScope(Layer.merge(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)), scope) as Effect.Effect<Context.Context<SqlClient.SqlClient | ShemProvider.Store>, unknown>)
  const sql = Context.get(ctx, SqlClient.SqlClient), store = Context.get(ctx, ShemProvider.Store)
  yield* sql.unsafe("create table if not exists t (k text primary key)")
  yield* store.save("warm", "x")
  const reader = new DatabaseSync(file, { readOnly: true })
  yield* Scope.addFinalizer(scope, Effect.sync(() => reader.close()))
  const inFile = (k: string): boolean => reader.prepare("select 1 from t where k = ?").get(k) !== undefined
  const stored = (k: string): boolean => reader.prepare("select 1 from shem_actors where id = ?").get(k) !== undefined
  const insert = (k: string) => sql.unsafe("insert into t (k) values (?)", [k])
  const conn = conns.get(file)
  assert.ok(conn !== undefined, "no connection was opened on the file")

  const asked = yield* Deferred.make<void>()
  armed = { asked: () => Deferred.doneUnsafe(asked, Exit.void) }
  conn.holdCommit(HOLD)
  const write = yield* Effect.forkChild(Effect.exit(insert("w")))
  yield* Deferred.await(asked)
  if (interrupt) {
    yield* Fiber.interrupt(write)
    assert.ok(!inFile("w"), "the interrupted write whose commit failed is in the file")
  } else {
    const first = yield* Fiber.join(write)
    assert.ok(Exit.isFailure(first), "the write whose commit failed was answered ok")
    assert.ok(!inFile("w"), `the write whose commit failed was answered with its failure but is in the file: ${said(first)}`)
  }
  // (the writes after it, each answered, and each answer as the file has it; every disagreement told together)
  const after = [
    ["a statement", insert("s"), () => inFile("s")],
    ["a transaction", sql.withTransaction(insert("x")), () => inFile("x")],
    ["a Store write", store.save("st", "v"), () => stored("st")]
  ] as const
  const wrong: Array<string> = []
  for (const [what, e, present] of after) {
    const x = yield* answered(e as Effect.Effect<unknown, unknown>)
    if (x === undefined) wrong.push(`${what} after the failed commit was not answered in ${ANSWER_BOUND} ms`)
    else if (Exit.isFailure(x) && /within a transaction/.test(String(x.cause))) wrong.push(`${what} after the failed commit was refused as a nested begin: ${said(x)}`)
    else if (Exit.isFailure(x)) wrong.push(`${what} after the failed commit was refused: ${said(x)}`)
    else if (!present()) wrong.push(`${what} after the failed commit was answered ok but is not in the file`)
  }
  assert.deepEqual(wrong, [], wrong.join("; "))
  yield* Scope.close(scope, Exit.void)
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("IC-1 a write made alone, its caller interrupted while its COMMIT is in flight and the COMMIT failed: every later answer agrees with the file", run(join(dir, "ic1.db"), true))
  yield* check("IC-2 its control, the caller not interrupted: the failure answered, and every later answer agrees with the file", run(join(dir, "ic2.db"), false))
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

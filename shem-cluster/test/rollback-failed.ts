/**
 * Ticket 488, its first part: a `ROLLBACK` that fails leaves the Cluster provider's writing connection in no known
 * state. Before this ticket each of the provider's rollbacks after a failed commit swallowed its failure
 * (`try { ... ROLLBACK } catch {}`) and went on with the connection as it was: its transaction still open, the next
 * statement was made inside it and answered ok, though never committed, and the next `BEGIN` was refused as nested
 * ("cannot start a transaction within a transaction"), the two symptoms of `test/group-crash.ts`'s durability
 * failure. Now a connection whose `ROLLBACK` failed is discarded: its worker stopped, which drops its transaction, and
 * a fresh connection opened on the file in its place; each caller of the failed commit is answered with its failure.
 * Here the provider's test hook `statement` fails a `COMMIT` before it is made, as a disk's I/O error would, and then
 * the `ROLLBACK` after it, with a file of one SQL client and one `Store`:
 * - RF-1 a transaction's commit (a group's, `commitGroup`);
 * - RF-2 a write made outside a transaction (its own `BEGIN IMMEDIATE` to `COMMIT`, the alone path);
 * - RF-3 a `Store` write (its batch's commit).
 * In each: the write whose commit failed is answered with a failure (RF-3: or made again, and answered ok), and
 * afterwards a statement, a transaction and a `Store` write are each answered ok and found in the file; every answer
 * agrees with the file, read on a connection of its own, and the connection was renewed. Its control, the same with
 * only the `COMMIT` failed, agrees too. On main's build before this ticket each case answered the later statement ok
 * and lost it, refused the later transaction as nested, and never answered the later `Store` write.
 * A connection discarded so is not heard as gone (ticket 478's `onGone`, which stops a runner).
 * Its mutants (test/rollback-failed-mutants.mjs): `rollback-swallowed` swallows a failed `ROLLBACK` as before;
 * `conn-reused-after-failed-rollback` keeps using the connection whose `ROLLBACK` failed; `discard-heard-as-gone`
 * tells the discarded connection's end as the connection gone.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

/** The failures armed: the next `COMMIT` and the next plain `ROLLBACK`, each failed once, before it is made. */
const armed = { commit: false, rollback: false }
let renewed = 0
const heardGone = new Set<string>()
const ioError = (what: string) => Object.assign(new Error(`disk I/O error (injected, ${what})`), { errcode: 10, code: "ERR_SQLITE_ERROR" })
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  statement: (c: { readonly sql: string }) => {
    if (armed.commit && /^\s*commit\s*$/i.test(c.sql)) { armed.commit = false; throw ioError("commit") }
    if (armed.rollback && /^\s*rollback\s*$/i.test(c.sql)) { armed.rollback = false; throw ioError("rollback") }
  },
  renewed: () => { renewed++ },
  // (the files whose connection was heard gone, ticket 478's `onGone`: a runner that hears it stops)
  opened: (path: string, db: { readonly onGone: (f: (why: Error) => void) => void }) => { db.onGone(() => { heardGone.add(path) }) }
}

/** The most a write may take to be answered here (ms): on a connection left inside a transaction, a Store write is
 *  never answered (it waits for that transaction's end). A write here is answered within milliseconds. */
const ANSWER_BOUND = 30_000

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(Effect.ensuring(body, Effect.sync(() => { armed.commit = false; armed.rollback = false })), "180 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-rf-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))

/** The file's client and store, and what is committed in it (read on a connection of its own). */
const open = (file: string, scope: Scope.Scope) => Effect.gen(function* () {
  const ctx = yield* (Layer.buildWithScope(Layer.merge(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)), scope) as Effect.Effect<Context.Context<SqlClient.SqlClient | ShemProvider.Store>, unknown>)
  const sql = Context.get(ctx, SqlClient.SqlClient), store = Context.get(ctx, ShemProvider.Store)
  yield* sql.unsafe("create table if not exists t (k text primary key)")
  yield* store.save("warm", "x")
  const reader = new DatabaseSync(file, { readOnly: true })
  yield* Scope.addFinalizer(scope, Effect.sync(() => reader.close()))
  const inFile = (k: string): boolean => reader.prepare("select 1 from t where k = ?").get(k) !== undefined
  const stored = (k: string): boolean => reader.prepare("select 1 from shem_actors where id = ?").get(k) !== undefined
  return { sql, store, inFile, stored }
})
/** `e`'s exit, or undefined: not answered within `ANSWER_BOUND`. */
const answered = <A, E>(e: Effect.Effect<A, E>) => Effect.map(Effect.timeoutOption(Effect.exit(e), ANSWER_BOUND), (o) => o._tag === "Some" ? o.value : undefined)
const said = (x: Exit.Exit<unknown, unknown>) => Exit.isSuccess(x) ? "ok" : String(x.cause).replace(/\s+/g, " ").slice(0, 300)

type Case = "transaction" | "statement" | "store"
/** One case: its write made with the failures armed (`rollback`: the `ROLLBACK` failed too), then the writes after.
 *  Its client and store are closed only if every answer agreed with the file: a store with a write never answered
 *  would wait for it as it closes, and the process ends instead. */
const run = (file: string, which: Case, rollback: boolean) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const { sql, store, inFile, stored } = yield* open(file, scope)
  const insert = (k: string) => sql.unsafe("insert into t (k) values (?)", [k])
  const before = renewed
  armed.commit = true; armed.rollback = rollback
  const first = yield* answered(which === "transaction" ? sql.withTransaction(insert("w")) : which === "statement" ? insert("w") : store.save("w", "v"))
  assert.ok(first !== undefined, `the write whose commit failed was not answered in ${ANSWER_BOUND} ms`)
  assert.equal(armed.commit, false, "the armed COMMIT was never made")
  assert.equal(armed.rollback, false, "the armed ROLLBACK was never made")
  // (the write whose commit failed: answered with its failure, and absent; a Store write may be made again, and is then
  // answered ok, and present)
  const there = which === "store" ? stored("w") : inFile("w")
  if (Exit.isSuccess(first)) assert.ok(which === "store" && there, `the write whose commit failed was answered ok but is not in the file`)
  else assert.ok(!there, `the write whose commit failed was answered with its failure but is in the file: ${said(first)}`)
  // (the writes after it, each answered, and each answer as the file has it)
  const after = [
    ["a statement", "s", insert("s"), () => inFile("s")],
    ["a transaction", "x", sql.withTransaction(insert("x")), () => inFile("x")],
    ["a Store write", "st", store.save("st", "v"), () => stored("st")]
  ] as const
  // (each judged, and every disagreement told together)
  const wrong: Array<string> = []
  for (const [what, , e, present] of after) {
    const x = yield* answered(e as Effect.Effect<unknown, unknown>)
    if (x === undefined) wrong.push(`${what} after the failed commit was not answered in ${ANSWER_BOUND} ms`)
    else if (Exit.isFailure(x) && /within a transaction/.test(String(x.cause))) wrong.push(`${what} after the failed commit was refused as a nested begin: ${said(x)}`)
    else if (Exit.isFailure(x)) wrong.push(`${what} after the failed commit was refused: ${said(x)}`)
    else if (!present()) wrong.push(`${what} after the failed commit was answered ok but is not in the file`)
  }
  assert.deepEqual(wrong, [], wrong.join("; "))
  if (rollback) assert.ok(renewed > before, "the connection whose ROLLBACK failed was not renewed")
  else assert.equal(renewed, before, "the connection was renewed though no ROLLBACK failed")
  // (discarded and renewed, the connection is not gone: its runners would stop, releasing their shards, ticket 478)
  assert.ok(!heardGone.has(file), "the connection discarded was heard as gone, though a fresh one was opened in its place")
  yield* Scope.close(scope, Exit.void)
})

const cases: ReadonlyArray<readonly [string, Case, string]> = [
  ["RF-1", "transaction", "a transaction's commit (its group's)"],
  ["RF-2", "statement", "a write made outside a transaction"],
  ["RF-3", "store", "a Store write"]
]
Effect.runPromise(Effect.gen(function* () {
  for (const [id, which, what] of cases) {
    yield* check(`${id} ${what}: its COMMIT and then its ROLLBACK failed, the connection is discarded, the failure answered, and every later answer agrees with the file`, Effect.gen(function* () {
      // (the control: only the COMMIT failed)
      yield* run(join(dir, `${id}-control.db`), which, false)
      yield* run(join(dir, `${id}.db`), which, true)
    }))
  }
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

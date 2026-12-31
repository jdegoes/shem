/**
 * The file's write lock taken in turn with other processes (shem-cluster.ts, `Turn`). SQLite gives the lock to whichever
 * process asks first once it is free, and a process that has just let it go asks first for its next queued write: in
 * ticket 27 under load, a write that waited over 1 s for the lock (5.9 s on average) saw 12 others take it meanwhile,
 * from 2 processes, two in three at their first try within 5 ms of the same process letting it go. A store write waited
 * 20 s, and the calls' first elements, behind eight commits in series, missed their gates.
 *
 * Here another process (a child, on the provider's SQL client) runs a queue of 30 transactions back to back, each
 * holding the lock 100 ms (as a commit's fsync held it under load). While it runs, this process makes one write:
 * - LT1 a statement of the SQL client (as Effect Cluster's message saves are made);
 * - LT2 a write of the `Store` (as an actor's turn is saved).
 * Each must land within two of the other's commits after it asked, not after the other's whole queue; the other's queue
 * all lands, in order (the control).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"
import { written } from "./writes.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-lock-turn-"))
const provider = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "shem-cluster.js")
const QUEUE = 30, HOLD = 100

let failed = false
const check = async (name: string, body: Effect.Effect<string, unknown, never>) => {
  const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "60 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
}

/** The other process: its queue of transactions, each inserting `c<i>` and holding the lock `HOLD` ms, all asked at
 *  once (so they wait for its one connection in turn), saying "go" once the first has begun. */
const other = (file: string) => Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["--input-type=module", "-e", `
  import { Effect, Layer, Context, Scope } from "effect"
  import * as SqlClient from "effect/sql/SqlClient"
  import * as ShemCluster from ${JSON.stringify(provider)}
  const scope = await Effect.runPromise(Scope.make())
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemCluster.sqliteClient(${JSON.stringify(file)}), scope))
  const sql = Context.get(ctx, SqlClient.SqlClient)
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  let said = false
  const tx = (i) => sql.withTransaction(Effect.andThen(sql.unsafe("insert into t (who) values (?)", ["c" + i]), Effect.sync(() => { if (!said) { said = true; console.log("go") } wait(${HOLD}) })))
  await Effect.runPromise(Effect.all(Array.from({ length: ${QUEUE} }, (_, i) => tx(i)), { concurrency: "unbounded" }))
  console.log("done")
  process.exit(0)`], { cwd: dirname(provider), stdio: ["ignore", "pipe", "inherit"] })),
  (p) => Effect.sync(() => { if (p.exitCode === null) p.kill("SIGKILL") }))

/** A file with the table, what this process will ask of it made ready (`ready`, before the other process starts), the
 *  other process's queue running on it, and the write asked meanwhile. */
const round = (name: string, ready: (file: string) => Effect.Effect<Effect.Effect<void, unknown>, unknown, Scope.Scope>) => Effect.scoped(Effect.gen(function* () {
  const file = join(dir, `${name}.db`)
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table t (n integer primary key, who text not null)"); db.close() }
  const write = yield* ready(file)
  const p = yield* other(file)
  const lines: Array<string> = []
  let buffered = ""
  p.stdout!.on("data", (d: Buffer) => { buffered += d.toString(); const ls = buffered.split("\n"); buffered = ls.pop()!; lines.push(...ls) })
  const said = (what: string) => Effect.callback<void>((resume) => {
    const tick = setInterval(() => { if (lines.includes(what)) { clearInterval(tick); resume(Effect.void) } }, 5)
    return Effect.sync(() => clearInterval(tick))
  })
  yield* said("go")
  const asked = new DatabaseSync(file, { readOnly: true })
  const before = (asked.prepare("select count(*) as n from t").get() as { n: number }).n
  asked.close()
  const t = performance.now()
  yield* write
  const took = Math.round(performance.now() - t)
  yield* said("done")
  const db = new DatabaseSync(file, { readOnly: true })
  const rows = (db.prepare("select who from t order by n").all() as Array<{ who: string }>).map((r) => r.who)
  db.close()
  const at = rows.indexOf("p")
  assert.deepEqual(rows.filter((w) => w !== "p"), Array.from({ length: QUEUE }, (_, i) => `c${i}`), "the control: the other process's queue did not all land, in order")
  assert.ok(at >= 0, "the write did not land")
  const between = at - before
  assert.ok(between <= 2, `the write landed after ${between} of the other process's commits made after it asked (${took} ms), behind its queue`)
  return `landed after ${between} of the other's commits, in ${took} ms`
}))

await check("LT1 a statement of the SQL client, asked while another process runs a queue of transactions back to back, lands within two of its commits", round("lt1", (file) => Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.sqliteClient(file))
  const sql = Context.get(ctx, SqlClient.SqlClient)
  return Effect.asVoid(sql.unsafe("insert into t (who) values ('p')"))
})))

await check("LT2 a write of the Store, asked while another process runs a queue of transactions back to back, lands within two of its commits", round("lt2", (file) => Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.sqliteStore(file))
  const store = Context.get(ctx, ShemProvider.Store)
  // (the store's write makes the row "p" in t, by a trigger, so it is ordered among the other's rows)
  // (made once the file's lock is free, as the store's own writers wait for it: the other process holds it in turns)
  yield* written(file, (db) => db.exec("create trigger lt2 after insert on shem_actors begin insert into t (who) values ('p'); end"))
  return store.save("lt2/a", "1")
})))

process.exit(failed ? 1 : 0)

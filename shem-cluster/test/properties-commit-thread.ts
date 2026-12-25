/**
 * Ticket 113, by shape: interleavings of commits in flight on the connection's thread with a busy file, other writers
 * of the process, actor-store writes and crashes, each shape enumerated (no sampling), every op answered and every law
 * kept:
 * - ops: `S` a store write (another fiber's, outside any transaction); `T` a SQL transaction; `A` a SQL write outside
 *   a transaction; `X` a SQL transaction that writes, makes its own store write, and rolls back; `B` another process
 *   holding the file's write lock 200 ms. Each shape is a sequence of them, asked 40 ms apart, while every commit is
 *   `SLOW` ms slow on the thread, so each later op is asked while the commits before it are in flight;
 * - shapes: every sequence of one or two ops of the five (30), every sequence of three of `S`, `T`, `A`, `X` (64),
 *   and `B` at each place of three among `S` and `T` (12): 106;
 * - laws, each shape: every op answered (no hang, within its deadline) and only `X` refused; told it was written, it is
 *   on the file as another process reads it at that moment; the file at the end what the ops make (each `S`, `T`, `A`
 *   there, `X`'s row absent and its own store write there, made again after the rollback); the store reads each `S`
 *   as written from when it is answered (and while its commit is in flight, `overlay`); nothing asked of the
 *   connection while a commit was in flight (`Busy`, which would die the op); the event loop never stopped `GAP` ms;
 * - crashes: every sequence of two of `S`, `T`, `A` (9), in a process killed once its second op is asked and its
 *   commit's first pause has begun, and in one killed once its first op is answered: everything it was told is on the
 *   file;
 * - coverage (shapes.ts's `Coverage`): each op kind asked while a commit was in flight, `S` and `T` asked while the
 *   file was busy, and a crash shape killed with an op unanswered and one with an op answered;
 * - `SHEM_PROPERTY_FAST=1` (`npm test`): each op alone, each of `S`, `T`, `A`, `X` asked behind its own kind's commit
 *   in flight, `S` and `T` behind the busy file, `S` behind `T` and `T` behind `S` (13), and three crash shapes, each
 *   kind first once and second once (`ST`, `TA`, `AS`): every coverage class still reached.
 *
 * Bounds. `SLOW` 300 ms a commit; the loop's worst gap with no commit on it was 18 to 57 ms under load (ticket 113's
 * measurement), so `GAP`, half a commit's pause (150 ms), is 2.6 times that, and a commit made on the loop stops it
 * twice that. A shape's ops wait on at most six slow commits and one hold (2.0 s alone; measured 1.4 s at most): each
 * shape's deadline is the test runner's rule for a silence, three times that by 1.7, stretched by the load per core.
 * A crash shape's process waits on its start and three slow commits (3 s alone; measured 1.1 s): the same rule.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { availableParallelism, loadavg, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cause, Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import { Coverage, dimension, fastMode } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"
import type * as SqliteThread from "../src/sqlite-thread.js"
import { tempDir } from "./temp.js"

const SLOW = 300, GAP = SLOW / 2, APART = 40, HOLD = 200
const stretch = () => Math.max(1, loadavg()[0]! / availableParallelism())
const shapeDeadline = () => Math.round(3 * 2_000 * 1.7 * stretch())
const crashDeadline = () => Math.round(3 * 3_000 * 1.7 * stretch())

type Op = "S" | "T" | "A" | "X" | "B"
const seqs = (alphabet: ReadonlyArray<Op>, n: number): Array<Array<Op>> => n === 0 ? [[]] : seqs(alphabet, n - 1).flatMap((s) => alphabet.map((o) => [...s, o]))
const fast = fastMode()
const allShapes: Array<Array<Op>> = [
  ...seqs(["S", "T", "A", "X", "B"], 1), ...seqs(["S", "T", "A", "X", "B"], 2), ...seqs(["S", "T", "A", "X"], 3),
  ...[0, 1, 2].flatMap((at) => seqs(["S", "T"], 2).map((rest) => [...rest.slice(0, at), "B" as Op, ...rest.slice(at)]))
]
assert.equal(allShapes.length, 106)
const FAST = ["S", "T", "A", "X", "B", "SS", "TT", "AA", "XX", "BS", "BT", "ST", "TS"]
const shapes = fast ? allShapes.filter((x) => FAST.includes(x.join(""))) : allShapes
assert.equal(shapes.length, fast ? FAST.length : 106)
const crashShapes = fast ? [["S", "T"], ["T", "A"], ["A", "S"]] as Array<Array<Op>> : seqs(["S", "T", "A"], 2)
const inFlight = dimension("asked while a commit was in flight", ["S", "T", "A", "X"] as const)
const busyFile = dimension("asked while the file was busy", ["S", "T"] as const)
const crashed = dimension("at the kill", ["an op unanswered", "an op answered"] as const)
const coverage = new Coverage("commit thread", [inFlight, busyFile, crashed])

const opened = new Map<string, SqliteThread.Connection>()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { opened: (path: string, db: SqliteThread.Connection) => { opened.set(path, db) } }
const storage = (file: string, scope: Scope.Scope) => Layer.buildWithScope(Layer.mergeAll(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)), scope)
  .pipe(Effect.map((ctx) => ({ sql: Context.get(ctx, SqlClient.SqlClient), store: Context.get(ctx, ShemProvider.Store), db: opened.get(file)! })),
    // (the build's own commits landed, so a test's hook asked of the connection next finds nothing in flight)
    Effect.tap(({ db }) => Effect.promise(() => db.idle())))
const read = (file: string) => {
  const db = new DatabaseSync(file)
  try {
    const actors = new Map((db.prepare("select id, snapshot from shem_actors").all() as Array<{ id: string; snapshot: string }>).map((r) => [r.id, r.snapshot]))
    let rows = new Set<number>()
    try { rows = new Set((db.prepare("select k from t").all() as Array<{ k: number }>).map((r) => r.k)) } catch { /* (no table yet) */ }
    return { actors, rows }
  } finally { db.close() }
}
/** Another process holding `file`'s write lock `ms`, from once it says so. */
const holder = (file: string, ms: number) => new Promise<() => Promise<void>>((resolve) => {
  const p = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 5000")
    db.exec("begin immediate"); console.log("held")
    setTimeout(() => { db.exec("rollback"); db.close(); process.exit(0) }, ${ms})`], { stdio: ["ignore", "pipe", "inherit"] })
  p.stdout!.once("data", () => resolve(() => new Promise((r) => { if (p.exitCode !== null) return r(); p.once("exit", () => r()) })))
})

/** One op `o`, the `i`th of its shape: what it makes, as an Effect, and what it leaves on the file. */
const opOf = (o: Exclude<Op, "B">, i: number, sql: SqlClient.SqlClient, store: ShemProvider.Store["Service"]) => {
  switch (o) {
    case "S": return { run: store.save(`p/s${i}`, `v${i}`), actor: [`p/s${i}`, `v${i}`] as const, row: undefined, refused: false }
    case "T": return { run: sql.withTransaction(sql.unsafe("insert into t (k) values (?)", [i])), actor: undefined, row: i, refused: false }
    case "A": return { run: sql.unsafe("insert into t (k) values (?)", [i]), actor: undefined, row: i, refused: false }
    case "X": return {
      run: sql.withTransaction(Effect.gen(function* () {
        yield* sql.unsafe("insert into t (k) values (?)", [i])
        yield* store.save(`p/x${i}`, `own${i}`)
        return yield* Effect.fail("refused")
      })),
      actor: [`p/x${i}`, `own${i}`] as const, row: undefined, refused: true
    }
  }
}

// (a crash shape's process: its ops asked, each saying "asked i" and "answered i")
const at = process.argv.indexOf("--crash")
if (at >= 0) {
  const shape = process.argv[at + 1]!.split("") as Array<Exclude<Op, "B">>
  const file = process.argv[at + 2]!
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const { sql, store, db } = yield* storage(file, yield* Effect.scope)
    yield* sql.unsafe("create table if not exists t (k integer primary key)")
    db.slowCommits(SLOW, SLOW)
    const fibers = []
    for (const [i, o] of shape.entries()) {
      console.log(`asked ${i}`)
      fibers.push(yield* Effect.forkScoped(Effect.andThen(Effect.exit(opOf(o, i, sql, store).run), Effect.sync(() => console.log(`answered ${i}`)))))
      yield* Effect.sleep(`${APART} millis`)
    }
    yield* Fiber.joinAll(fibers)
  })))
  process.exit(0)
}

let failed = false
const check = async (name: string, body: () => Promise<string>) => {
  try { console.log(`ok - ${name} (${await body()})`) } catch (e) {
    failed = true
    console.log(`not ok - ${name}\n  ${(e instanceof Error ? e.message : String(e)).split("\n").slice(0, 14).join("\n  ")}`)
  }
}
const dir = tempDir(join(tmpdir(), "shem-cluster-properties-commit-thread-"))

await check(`CTP1 every op of ${shapes.length} shapes answered, durable once answered, the file what they make, the event loop free`, async () => {
  let worstGap = 0, n = 0
  for (const shape of shapes) {
    const file = join(dir, `s${n++}.db`)
    const label = shape.join("")
    // (how far it has got: its silence is one shape's, not the whole pass's)
    console.log(`# CTP1 ${n} of ${shapes.length}: ${label}`)
    const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(Effect.gen(function* () {
      const { sql, store, db } = yield* storage(file, yield* Effect.scope)
      yield* sql.unsafe("create table t (k integer primary key)")
      db.slowCommits(SLOW, 0)
      let last = performance.now(), gap = 0
      const tick = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 10)
      const fibers: Array<Fiber.Fiber<void, unknown>> = []
      const releases: Array<() => Promise<void>> = []
      let busy = false
      for (const [i, o] of shape.entries()) {
        if (o === "B") { releases.push(yield* Effect.promise(() => holder(file, HOLD))); busy = true; setTimeout(() => { busy = false }, HOLD); continue }
        const op = opOf(o, i, sql, store)
        if (db.pending) coverage.see(inFlight.name, o)
        if (busy && (o === "S" || o === "T")) coverage.see(busyFile.name, o)
        fibers.push(yield* Effect.forkScoped(Effect.gen(function* () {
          const x = yield* Effect.exit(op.run)
          if (Exit.isFailure(x)) {
            const why = Cause.squash(x.cause)
            assert.ok(op.refused && why === "refused", `${label}: op ${i} (${o}) failed: ${Cause.pretty(x.cause).split("\n")[0]}`)
            return
          }
          assert.ok(!op.refused, `${label}: op ${i} (${o}), which rolls back, succeeded`)
          // (told it was written: on the file, as another process reads it now)
          const now = read(file)
          if (op.actor !== undefined) assert.equal(now.actors.get(op.actor[0]), op.actor[1], `${label}: op ${i} (${o}) was answered before its write was on the file`)
          if (op.row !== undefined) assert.ok(now.rows.has(op.row), `${label}: op ${i} (${o}) was answered before its row was on the file`)
          if (o === "S") assert.equal(store.load(op.actor![0]), op.actor![1], `${label}: the store read op ${i}'s write otherwise`)
        })))
        yield* Effect.sleep(`${APART} millis`)
        // (asked, its commit in flight a pause long, the store reads its own write)
        if (o === "S") {
          assert.ok(db.pending || busy, `${label}: the control: op ${i}'s commit was neither in flight nor behind the busy file ${APART} ms after it was asked`)
          const r = store.load(`p/s${i}`)
          assert.equal(r, `v${i}`, `${label}: while op ${i} waited, the store read ${String(r)}`)
        }
      }
      for (const f of fibers) yield* Fiber.join(f)
      for (const r of releases) yield* Effect.promise(r)
      // (settled: the rolled-back transactions' own store writes, made again, each awaited, and the last commit landed)
      for (const [i, o] of shape.entries()) { const w = o === "X" ? store.waiting!(`p/x${i}`) : undefined; if (w !== undefined) yield* w }
      yield* Effect.promise(() => db.idle())
      clearInterval(tick)
      gap = Math.max(gap, performance.now() - last)
      worstGap = Math.max(worstGap, gap)
      assert.ok(gap < GAP, `${label}: the event loop stopped for ${Math.round(gap)} ms`)
      db.slowCommits(0, 0)
      const end = read(file)
      for (const [i, o] of shape.entries()) {
        if (o === "B") continue
        const op = opOf(o, i, sql, store)
        if (op.actor !== undefined) assert.equal(end.actors.get(op.actor[0]), op.actor[1], `${label}: at the end, op ${i} (${o})'s store write is not on the file`)
        if (op.row !== undefined) assert.ok(end.rows.has(op.row), `${label}: at the end, op ${i} (${o})'s row is not on the file`)
        if (o === "X") assert.ok(!end.rows.has(i), `${label}: op ${i} (X) rolled back, and its row is on the file`)
      }
    }), `${shapeDeadline()} millis`))))
    if (Exit.isFailure(exit)) throw new Error(`${label}: ${Cause.pretty(exit.cause).split("\n").slice(0, 6).join(" | ")}`)
  }
  return `${shapes.length} shapes; worst gap ${Math.round(worstGap)} ms`
})

await check(`CTP2 a process killed with commits in flight, in each of ${crashShapes.length} shapes, loses nothing it was told`, async () => {
  let unanswered = 0
  for (const shape of crashShapes) for (const when of ["early", "after an answer"] as const) {
    const label = `${shape.join("")} killed ${when}`
    console.log(`# CTP2 ${label}`)
    const file = join(dir, `c-${shape.join("")}-${when === "early" ? "e" : "a"}.db`)
    const told = await new Promise<Set<number>>((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--crash", shape.join(""), file], { stdio: ["ignore", "pipe", "inherit"] })
      let out = ""
      let armed = false
      const deadline = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`${label}: the process did not reach its second op within its deadline`)) }, crashDeadline())
      child.stdout!.on("data", (d) => {
        out += String(d)
        // (killed once the second op is asked and the commits' first pause has begun; or once the first op is answered,
        // the second's commit still to land)
        if (!armed && when === "early" && out.includes("asked 1")) { armed = true; setTimeout(() => child.kill("SIGKILL"), SLOW / 2) }
        if (!armed && when === "after an answer" && out.includes("asked 1") && out.includes("answered 0")) { armed = true; child.kill("SIGKILL") }
      })
      child.on("exit", () => {
        clearTimeout(deadline)
        resolve(new Set([...out.matchAll(/answered (\d+)/g)].map((m) => Number(m[1]))))
      })
    })
    const end = read(file)
    for (const i of told) {
      const o = shape[i]!
      if (o === "S") assert.equal(end.actors.get(`p/s${i}`), `v${i}`, `${label}: op ${i} (S) was told it was written, and is not on the file`)
      else assert.ok(end.rows.has(i), `${label}: op ${i} (${o}) was told it was written, and is not on the file`)
    }
    unanswered += shape.length - told.size
    if (told.size < shape.length) coverage.see(crashed.name, "an op unanswered")
    if (told.size > 0) coverage.see(crashed.name, "an op answered")
  }
  return `${crashShapes.length} shapes, each killed early and after an answer, ${unanswered} op(s) unanswered at the kill`
})

const covered = coverage.report()
process.exit(failed || !covered ? 1 : 0)

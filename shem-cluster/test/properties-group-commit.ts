/**
 * Property suite: the group commit (shem-cluster.ts, `connectionOf`) answers each write, and leaves the file, as making
 * the same writes one by one does. A sequence of writes is queued on a process's connection behind another process's
 * write lock, so that they run as one group (or more, past `GROUP_MAX`); the same sequence is then made on a fresh
 * file one at a time by `node:sqlite` itself, each its own `BEGIN`, `SAVEPOINT` and `COMMIT` or `ROLLBACK`, with no
 * provider in between (the provider's own one-by-one path is a group of one, so it is no reference). Each write's
 * answer (what it saw, or how it failed) and the rows left must agree.
 *
 * Shapes (shapes.ts): a sequence's length (1, 2, 5, 12, and 40, past a group's 32), where its failures fall (none,
 * the first, a middle one, the last, every other), and the kind of each write: a transaction that succeeds (writing
 * a row with the count of rows it saw), one whose effect fails after its write, one failing on a constraint, one
 * whose nested transaction fails and is caught (its savepoint rolled back, the outer one going on), a write outside a
 * transaction that succeeds, and one that fails on a constraint. A failure position puts a failing kind there; the
 * other writes' kinds are drawn so that every kind is generated; the coverage report fails if one never was.
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_FAST=1` (each length and position once: `npm test`).
 */
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { combinations, Coverage, dimension, fastMode, pick, rng, seedOf } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"
import { walCommits } from "./gates.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-properties-group-commit-"))
const KINDS = ["tx ok", "tx fails", "tx constraint", "tx nested rolled back", "statement ok", "statement constraint"] as const
type Kind = typeof KINDS[number]
const FAILING: ReadonlyArray<Kind> = ["tx fails", "tx constraint", "statement constraint"]
const lengths = dimension("length", ["1", "2", "5", "12", "40"] as const)
const positions = dimension("failures", ["none", "first", "middle", "last", "every other"] as const)
const kinds = dimension("kind", KINDS)
// (whether the grouped run made fewer commits than writes: it did group, so the comparison is not vacuous)
const grouping = dimension("grouped", ["fewer commits than writes"] as const)
const coverage = new Coverage("group commit", [lengths, positions, kinds, grouping])
const seed = Number(process.env.SHEM_PROPERTY_SEED ?? seedOf("group-commit"))
const r = rng(seed)
const REPEATS = fastMode() ? 1 : 3

/** The sequence for a length and a failure position: failing kinds where the position says, the rest drawn. */
const sequence = (n: number, at: string): Array<Kind> => {
  const fails = new Set<number>(at === "first" ? [0] : at === "middle" ? [Math.floor(n / 2)] : at === "last" ? [n - 1] : at === "every other" ? Array.from({ length: n }, (_, i) => i).filter((i) => i % 2 === 1) : [])
  const passing = KINDS.filter((k) => !FAILING.includes(k))
  return Array.from({ length: n }, (_, i) => fails.has(i) ? pick(r, FAILING) : pick(r, passing))
}
/** Write `i` of kind `k`: answers what it saw (the rows' count, as it wrote), or fails. */
const write = (sql: SqlClient.SqlClient, i: number, k: Kind): Effect.Effect<number, unknown> => {
  const count = Effect.map(sql.unsafe<{ n: number }>("select count(*) as n from t"), (x) => Number(x[0]!.n))
  const insert = (key: number, seen: number) => sql.unsafe("insert into t (k, seen) values (?, ?)", [key, seen])
  switch (k) {
    case "tx ok": return sql.withTransaction(Effect.gen(function* () { const n = yield* count; yield* insert(1000 + i, n); return n }))
    case "tx fails": return sql.withTransaction(Effect.gen(function* () { const n = yield* count; yield* insert(1000 + i, n); return yield* Effect.fail("refused") }))
    // (row 1 is there from the start: writing it again breaks the key)
    case "tx constraint": return sql.withTransaction(Effect.gen(function* () { const n = yield* count; yield* insert(2000 + i, n); yield* insert(1, n); return n }))
    case "tx nested rolled back": return sql.withTransaction(Effect.gen(function* () {
      const n = yield* count
      yield* Effect.ignore(sql.withTransaction(Effect.andThen(insert(3000 + i, n), Effect.fail("inner"))))
      yield* insert(1000 + i, n)
      return n
    }))
    case "statement ok": return Effect.as(sql.unsafe("insert into t (k, seen) values (?, (select count(*) from t))", [1000 + i]), -1)
    case "statement constraint": return Effect.as(sql.unsafe("insert into t (k, seen) values (1, 0)"), -1)
  }
}
const fresh = (name: string) => {
  const file = join(dir, name)
  const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table t (k integer primary key, seen integer not null)"); db.exec("insert into t values (1, 0)"); db.close()
  return file
}
const rowsOf = (file: string) => { const db = new DatabaseSync(file); try { return db.prepare("select k, seen from t order by k").all().map((x) => `${x.k}:${x.seen}`).join(" ") } finally { db.close() } }
const clientOn = (file: string, scope: Scope.Scope) => Effect.map(Layer.buildWithScope(ShemCluster.sqliteClient(file), scope), (ctx) => Context.get(ctx as Context.Context<SqlClient.SqlClient>, SqlClient.SqlClient))
const told = (x: Exit.Exit<number, unknown>) => Exit.isSuccess(x) ? `saw ${x.value}` : String(x.cause).includes("refused") ? "refused" : /UNIQUE|constraint/i.test(String(x.cause)) ? "constraint" : `failed ${String(x.cause).split("\n")[0]}`
/** Another process holding the file's write lock until told to let go (its stdin closed). */
const holding = (file: string) => Effect.acquireRelease(Effect.callback<ReturnType<typeof spawn>>((resume) => {
  const p = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 5000")
    db.exec("begin immediate"); db.exec("create table if not exists held (x)"); console.log("held")
    process.stdin.on("end", () => { db.exec("commit"); db.close(); process.exit(0) }); process.stdin.resume()`], { stdio: ["pipe", "pipe", "inherit"] })
  p.stdout!.once("data", () => resume(Effect.succeed(p)))
}), (p) => Effect.sync(() => { if (p.exitCode === null) p.kill("SIGKILL") }))
const letGo = (p: ReturnType<typeof spawn>) => Effect.callback<void>((resume) => { p.once("exit", () => resume(Effect.void)); p.stdin!.end() })

/** The sequence made one by one on `file` by `node:sqlite` alone: what each write answers. */
const reference = (file: string, seq: ReadonlyArray<Kind>): Array<string> => {
  const db = new DatabaseSync(file)
  const count = () => Number((db.prepare("select count(*) as n from t").get() as { n: number }).n)
  const insert = (key: number, seen: number) => db.prepare("insert into t (k, seen) values (?, ?)").run(key, seen)
  const tx = (body: () => string): string => {
    db.exec("begin immediate")
    try { const a = body(); db.exec("commit"); return a } catch (e) { db.exec("rollback"); return e === "refused" ? "refused" : /UNIQUE|constraint/i.test(String(e)) ? "constraint" : `failed ${String(e)}` }
  }
  try {
    return seq.map((k, i) => {
      switch (k) {
        case "tx ok": return tx(() => { const n = count(); insert(1000 + i, n); return `saw ${n}` })
        case "tx fails": return tx(() => { const n = count(); insert(1000 + i, n); throw "refused" })
        case "tx constraint": return tx(() => { const n = count(); insert(2000 + i, n); insert(1, n); return `saw ${n}` })
        case "tx nested rolled back": return tx(() => {
          const n = count()
          db.exec("savepoint inner"); insert(3000 + i, n); db.exec("rollback to inner"); db.exec("release inner")
          insert(1000 + i, n)
          return `saw ${n}`
        })
        case "statement ok": db.prepare("insert into t (k, seen) values (?, (select count(*) from t))").run(1000 + i); return "saw -1"
        case "statement constraint": try { db.exec("insert into t (k, seen) values (1, 0)"); return "saw -1" } catch (e) { return /UNIQUE|constraint/i.test(String(e)) ? "constraint" : `failed ${String(e)}` }
      }
    })
  } finally { db.close() }
}

let cases = 0, failures = 0
const one = (seq: ReadonlyArray<Kind>) => Effect.scoped(Effect.gen(function* () {
  const id = ++cases
  // (grouped: queued behind another process's lock, then let go)
  const g = fresh(`g${id}.db`)
  const gsql = yield* clientOn(g, yield* Effect.scope)
  // (a first write, so the write-ahead log exists before its commits are counted from it)
  yield* gsql.unsafe("create table if not exists warm (x)")
  const commits = walCommits(`${g}-wal`)
  commits()
  const other = yield* holding(g)
  const fibers: Array<Fiber.Fiber<number, unknown>> = []
  for (let i = 0; i < seq.length; i++) fibers.push(yield* Effect.forkScoped(write(gsql, i, seq[i]!)))
  yield* Effect.sleep("50 millis")
  yield* letGo(other)
  const grouped: Array<string> = []
  for (const f of fibers) grouped.push(told(yield* Fiber.await(f)))
  // (less the holder's own commit)
  const made = commits() - 1
  if (made < 0) { failures++; console.log(`  case ${id}: the holder's commit was not counted`) }
  else if (made < seq.length) coverage.see("grouped", "fewer commits than writes")
  else if (seq.length >= 5) { failures++; console.log(`  case ${id} [${seq.join(", ")}]: ${seq.length} queued writes took ${made} commits, not fewer`) }
  // (one by one, by SQLite itself)
  const s = fresh(`s${id}.db`)
  const single = reference(s, seq)
  const same = grouped.join(",") === single.join(",") && rowsOf(g) === rowsOf(s)
  if (!same) {
    failures++
    console.log(`  case ${id} [${seq.join(", ")}]:\n    grouped:    ${grouped.join(",")}\n    one by one: ${single.join(",")}\n    rows grouped:    ${rowsOf(g)}\n    rows one by one: ${rowsOf(s)}`)
  }
}))

await Effect.runPromise(Effect.gen(function* () {
  for (const row of combinations([lengths, positions])) {
    for (let rep = 0; rep < REPEATS; rep++) {
      const seq = sequence(Number(row.length), row.failures!)
      coverage.saw(row)
      for (const k of seq) coverage.see("kind", k)
      yield* one(seq)
    }
  }
}))
// (a kind the draws missed: one sequence holding every kind, so none is left ungenerated by chance)
await Effect.runPromise(Effect.gen(function* () { for (const k of KINDS) coverage.see("kind", k); yield* one([...KINDS]) }))
console.log(failures === 0 ? `ok - group commit: ${cases} generated sequences answered and left the file as one by one (seed ${seed})` : `not ok - group commit: ${failures} of ${cases} sequences differ from one by one (seed ${seed})`)
const covered = coverage.report()
process.exit(failures === 0 && covered ? 0 : 1)

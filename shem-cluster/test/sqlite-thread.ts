/**
 * The SQLite file's connection on a thread of its own (shem-cluster `sqlite-thread.ts`, `sqlite-worker.ts`; ticket
 * 113): a statement is asked synchronously, the asker waiting on a shared flag for the thread's answer, posted on a
 * port.
 * - ST1 the handshake holds at its slow moments, each forced (`quirks`), every answer the one asked for:
 *   - `lateNotify`: the thread's notify of an answer made late, after the asker has taken it and asked again: the
 *     asker, woken by it with its flag still down, waits on (it read no answer, and called the thread ended: under
 *     load, one process in 16 of 8 making 400,000 statements each);
 *   - `lateReply`: an answer late into its port after the flag is raised: the asker takes it once it is there (the
 *     same failure; measured late by 13 to 38 µs);
 *   - `lateRequest`: a request late into its port after it is counted: the thread takes it once it is there (it slept
 *     with a request asked, a hang).
 * - ST2 its answers and failures are `node:sqlite`'s: rows, values as arrays, integers as BigInts, a run's changes, a
 *   statement's columns, a constraint's failure with its codes, and SQLITE_BUSY's (the code `isBusy` reads).
 * - ST3 a commit asked with `later` is answered once it has run, the event loop free meanwhile; another statement asked
 *   while it is in flight is refused (`Busy`), never waited for.
 * - ST4 the thread's end is told: a commit in flight fails, and a statement asked fails, "thread ended", never waits.
 * - ST5 the thread starts as its process runs: in a process run with `--input-type=module -e` (as lock-turn's other
 *   process is), whose options a thread refuses and failed with before its own code ran, its asker waiting for ever,
 *   a connection opens and answers; and a thread that cannot open its file says so, its opener never waiting.
 * - ST6 a database in memory, which syncs nothing, is opened on the asker's own thread (`inline`), as the provider
 *   opens one: no thread's hop for each statement (a statement 8.6 µs on a thread, 3.3 µs here), whose cost under
 *   load made pre-read's states in memory say nothing for 4.4 s; a file's connection is on a thread of its own.
 *
 * Each case of ST1 runs in a process of its own (`--case`), so a hang is that process's, ended at its deadline:
 * 200 statements, each quirk 2 ms, take 0.6 s alone at most (measured 0.45 s); the deadline is the test runner's rule
 * for a file's silence, three times that by 1.7 (3.1 s), stretched by the load per core as the runner stretches it.
 * ST5's process waits on its own start and its thread's (0.4 s alone at most, measured 0.2 s): the same rule, with
 * 1,000 ms for what it waits on alone.
 *
 * The thread-start bound ST5 meets (`START` in `sqlite-thread.ts`, 10 s) bounds only a thread that will never start,
 * such as one given options it refuses. What a start waits on is the thread's creation, the load of
 * `sqlite-worker.js` and the process's preloads, and the file's open, which reads its header and takes no lock and
 * makes no sync. Measured: 14 ms median and 19 ms at most at load 8 on 32 cores; 17 ms median at load 18 and 77 ms at
 * most at load 14, beside the full suite. A bound near those, one that merely passes here, would fail a healthy start
 * slowed by heavier load (page faults, a disk queue for the module's read), which is not a defect. 10 s is about 130 times the worst start
 * measured, and under a lease (15 s), so a thread that never starts is reported as that, by the open, before anything
 * the process would hold could lapse.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { availableParallelism, loadavg, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Layer } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as ShemCluster from "../src/shem-cluster.js"
import * as SqliteThread from "../src/sqlite-thread.js"
import { tempDir } from "./temp.js"

const STATEMENTS = 200, QUIRK = 2
/** What a case's process waits on, alone, at most (ms): its statements, each one quirk late. */
const ALONE = 600
const deadline = () => Math.round(3 * ALONE * 1.7 * Math.max(1, loadavg()[0]! / availableParallelism()))

const at = process.argv.indexOf("--case")
if (at >= 0) {
  // (a case: its statements asked one after another, each answer checked to be its own)
  const which = process.argv[at + 1]! as "lateNotify" | "lateReply" | "lateRequest"
  const c = SqliteThread.open(":memory:")
  c.exec("create table x (k integer primary key)")
  c.quirks({ lateNotify: which === "lateNotify" ? QUIRK : 0, lateReply: which === "lateReply" ? QUIRK : 0, lateRequest: which === "lateRequest" ? QUIRK : 0 })
  const s = c.prepare("select ? as k")
  for (let i = 0; i < STATEMENTS; i++) {
    const got = (s.get(i) as { k: number }).k
    if (got !== i) { console.log(`answered ${got} for ${i}`); process.exit(1) }
  }
  c.quirks({ lateNotify: 0, lateReply: 0, lateRequest: 0 })
  c.close()
  console.log(`made ${STATEMENTS}`)
  process.exit(0)
}

let failed = false
const check = async (name: string, body: () => Promise<string> | string) => {
  try { console.log(`ok - ${name} (${await body()})`) } catch (e) {
    failed = true
    console.log(`not ok - ${name}\n  ${(e instanceof Error ? e.message : String(e)).split("\n").slice(0, 12).join("\n  ")}`)
  }
}
const dir = tempDir(join(tmpdir(), "shem-cluster-sqlite-thread-"))

await check("ST1 the handshake holds at its slow moments, each answer the one asked for", () => {
  const said: Array<string> = []
  for (const which of ["lateNotify", "lateReply", "lateRequest"]) {
    const ms = deadline()
    const t = performance.now()
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--case", which], { encoding: "utf8", timeout: ms })
    const took = Math.round(performance.now() - t)
    const out = `${r.stdout}${r.stderr}`.trim()
    assert.ok(r.signal === null, `${which}: no answer within its deadline, ${ms} ms (a hang): ${out.slice(0, 300)}`)
    assert.ok(r.status === 0 && out.includes(`made ${STATEMENTS}`), `${which}: ${out.slice(0, 600)}`)
    said.push(`${which} ${took} ms`)
  }
  return said.join(", ")
})

await check("ST2 its answers and failures are node:sqlite's", () => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const file = join(dir, "st2.db")
  const c = SqliteThread.open(file)
  const d = new DatabaseSync(join(dir, "st2-here.db"))
  for (const db of [c, d] as const) {
    db.exec("pragma journal_mode = wal")
    db.exec("create table t (k integer primary key, v text not null unique, n integer)")
  }
  const both = <A>(f: (db: { prepare: (sql: string) => any; exec: (sql: string) => void }) => A): [A, A] => [f(c as never), f(d as never)]
  const failure = (f: () => unknown) => { try { f(); return "none" } catch (e) { const x = e as { code?: unknown; errcode?: unknown; errstr?: unknown; message?: unknown }; return JSON.stringify([x.code, x.errcode, x.errstr, x.message]) } }
  const [a, b] = both((db) => {
    const ins = db.prepare("insert into t (v, n) values (?, ?)")
    const runs = [ins.run("a", 1), ins.run("b", 9007199254740993n)].map((r: { changes: unknown; lastInsertRowid: unknown }) => [r.changes, r.lastInsertRowid])
    const sel = db.prepare("select k, v, n from t order by k")
    // (an integer past 2^53 read as a number fails, as BigInt it answers)
    const tooLarge = failure(() => sel.all())
    sel.setReadBigInts(true)
    const big = sel.all()
    sel.setReadBigInts(false)
    const small = db.prepare("select k, v, n from t where k = 1")
    const rows = small.all()
    small.setReturnArrays(true)
    const arrays = small.all()
    small.setReturnArrays(false)
    const one = db.prepare("select v from t where k = ?").get(2)
    const none = db.prepare("select v from t where k = ?").get(99)
    const columns = db.prepare("delete from t where k = 0").columns().length
    const constraint = failure(() => ins.run("a", 2))
    const syntax = failure(() => db.exec("selec 1"))
    return JSON.stringify({ runs, tooLarge, rows, big, arrays, one, none, columns, constraint, syntax }, (_k, v) => typeof v === "bigint" ? `${v}n` : v)
  })
  assert.equal(a, b, "the thread's answers differ from node:sqlite's")
  // (SQLITE_BUSY: another connection holding the write lock, a begin with no busy timeout)
  const other = new DatabaseSync(file)
  other.exec("begin immediate")
  c.exec("pragma busy_timeout = 0")
  const busy = failure(() => c.exec("begin immediate"))
  other.exec("rollback"); other.close()
  assert.ok(((JSON.parse(busy)[1] as number) & 0xff) === 5, `the thread's SQLITE_BUSY: ${busy}`)
  c.close(); d.close()
  return "rows, arrays, BigInts, changes, columns, a constraint's failure, SQLITE_BUSY"
})

await check("ST3 a commit asked later is answered once it has run, the event loop free meanwhile, and nothing else is asked meanwhile", async () => {
  const file = join(dir, "st3.db")
  const c = SqliteThread.open(file)
  c.exec("pragma journal_mode = wal")
  c.exec("create table t (k integer primary key)")
  const SLOW = 400
  c.slowCommits(SLOW, 0)
  c.exec("begin immediate")
  c.exec("insert into t values (1)")
  let ticks = 0
  const tick = setInterval(() => { ticks++ }, 10)
  const t = performance.now()
  const done = c.later("commit")
  assert.ok(c.pending, "the commit was not in flight")
  let refused: unknown
  try { c.exec("select 1") } catch (e) { refused = e }
  assert.ok(refused instanceof SqliteThread.Busy, `a statement asked while the commit was in flight was not refused: ${String(refused)}`)
  await done
  clearInterval(tick)
  const took = performance.now() - t
  c.slowCommits(0, 0)
  assert.ok(took >= SLOW, `the control: the commit was answered after ${Math.round(took)} ms, before its ${SLOW} ms pause`)
  // (the loop free: at a tick each 10 ms, at least a quarter of them over the pause, the rest left to the load)
  assert.ok(ticks >= SLOW / 10 / 4, `the event loop ticked ${ticks} times in the ${Math.round(took)} ms the commit took`)
  assert.equal(c.isTransaction, false, "the transaction is still open after its commit")
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const other = new DatabaseSync(file)
  const n = (other.prepare("select count(*) as n from t").get() as { n: number }).n
  other.close(); c.close()
  assert.equal(n, 1, "the commit did not land")
  return `${Math.round(took)} ms, ${ticks} ticks`
})

await check("ST4 the thread's end is told: a commit in flight and a statement asked after it fail, never wait", async () => {
  const c = SqliteThread.open(join(dir, "st4.db"))
  c.exec("create table t (k integer primary key)")
  // (the thread ended from inside: a statement asked of it that ends it, as a fatal failure would)
  c.slowCommits(200, 0)
  c.exec("begin immediate")
  const inFlight = c.later("commit")
  ;(c as unknown as { readonly terminateForTesting: () => void }).terminateForTesting()
  const e1 = await inFlight.then(() => undefined, (e) => e)
  assert.ok(e1 instanceof Error && /thread ended/.test(e1.message), `the commit in flight ended ${String(e1)}`)
  let e2: unknown
  try { c.exec("select 1") } catch (e) { e2 = e }
  assert.ok(e2 instanceof Error && /closed|thread ended/.test(e2.message), `a statement asked after the end: ${String(e2)}`)
  return `${(e1 as Error).message}; then ${(e2 as Error).message}`
})

await check("ST5 the thread starts as its process runs, and one that cannot start says so", () => {
  const ms = Math.round(3 * 1_000 * 1.7 * Math.max(1, loadavg()[0]! / availableParallelism()))
  const provider = fileURLToPath(new URL("../src/sqlite-thread.js", import.meta.url))
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import * as S from ${JSON.stringify(provider)}
    console.log(process.execArgv.includes("--input-type=module") ? "with --input-type" : "without --input-type")
    try { const c = S.open(${JSON.stringify(join(dir, "st5.db"))}); console.log("answered " + c.prepare("select 41 + 1 as n").get().n); c.close() }
    catch (e) { console.log("failed: " + e.message) }`], { encoding: "utf8", timeout: ms })
  const out = `${r.stdout}${r.stderr}`.trim()
  assert.ok(r.signal === null, `a process run with --input-type did not answer within its deadline, ${ms} ms (a hang): ${out.slice(0, 300)}`)
  assert.ok(out.includes("with --input-type"), `the control: the process ran ${out.slice(0, 300)}`)
  assert.ok(out.includes("answered 42"), `a process run with --input-type answered: ${out.slice(0, 600)}`)
  let e: unknown
  const t = performance.now()
  try { SqliteThread.open(join(dir, "no-such-dir", "st5.db")) } catch (x) { e = x }
  const took = Math.round(performance.now() - t)
  assert.ok(e instanceof Error && /ended before it started: the thread could not open/.test(e.message), `a file that cannot be opened: ${String(e)}`)
  return `--input-type: answered; a file that cannot be opened, in ${took} ms: ${e.message.split("\n")[0]}`
})

await check("ST6 a database in memory is opened on the asker's thread, a file on a thread of its own", async () => {
  const m = SqliteThread.open(":memory:", { inline: true })
  assert.equal(m.threaded, false, "a database in memory was opened on a thread of its own")
  m.exec("create table t (k integer primary key)")
  m.exec("begin immediate")
  m.prepare("insert into t (k) values (?)").run(1)
  await m.later("commit")
  assert.equal((m.prepare("select count(*) as n from t").get() as { n: number }).n, 1)
  m.close()
  // (as the provider opens each: its `opened` hook hands over the connection)
  const opened = new Map<string, SqliteThread.Connection>()
  const hooks = globalThis as { [k: symbol]: unknown }
  hooks[Symbol.for("shem/cluster/testing")] = { opened: (path: string, db: SqliteThread.Connection) => { opened.set(path, db) } }
  const file = join(dir, "st6.db")
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      for (const path of [":memory:", file]) {
        const ctx = yield* Layer.build(ShemCluster.sqliteClient(path))
        yield* Context.get(ctx, SqlClient.SqlClient).unsafe("select 1")
      }
    })))
  } finally { delete hooks[Symbol.for("shem/cluster/testing")] }
  assert.equal(opened.get(":memory:")?.threaded, false, "the provider opened a database in memory on a thread of its own")
  assert.equal(opened.get(file)?.threaded, true, "the control: the provider opened a file on the asker's thread")
  return "in memory: the asker's thread; a file: its own"
})

process.exit(failed ? 1 : 0)

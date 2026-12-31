/**
 * Ticket 57 (one SQLite file, several processes): `ShemProvider.sqliteStore` waits for another process's lock on its
 * file instead of failing. Two `shem` commands on one store (`submit | attach`, or `serve` and a command beside it) each
 * open the file; before the fix the store set no busy timeout, so a write that met another connection's lock failed at
 * once with "database is locked" (seen as a flaky `cli` test under a loaded `npm test`; 15 of 18 processes failed when
 * six saved to one file together).
 *
 * Ticket 304: a write that meets the lock is tried again until it is made, and no try blocks the event loop. Under a
 * loaded `npm test` (t300-land3) two of six processes saving at once failed "database is locked": SQLite lets waiting
 * writers in by polling, with no queue, and one save was starved past its five seconds while the others went on
 * committing. The file is now in WAL mode; a write's connection has busy timeout 0, and a try that meets the lock is
 * tried again after a pause the event loop runs in (`Effect.sleep`). Its reads, on a connection of their own, never
 * wait on a writer; they wait, up to 500 ms (the guide's bound), only for a connection rebuilding the WAL's index.
 *
 * Case (2) is set by a latch, not a race: a holder process takes the file's write lock (`begin immediate`) and keeps
 * it until each of six savers has met it once (the test hook `shem/sqlite/testing` says each write tried again) and
 * `HOLD_PAST` (6000 ms) has passed since the first met it, past the 5000 ms busy timeout of the store before (ticket
 * 389: two of six savers failed "database is locked" at it, f146l); then it lets go, and every save is made, the first
 * having waited past 5 s. Case (3): two processes that each read and then write one entry (`load`, then
 * `swap` from what they read, again on a lost swap), 50 increments each, held the same way, then contending: both
 * finish, and the entry counts 100. Case (4): while another process holds the write lock for a second, this process's
 * saves and loads go on, and the event loop's longest pause (`monitorEventLoopDelay`) is no longer than its longest
 * pause uncontended plus the longest statement measured then: no try waits in SQLite. Case (5): a holder (Python, for
 * `fcntl`) holds the locks a connection rebuilding the WAL's index holds, with the index's two header copies unlike, as
 * that connection leaves them while it works: a load waits for it and reads, and held past the bound a load fails
 * "database is locked" at the bound, while the lock is still held. Case (6): a WAL left beside no file is refused, not
 * taken up. Case (7): a store closed with its scope leaves no WAL beside its file, and its file is in WAL mode. Case (8):
 * read-your-writes, on the store's two connections: a load right after a save's (or a remove's) Effect completes, while
 * another process holds the write lock the save waits for, returns it. Case (5) needs `python3`, a test-only
 * prerequisite: missing, the check fails, naming it. Case (9): a store used after its scope closed is refused,
 * naming that (Cluster's output-gate had built its store with Effect.provide around a read of it).
 * Mutants (`sqlite-store-shared-mutants.mjs`): busy-not-retried (2), retry-gives-up-at-5s (2), write-waits-in-sqlite (4), read-no-wait and
 * read-wait-unbounded (5), stale-wal-taken (6), store-not-closed (7), reads-stale-snapshot (8), late-use-unguarded (9).
 *
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { Cause, type Context, Effect, Exit, Fiber } from "effect"
import { ShemProvider } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

guardUnfinished("sqlite-store-shared")

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = mkdtempSync(join(tmpdir(), "shem-sqlite-shared-"))
const provider = pathToFileURL(join(import.meta.dirname, "..", "src", "shem", "ShemProvider.js")).href
const effect = import.meta.resolve("effect")
/** The guide's bound on a read's wait (ms): `SQLITE_READ_WAIT` in launch.ts. */
const READ_WAIT = 500
/** Run `body` with a store on `file`, closed with it. */
type StoreService = Context.Service.Shape<typeof ShemProvider.Store>
const withStore = <A>(file: string, body: (s: StoreService) => Effect.Effect<A, unknown>): Effect.Effect<A, unknown> =>
  Effect.provide(Effect.gen(function* () { return yield* body(yield* ShemProvider.Store) }), ShemProvider.sqliteStore(file))

/** A child Node process running `code` (an ES module); resolves with its stdout once it exits, and calls `onLine` with
 *  each line it prints as it prints it. */
const child = (code: string, onLine: (line: string) => void = () => {}) => Effect.callback<{ code: number | null; out: string }>((resume) => {
  const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  p.stdout.setEncoding("utf8")
  p.stdout.on("data", (d: string) => { out += d; for (const l of d.split("\n")) if (l !== "") onLine(l) })
  p.on("close", (c) => resume(Effect.succeed({ code: c, out })))
})
/** The test hook: `busy <sql>` printed each time a write met the lock and is tried again. */
const hook = `globalThis[Symbol.for("shem/sqlite/testing")] = { busy: (sql) => console.log("busy " + sql) }`
/** A process saving `n` entries of its own to the store in `file`: prints `ok`, or `FAIL <error>`, and `busy <sql>`
 *  each time a write met the lock. */
const saver = (file: string, tag: string, n: number) => `
${hook}
const { sqliteStore, Store } = await import(${JSON.stringify(provider)})
const { Effect } = await import(${JSON.stringify(effect)})
const go = Effect.gen(function* () { const s = yield* Store; for (let i = 0; i < ${n}; i++) yield* s.save(${JSON.stringify(tag)} + "-" + (i % 10), String(i)) })
try { await Effect.runPromise(Effect.provide(go, sqliteStore(${JSON.stringify(file)}))); console.log("ok") } catch (e) { console.log("FAIL " + String(e).split("\\n")[0]) }`

/** A process adding one to the count in `key` of the store in `file`, `n` times, each by a read and then a write (`load`,
 *  then `swap` from what it read, read again when another wrote first): prints `ok`, or `FAIL <error>`, and `busy <sql>`
 *  each time a write met the lock. */
const counter = (file: string, key: string, n: number) => `
${hook}
const { sqliteStore, Store } = await import(${JSON.stringify(provider)})
const { Effect } = await import(${JSON.stringify(effect)})
const go = Effect.gen(function* () {
  const s = yield* Store
  for (let i = 0; i < ${n}; i++) for (;;) { const was = s.load(${JSON.stringify(key)}); if (yield* s.swap(${JSON.stringify(key)}, was, String(Number(was ?? "0") + 1))) break }
})
try { await Effect.runPromise(Effect.provide(go, sqliteStore(${JSON.stringify(file)}))); console.log("ok") } catch (e) { console.log("FAIL " + String(e).split("\\n")[0]) }`
/** A process holding `file`'s write lock (`begin immediate`) from when it prints `held` until a line comes on stdin, or,
 *  with `ms`, for that long. */
const lockHolder = (file: string, ms?: number) => spawn(process.execPath, ["--input-type=module", "-e", `
const { DatabaseSync } = await import("node:sqlite")
const db = new DatabaseSync(${JSON.stringify(file)})
db.exec("begin immediate")
console.log("held")
const go = () => { db.exec("rollback"); db.close(); console.log("released"); process.exit(0) }
${ms === undefined ? `process.stdin.once("data", go)` : `setTimeout(go, ${ms})`}`], { stdio: ["pipe", "pipe", "inherit"] })
/** A process holding, for `ms`, the locks of the WAL's index a connection rebuilding it holds (its write, checkpoint and
 *  recover locks, and read mark 0: bytes 120 to 123 of the `-shm` file), with the index header's first copy made
 *  unlike its second (its change counter, at byte 8), as that connection leaves it while it works; then it puts the
 *  header back and lets go. Prints `held`, then `released`. */
const recoveryHolder = (file: string, ms: number) => spawn("python3", ["-c", `
import fcntl, os, time
fd = os.open(${JSON.stringify(`${file}-shm`)}, os.O_RDWR)
fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB, 4, 120, os.SEEK_SET)
h = os.pread(fd, 4, 8)
os.pwrite(fd, bytes([(h[0] + 1) % 256]) + h[1:], 8)
print("held", flush=True)
time.sleep(${ms} / 1000)
os.pwrite(fd, h, 8)
fcntl.lockf(fd, fcntl.LOCK_UN, 4, 120, os.SEEK_SET)
print("released", flush=True)`], { stdio: ["ignore", "pipe", "inherit"] })
/** Once `p` prints `line`. */
const printed = (p: ReturnType<typeof spawn>, line: string) => Effect.callback<void>((resume) => {
  p.stdout!.setEncoding("utf8")
  let out = ""
  const on = (d: string) => { out += d; if (out.split("\n").includes(line)) { p.stdout!.off("data", on); resume(Effect.void) } }
  p.stdout!.on("data", on)
})
const exited = (p: ReturnType<typeof spawn>) => Effect.callback<void>((resume) => {
  if (p.exitCode !== null) resume(Effect.void); else p.once("exit", () => resume(Effect.void))
})

/** How long past the first saver's meeting of the lock case (2)'s holder keeps it (ms): past 5000, the busy timeout
 *  of the store before ticket 304, at which ticket 389's savers failed "database is locked". */
const HOLD_PAST = 6000

const program = Effect.gen(function* () {
  // (1) another process holds the file's write lock for a while: a save waits for it, then succeeds
  yield* check("a store's save waits for another process's write lock on its file, then succeeds", Effect.gen(function* () {
    const file = join(dir, "held.db")
    const db = new DatabaseSync(file)
    db.exec("create table if not exists t (x integer)")
    db.close()
    yield* withStore(file, (store) => Effect.gen(function* () {
      let held!: () => void
      const holding = new Promise<void>((r) => { held = r })
      const holder = yield* Effect.forkChild(child(`
const { DatabaseSync } = await import("node:sqlite")
const db = new DatabaseSync(${JSON.stringify(file)})
db.exec("begin exclusive"); db.exec("insert into t values (1)")
console.log("held")
await new Promise((r) => setTimeout(r, 400))
db.exec("commit"); db.close()`, (l) => { if (l === "held") held() }))
      yield* Effect.promise(() => holding)
      const started = Date.now()
      const saved = yield* Effect.exit(store.save("waited", "1"))
      const waited = Date.now() - started
      yield* Fiber.await(holder)
      assert.ok(Exit.isSuccess(saved), `the save succeeded (${Exit.isFailure(saved) ? String(saved.cause).split("\n")[0] : ""})`)
      assert.equal(store.load("waited"), "1", "and is there")
      assert.ok(waited >= 100, `it waited for the lock (${waited} ms)`)
    }))
  }))
  // (2) six processes save to one file while another holds its write lock until each has met it (a latch) and
  // HOLD_PAST has passed since the first did: every one succeeds, the first having waited past 5 s, and every entry is
  // there
  yield* check("six processes saving to one store file at once all succeed, each having met another's write lock, held past 5 s", Effect.gen(function* () {
    const file = join(dir, "shared.db")
    // (the file and its tables made first, so each saver's first write to meet the lock is its save)
    yield* withStore(file, (s) => s.save("made", "1"))
    const waited = new Set<string>()
    let firstMet: number | undefined
    let allWaited!: () => void
    const everyWaited = new Promise<void>((r) => { allWaited = r })
    const holder = lockHolder(file)
    yield* printed(holder, "held")
    const savers = Effect.all(Array.from({ length: 6 }, (_, i) => child(saver(file, `p${i}`, 10), (l) => {
      if (l.startsWith("busy ")) { firstMet ??= Date.now(); waited.add(`p${i}`); if (waited.size === 6) allWaited() }
    })), { concurrency: "unbounded" })
    const running = yield* Effect.forkChild(savers)
    // (the latch: let go once each saver has met the lock once)
    yield* Effect.raceFirst(Effect.promise(() => everyWaited), Effect.asVoid(Fiber.await(running)))
    // (and held past HOLD_PAST since the first saver met it: that saver's save waits past the old 5 s busy timeout)
    // (a timer may end a millisecond before Date.now() says it is due, so sleep again until it has passed)
    while (firstMet !== undefined && Date.now() - firstMet < HOLD_PAST) yield* Effect.sleep(`${Math.max(1, firstMet + HOLD_PAST - Date.now())} millis`)
    const heldFor = firstMet === undefined ? 0 : Date.now() - firstMet
    holder.stdin!.write("go\n")
    const runs = yield* Fiber.join(running)
    assert.equal(waited.size, 6, `the control: each saver met the write lock while it was held (${[...waited].join(", ")})`)
    assert.ok(heldFor >= HOLD_PAST, `the control: the lock was held ${heldFor} ms after the first saver met it, at least ${HOLD_PAST}`)
    assert.deepEqual(runs.map((r) => [r.code, r.out.split("\n").filter((l) => !l.startsWith("busy ")).join("\n").trim()]), runs.map(() => [0, "ok"]), "every process saved")
    const db = new DatabaseSync(file)
    const rows = (db.prepare("select count(*) as n from shem_actors").get() as { n: number }).n
    db.close()
    assert.equal(rows, 61, "each process's ten entries, and the first store's one")
  }))
  // (3) two processes that each read and then write one entry, held by a latch, then contending: both finish, and no
  // increment is lost
  yield* check("two processes each reading then writing one entry, past another's write lock, both finish and lose no write", Effect.gen(function* () {
    const file = join(dir, "counted.db")
    yield* withStore(file, (s) => s.save("count", "0"))
    const waited = new Set<string>()
    let allWaited!: () => void
    const everyWaited = new Promise<void>((r) => { allWaited = r })
    const holder = lockHolder(file)
    yield* printed(holder, "held")
    const counters = Effect.all(Array.from({ length: 2 }, (_, i) => child(counter(file, "count", 50), (l) => {
      if (l.startsWith("busy ")) { waited.add(`c${i}`); if (waited.size === 2) allWaited() }
    })), { concurrency: "unbounded" })
    const running = yield* Effect.forkChild(counters)
    yield* Effect.raceFirst(Effect.promise(() => everyWaited), Effect.asVoid(Fiber.await(running)))
    holder.stdin!.write("go\n")
    const runs = yield* Fiber.join(running)
    assert.equal(waited.size, 2, `the control: each counter met the write lock while it was held (${[...waited].join(", ")})`)
    assert.deepEqual(runs.map((r) => [r.code, r.out.split("\n").filter((l) => !l.startsWith("busy ")).join("\n").trim()]), runs.map(() => [0, "ok"]), "both counters finished")
    const db = new DatabaseSync(file)
    const count = (db.prepare("select snapshot from shem_actors where id = 'count'").get() as { snapshot: string }).snapshot
    db.close()
    assert.equal(count, "100", "no increment lost")
  }))
  // (4) while another process holds the write lock, the event loop runs: its longest pause is shorter than a wait for
  // the lock inside SQLite, which lasts until the lock goes, at least HOLD / 2 after the first save meets it (the
  // control below); a save retried outside SQLite holds the loop for one statement (ticket 304; the uncontended
  // sample it was once compared with measured the machine's load, not the store)
  yield* check("while another process holds the write lock, saves and loads go on and the event loop never waits on it", Effect.gen(function* () {
    const file = join(dir, "responsive.db")
    const HOLD = 1000, RESOLUTION = 1
    const busy: Array<string> = []
    const key = Symbol.for("shem/sqlite/testing")
    const g = globalThis as { [k: symbol]: unknown }
    g[key] = { busy: (sql: string) => { busy.push(sql) } }
    yield* Effect.ensuring(withStore(file, (store) => Effect.gen(function* () {
      yield* store.save("seed", "0")
      let statement = 0
      const timed = <A>(f: () => A): A => { const t = performance.now(); const a = f(); statement = Math.max(statement, performance.now() - t); return a }
      /** The work, the same in both phases: loads every 2 ms for HOLD (or until the first save is made, if later),
       *  beside 100 saves one at a time, as the system makes them, each followed by a load; the loop's longest pause
       *  over it (ms). Uncontended, each statement is timed (`statement`: the longest). */
      const phase = (contended: boolean) => Effect.gen(function* () {
        const holder = contended ? lockHolder(file, HOLD) : undefined
        if (holder) yield* printed(holder, "held")
        const loop = monitorEventLoopDelay({ resolution: RESOLUTION })
        loop.enable()
        // (the histogram measures a pause only from its first sample on: a block before it goes unseen, so the work
        // starts once it has one; t304-land12's mutant write-waits-in-sqlite blocked at once and was not seen)
        while (loop.count < 1) yield* Effect.sleep(`${RESOLUTION} millis`)
        const t0 = performance.now()
        let loads = 0, first = false
        const loading = yield* Effect.forkChild(Effect.gen(function* () {
          while (!first || performance.now() - t0 < HOLD) {
            assert.equal(contended ? store.load("seed") : timed(() => store.load("seed")), "0", "a load reads")
            loads++
            yield* Effect.sleep("2 millis")
          }
        }))
        const waitedFrom = busy.length
        for (let i = 0; i < 100; i++) {
          if (contended) yield* store.save(`c${i % 10}`, String(i))
          else timed(() => Effect.runSync(store.save(`c${i % 10}`, String(i))))
          if (i === 0) {
            first = true
            if (contended) assert.ok(performance.now() - t0 >= HOLD / 2, `the control: the first save waited for the lock (${(performance.now() - t0).toFixed(0)} ms)`)
          }
          assert.equal(contended ? store.load(`c${i % 10}`) : timed(() => store.load(`c${i % 10}`)), String(i), `save ${i} was made`)
          yield* Effect.sleep("2 millis")
        }
        yield* Fiber.join(loading)
        loop.disable()
        if (holder) yield* exited(holder)
        return { pause: loop.max / 1e6, met: busy.length > waitedFrom, loads }
      })
      const pause0 = (yield* phase(false)).pause
      const { pause: pause1, met, loads } = yield* phase(true)
      const bound = HOLD / 2
      assert.ok(pause1 < bound, `the event loop's longest pause while the lock was held, ${pause1.toFixed(1)} ms, is shorter than a wait for the lock in SQLite, at least ${bound} ms (uncontended ${pause0.toFixed(1)} ms, its longest statement ${statement.toFixed(1)} ms; the lock held ${HOLD} ms)`)
      assert.ok(met, "the control: the save met the lock while it was held")
      assert.ok(loads > 10, `loads went on while the lock was held (${loads})`)
    })), Effect.sync(() => { delete g[key] }))
  }))
  // (5) a load waits for a connection rebuilding the WAL's index, up to the bound and no longer
  yield* check(`a load waits for a connection rebuilding the WAL's index, and fails at ${READ_WAIT} ms while it is still held`, Effect.gen(function* () {
    const file = join(dir, "recovery.db")
    // (the holder is Python, for `fcntl`: a test-only prerequisite, refused by name when missing, never skipped)
    const python = spawnSync("python3", ["--version"])
    assert.ok(python.error === undefined && python.status === 0, `python3 is required by this check (a test-only prerequisite of core's npm test: its holder takes the WAL index's locks through fcntl) and was not found on the PATH (${String(python.error ?? python.status)})`)
    yield* withStore(file, (store) => Effect.gen(function* () {
      yield* store.save("k", "v")
      // (held for a fifth of the bound: the load waits, then reads)
      const short = recoveryHolder(file, READ_WAIT / 5)
      yield* printed(short, "held")
      let read: string | undefined, error: unknown
      const t0 = performance.now()
      try { read = store.load("k") } catch (e) { error = e }
      const waited = performance.now() - t0
      yield* exited(short)
      assert.equal(error, undefined, `the load did not fail (${String(error)})`)
      assert.equal(read, "v", `the load waited (${waited.toFixed(1)} ms) and read`)
      // (held for three times the bound: the load fails at the bound, while the lock is still held)
      const HELD = 3 * READ_WAIT
      const long = recoveryHolder(file, HELD)
      yield* printed(long, "held")
      let failure: unknown
      const t1 = performance.now()
      try { store.load("k") } catch (e) { failure = e }
      const took = performance.now() - t1
      yield* exited(long)
      assert.match(String(failure), /database is locked/, `held past the bound, the load fails "database is locked" (${String(failure)})`)
      assert.ok(took >= READ_WAIT, `it waited the bound out first (${took.toFixed(1)} ms)`)
      assert.ok(took < HELD, `and failed while the lock was still held (${took.toFixed(1)} ms of ${HELD})`)
      assert.equal(store.load("k"), "v", "once let go, the store reads")
    }))
  }))
  // (6) a WAL beside no file: refused, not taken up, not deleted
  yield* check("a store whose file is gone but whose WAL files are left is refused, naming them, and nothing is made or deleted", Effect.gen(function* () {
    const file = join(dir, "stale.db")
    // (a process that saves and ends without closing its store: its WAL stays)
    const left = yield* child(`
const { sqliteStore, Store } = await import(${JSON.stringify(provider)})
const { Effect, Layer, Context, Scope } = await import(${JSON.stringify(effect)})
const ctx = Effect.runSync(Layer.buildWithScope(sqliteStore(${JSON.stringify(file)}), Effect.runSync(Scope.make())))
Effect.runSync(Context.get(ctx, Store).save("old", "entry"))
console.log("ok")
process.exit(0)`)
    assert.equal(left.out.trim(), "ok", "the process saved")
    assert.ok(existsSync(`${file}-wal`), "the control: a WAL is left beside the file")
    rmSync(file)
    const opened = yield* Effect.exit(withStore(file, (s) => Effect.sync(() => s.load("old"))))
    assert.ok(Exit.isFailure(opened), `the store is refused (${Exit.isSuccess(opened) ? `it opened, reading ${String(opened.value)}` : ""})`)
    assert.match(String(opened.cause), new RegExp(`stale\\.db-wal`), "naming the WAL")
    assert.match(String(opened.cause), /delete them too/, "saying what to do")
    assert.ok(!existsSync(file), "no file made")
    assert.ok(existsSync(`${file}-wal`), "the WAL not deleted")
  }))
  // (7) a store closed with its scope: its file in WAL mode, no WAL left beside it, its entries there when reopened
  yield* check("a store closed with its scope leaves its file in WAL mode, with no WAL beside it, and its entries in it", Effect.gen(function* () {
    const file = join(dir, "closed.db")
    yield* withStore(file, (s) => s.save("kept", "1"))
    assert.ok(!existsSync(`${file}-wal`) && !existsSync(`${file}-shm`), "no WAL files left")
    const db = new DatabaseSync(file)
    const mode = (db.prepare("pragma journal_mode").get() as { journal_mode: string }).journal_mode
    db.close()
    assert.equal(mode, "wal", "the file is in WAL mode")
    assert.equal(yield* withStore(file, (s) => Effect.sync(() => s.load("kept"))), "1", "the entry is there when reopened")
  }))
  // (8) read-your-writes: a load right after a save's Effect completes returns what it saved, while another process
  // holds the write lock (the save waiting for it) and as it lets go, each time; the entry held a value before
  yield* check("a load right after a save returns what it saved, while another process holds the write lock", Effect.gen(function* () {
    const file = join(dir, "ryw.db")
    const busy: Array<string> = []
    const key = Symbol.for("shem/sqlite/testing")
    const g = globalThis as { [k: symbol]: unknown }
    g[key] = { busy: (sql: string) => { busy.push(sql) } }
    yield* Effect.ensuring(withStore(file, (store) => Effect.gen(function* () {
      yield* store.save("e", "v0")
      assert.equal(store.load("e"), "v0", "a load right after save 0 returns it")
      for (let i = 1; i <= 5; i++) {
        const holder = lockHolder(file, 100)
        yield* printed(holder, "held")
        const met = busy.length
        yield* store.save("e", `v${i}`)
        const read = store.load("e")
        yield* exited(holder)
        assert.ok(busy.length > met, `the control: save ${i} met the lock`)
        assert.equal(read, `v${i}`, `a load right after save ${i} returns it`)
        assert.deepEqual(store.ids?.().includes("e"), true, `the entry is listed after save ${i}`)
      }
      // (and removed: a load right after a remove's Effect completes finds nothing)
      const holder = lockHolder(file, 100)
      yield* printed(holder, "held")
      yield* store.remove!("e")
      const gone = store.load("e")
      yield* exited(holder)
      assert.equal(gone, undefined, "a load right after a remove finds nothing")
    })), Effect.sync(() => { delete g[key] }))
  }))
  // (9) a store used after its scope closed (built with Effect.provide around a read of it, as Cluster's output-gate
  // once did) is refused naming that: a read, a write made after, and a write's effect made before and run after
  yield* check("a store used after its scope closed is refused, naming that, for a read, a write, and a write's effect run late", Effect.gen(function* () {
    const file = join(dir, "late.db")
    let early!: Effect.Effect<void, unknown>
    const store = yield* withStore(file, (s) => Effect.sync(() => { early = s.save("early", "1"); return s }))
    const words = /was used after its scope closed/
    assert.throws(() => store.load("x"), words, "a read")
    const write = yield* Effect.exit(Effect.suspend(() => store.save("x", "1")))
    assert.ok(Exit.isFailure(write) && words.test(String(Cause.squash(write.cause))), `a write: ${String(write)}`)
    const late = yield* Effect.exit(early)
    assert.ok(Exit.isFailure(late) && words.test(String(Cause.squash(late.cause))), `a write's effect run late: ${String(late)}`)
  }))
})
await Effect.runPromise(Effect.ensuring(program, Effect.sync(() => rmSync(dir, { recursive: true, force: true }))))
process.exit(failed ? 1 : 0)

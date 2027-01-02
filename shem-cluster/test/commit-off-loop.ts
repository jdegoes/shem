/**
 * Ticket 443: a commit of the Cluster provider's SQLite file is made off the event loop. `node:sqlite` is synchronous,
 * and the file's commits (`synchronous = full`, `fullfsync`, decision 479) write and flush the WAL: made on the loop,
 * a commit stopped it while the disk was busy with other processes' flushes. Under 16 such processes a test's loop
 * stopped 3.2 to 6.2 s on 1.2 s of CPU, and its runner's HTTP port gave 0 bytes for over 3 s (adversarial67's ADV67-1,
 * "timeout after 3000 ms, 0 bytes in 6892 ms"). The file's writing connection is in a worker (`Conn`,
 * sqlite-worker.ts); here the worker holds the next commit `HOLD` ms, as a busy disk would:
 * - CO-1 a `Store` write waits for its commit (its control: it completes only once the hold is over), while the loop
 *   keeps ticking (no gap over `GAP` ms) and a timer set meanwhile fires within `GAP` ms of its time;
 * - CO-2 on a host, while a commit is held, its HTTP port, asked from another process, answers within `GAP` ms, the
 *   loop never stops for as long as the commit is held (a commit on the loop stops it for the whole hold; a gap the
 *   machine's load makes is no fault, ticket 457), and a call whose turn changes its actor's state answers once the
 *   hold is over (its control);
 * - CO-3 a test's own write to the file (`whenFreeForTesting`, on a `writerForTesting` connection) that meets the held
 *   commit's lock waits for it, the loop running (no gap over `GAP` ms), and is made once the commit is, never refused
 *   for the lock: the rule the store's writes keep, for every writer to the file. Its control: a plain write meets the
 *   lock meanwhile, "database is locked";
 * - CO-4 such a write inside the test's own open transaction is refused at once, not retried: retrying a statement
 *   whose transaction met the lock on its upgrade never clears it.
 * Its mutants (test/commit-off-loop-mutants.mjs): `commit-on-loop` makes the connection on the loop again (the hold
 * stops the loop, and CO-1 and CO-2 fail); `busy-refused` refuses a test's write at its first BUSY (CO-3);
 * `busy-blocks` waits for the lock in SQLite's busy handler, on the loop (CO-3); `transaction-retried` retries it
 * inside an open transaction too (CO-4). Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import { Actor, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

/** How long the worker holds the commit (ms). */
const HOLD = 3000
/** The most the loop may stop meanwhile, and the most a timer or an HTTP answer may be late (ms). */
const GAP = 1000

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(body, "60 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-col-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(4)

/** The connections opened, by file (the provider's test hook). */
type Conn = { readonly holdCommit: (ms: number) => void }
const conns = new Map<string, Conn>()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { opened: (path: string, db: Conn) => { conns.set(path, db) } }

/** The loop's longest gap between ticks of a 20 ms interval, from now until `stop`. */
const ticking = () => {
  let last = performance.now(), gap = 0
  const t = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 20)
  return { stop: () => { clearInterval(t); return Math.max(gap, performance.now() - last) } }
}
/** How late a timer set now for `ms` fires (ms). */
const lateness = (ms: number) => Effect.promise(() => new Promise<number>((resolve) => { const at = performance.now() + ms; setTimeout(() => resolve(performance.now() - at), ms) }))
/** Another process asking `port` every 100 ms, for `ms`, a request that reads and writes nothing (an unknown path's
 *  answer): the longest it waited for an answer's first bytes (ms). Measured in this process, a request waits on the
 *  same loop as the server, so a stop of the loop delays both alike and is never seen. */
const probed = (port: number, ms: number) => Effect.promise(() => new Promise<number>((resolve) => {
  const child = spawn(process.execPath, ["-e", `
    const { connect } = require("node:net")
    let longest = 0, pending = 0
    const ask = () => {
      const started = performance.now()
      pending++
      const s = connect(${port}, "127.0.0.1", () => s.write("POST /no-such-actor/x/get HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n"))
      let done = false
      const end = () => { if (done) return; done = true; longest = Math.max(longest, performance.now() - started); pending--; s.destroy() }
      s.on("data", end); s.on("error", () => { longest = Infinity; end() })
    }
    const t = setInterval(ask, 100)
    setTimeout(() => { clearInterval(t); const wait = setInterval(() => { if (pending === 0) { clearInterval(wait); console.log(String(longest)) } }, 20) }, ${ms})
  `], { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  child.stdout.on("data", (d) => { out += String(d) })
  child.on("close", () => resolve(Number(out.trim() || "Infinity")))
}))
/** An HTTP response's body, its chunks joined if it is sent chunked. */
const bodyOf = (text: string): string => {
  const at = text.indexOf("\r\n\r\n")
  if (at < 0) return ""
  let rest = text.slice(at + 4)
  if (!/^transfer-encoding:\s*chunked/im.test(text.slice(0, at))) return rest
  let body = ""
  for (;;) {
    const line = rest.indexOf("\r\n")
    const size = line < 0 ? 0 : parseInt(rest.slice(0, line), 16)
    if (!(size > 0)) return body
    body += rest.slice(line + 2, line + 2 + size)
    rest = rest.slice(line + 2 + size + 2)
  }
}
/** A raw HTTP request to `port`, answered in full (the connection closed after it): how long it took (ms) and the
 *  response, or Infinity within 30 s. */
const response = (port: number, target: string) => Effect.promise(() => new Promise<{ readonly ms: number; readonly text: string }>((resolve) => {
  const started = performance.now()
  const s = connect(port, "127.0.0.1", () => s.write(`POST ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`))
  let done = false, text = ""
  const end = (ms: number) => { if (done) return; done = true; s.destroy(); resolve({ ms, text }) }
  s.on("data", (d) => { text += String(d) })
  s.on("close", () => end(performance.now() - started))
  s.on("error", () => end(Infinity))
  setTimeout(() => end(Infinity), 30_000)
}))

const co1 = check("CO-1 a store write waits for its commit, held off the loop, while the loop ticks and a timer fires on time", Effect.gen(function* () {
  const file = join(dir, "co1.db")
  const store = yield* Effect.map(Layer.build(ShemCluster.sqliteStore(file)), (ctx) => Context.get(ctx, ShemProvider.Store))
  yield* store.save("co1/a", "1")
  const conn = conns.get(file)
  assert.ok(conn !== undefined, "no connection was opened on the file")
  conn.holdCommit(HOLD)
  const loop = ticking()
  const t = performance.now()
  const write = yield* Effect.forkChild(store.save("co1/b", "2"))
  const late = yield* lateness(200)
  const exit = yield* Fiber.await(write)
  const took = performance.now() - t
  const gap = loop.stop()
  assert.ok(Exit.isSuccess(exit), `the write failed: ${String(exit)}`)
  assert.ok(took >= HOLD * 0.8, `the control: the write completed after ${Math.round(took)} ms, before the commit's hold (${HOLD} ms) was over`)
  assert.ok(late < GAP, `a 200 ms timer fired ${Math.round(late)} ms late while the commit was held`)
  assert.ok(gap < GAP, `the event loop stopped for ${Math.round(gap)} ms while the commit was held`)
  assert.equal(store.load("co1/b"), "2")
}))

const Box = Actor.define("colbox", { methods: { get: { result: Schema.Number }, bump: { result: Schema.Number } } })
const box = Actor.implement(Box)({ state: Schema.Number, methods: { get: ({ state, succeed }: any) => [succeed(state)], bump: ({ state, succeed }: any) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: () => ({ state: 7 }) } } as never)
const co2 = check("CO-2 on a host, while a commit is held off the loop, its HTTP port answers on time, and a call answers once the commit has", Effect.gen(function* () {
  const file = join(dir, "co2.db")
  const http = base + 1
  yield* Layer.build(ShemCluster.host({ actors: [box as never], sqlite: file, runner: { port: base }, http: { port: http } }) as never)
  // (the actor made, and its first turn committed, before the hold)
  const first = yield* response(http, "/colbox/arg%3A/get")
  assert.equal(bodyOf(first.text), "7", `the control: the actor's first call answered ${JSON.stringify(first.text.slice(-80))}, not its state's 7`)
  const conn = conns.get(file)
  assert.ok(conn !== undefined, "no connection was opened on the file")
  // (the port asked from another process throughout the hold and a second past it)
  const probe = yield* Effect.forkChild(probed(http, HOLD + 1000))
  yield* Effect.promise(() => new Promise((r) => setTimeout(r, 300)))
  conn.holdCommit(HOLD)
  const loop = ticking()
  // (a turn that changes its actor's state: its snapshot's commit is the one held, and its answer waits for it)
  const call = yield* Effect.forkChild(response(http, "/colbox/arg%3A/bump"))
  const late = yield* lateness(200)
  const answer = yield* Fiber.join(call)
  const gap = loop.stop()
  const quick = yield* Fiber.join(probe)
  // (each claim judged, all said: a commit on the loop fails them all)
  // (the loop's gap against the hold, not `GAP`: held on the loop, the commit stops it for the whole hold, a gap of
  // `HOLD` or more; a gap shorter than that is the machine's load stopping the process, ticket 457, where a loaded run
  // failed "stopped for 1521 ms" with the port answering on time)
  const faults = [
    ...(quick < GAP ? [] : [`the HTTP port answered after ${Math.round(quick)} ms while the commit was held`]),
    ...(late < GAP ? [] : [`a 200 ms timer fired ${Math.round(late)} ms late while the commit was held`]),
    ...(gap < HOLD ? [] : [`the event loop stopped for ${Math.round(gap)} ms while the commit was held, as long as the hold (${HOLD} ms)`])
  ]
  assert.deepEqual(faults, [], faults.join("; "))
  assert.ok(answer.ms < 30_000, "the call was never answered")
  assert.equal(bodyOf(answer.text), "8", `the call answered ${JSON.stringify(answer.text.slice(-80))}, not its turn's 8`)
  assert.ok(answer.ms >= HOLD * 0.8, `the control: the call answered after ${Math.round(answer.ms)} ms, before the commit's hold (${HOLD} ms) was over`)
}) as Effect.Effect<void, unknown, Scope.Scope>)

/** A test's own write to the store's table, as the tests make them (`whenFreeForTesting`'s callers). */
const putRow = (db: import("node:sqlite").DatabaseSync, id: string) => () =>
  db.prepare("insert into shem_actors (id, snapshot) values (?, ?) on conflict(id) do update set snapshot = excluded.snapshot").run(id, "t")

const co3 = check("CO-3 a test's own write that meets the store's held commit waits for the lock, with the loop running, and is made once the commit is: never refused for the lock", Effect.gen(function* () {
  const file = join(dir, "co3.db")
  const store = yield* Effect.map(Layer.build(ShemCluster.sqliteStore(file)), (ctx) => Context.get(ctx, ShemProvider.Store))
  yield* store.save("co3/a", "1")
  const conn = conns.get(file)!
  const db = ShemCluster.writerForTesting(file)
  yield* Effect.addFinalizer(() => Effect.sync(() => db.close()))
  conn.holdCommit(HOLD)
  const held = yield* Effect.forkChild(store.save("co3/b", "2"))
  // (the control: while the store's commit is held, a plain write meets the lock, on a connection of its own, busy
  // timeout 0)
  const bare = new DatabaseSync(file)
  bare.exec("pragma busy_timeout = 0")
  let plain = ""
  for (let i = 0; i < 100 && plain === ""; i++) { try { putRow(bare, "co3/plain")(); bare.exec("delete from shem_actors where id = 'co3/plain'") } catch (e) { plain = String(e) }; if (plain === "") yield* Effect.sleep(10) }
  bare.close()
  assert.match(plain, /database is locked/, "the control: a plain write never met the store's held lock")
  const loop = ticking()
  const t = performance.now()
  const made = yield* Effect.exit(Effect.tryPromise(() => ShemCluster.whenFreeForTesting(db, putRow(db, "co3/t"))))
  const took = performance.now() - t
  const gap = loop.stop()
  yield* Fiber.await(held)
  assert.ok(Exit.isSuccess(made), `the write was refused: ${String(made)}`)
  assert.ok(gap < GAP, `the event loop stopped for ${Math.round(gap)} ms while the write waited`)
  assert.ok(took >= HOLD * 0.5, `the control: the write was made after ${Math.round(took)} ms, before the commit's hold (${HOLD} ms) was over`)
  assert.equal(store.load("co3/b"), "2")
}))

const co4 = check("CO-4 a test's write inside its own open transaction that meets the store's held commit is refused, not retried", Effect.gen(function* () {
  const file = join(dir, "co4.db")
  const store = yield* Effect.map(Layer.build(ShemCluster.sqliteStore(file)), (ctx) => Context.get(ctx, ShemProvider.Store))
  yield* store.save("co4/a", "1")
  const conn = conns.get(file)!
  const db = ShemCluster.writerForTesting(file)
  yield* Effect.addFinalizer(() => Effect.sync(() => db.close()))
  conn.holdCommit(HOLD)
  const held = yield* Effect.forkChild(store.save("co4/b", "2"))
  yield* Effect.sleep(300)
  db.exec("begin")
  const t = performance.now()
  const made = yield* Effect.exit(Effect.tryPromise(() => ShemCluster.whenFreeForTesting(db, putRow(db, "co4/t"))))
  const took = performance.now() - t
  if (db.isTransaction) db.exec("rollback")
  yield* Fiber.await(held)
  assert.ok(Exit.isFailure(made) && /database is locked/.test(String(made)), `the write in the open transaction was not refused for the lock: ${String(made)}`)
  assert.ok(took < HOLD * 0.5, `the write in the open transaction was retried: refused after ${Math.round(took)} ms`)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* co1
  yield* co2
  yield* co3
  yield* co4
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

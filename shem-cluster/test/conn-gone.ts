/**
 * Ticket 474: a call on the Cluster provider's writing connection that its worker does not answer within `CONN_WAIT`
 * leaves the connection gone. The call waits on the loop (`Atomics.wait`, ticket 443), so it is bounded; before this
 * ticket its timeout left the connection as it was, in use by a worker still making the call: each later call waited
 * its own `CONN_WAIT` again, and the late answer could be read as the next call's. Now the timeout ends the
 * connection: the worker is stopped, its port closed, and every later call fails at once, naming the file and that
 * its connection is gone. Here the worker answers a call (`stall`, the provider's test hook) after `STALL` ms, past
 * a wait of `WAIT` ms (the hook `connWait`), as a disk too busy to answer would:
 * - CG-1 the stalled call fails within `GAP` ms of its wait, naming the file; the store's next write fails at once
 *   (within `AT_ONCE` ms), naming it and its connection gone; and once the stall's answer would have come, a write
 *   fails so still, never answered with it. Its control: stalled `STALL` ms within a wait longer than that, the call
 *   is answered and the store writes on;
 * - CG-2 a store whose connection is gone fails its writes and deletes at once, naming it, and its close ends.
 * Its mutants (test/conn-gone-mutants.mjs): `gone-kept` leaves the connection as it was after a timeout (CG-1);
 * `late-taken` lets a later call be made on it (CG-1).
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

/** How long a synchronous call waits for the worker here (ms). */
const WAIT = 300
/** How long the worker takes to answer the stalled call (ms). */
const STALL = 1500
/** The most a stalled call may take past its wait (ms). */
const GAP = 1000
/** The most a call on a gone connection may take (ms). */
const AT_ONCE = 100

/** The connections opened, by file, and the wait set (the provider's test hook). */
type Conn = { readonly stall: (ms: number) => void }
const conns = new Map<string, Conn>()
let wait: number | undefined
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  opened: (path: string, db: Conn) => { conns.set(path, db) },
  get connWait() { return wait }
}

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(Effect.ensuring(body, Effect.sync(() => { wait = undefined })), "60 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-cg-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))

const storeOn = (file: string) => Effect.map(Layer.build(ShemCluster.sqliteStore(file)), (ctx) => Context.get(ctx, ShemProvider.Store))
/** What `f` threw, and how long it took (ms); undefined: it returned. */
const thrown = (f: () => void): { readonly error: unknown; readonly ms: number } | undefined => {
  const t = performance.now()
  try { f() } catch (error) { return { error, ms: performance.now() - t } }
  return undefined
}
const timed = <A, E>(e: Effect.Effect<A, E>) => Effect.gen(function* () {
  const t = performance.now()
  const exit = yield* Effect.exit(e)
  return { exit, ms: performance.now() - t }
})
const goneSaid = (file: string, text: string): boolean => text.includes(file) && /its connection is gone/.test(text)

const cg1 = check("CG-1 a call its worker does not answer in time leaves the connection gone: later calls fail at once, naming it, never answered late", Effect.gen(function* () {
  const file = join(dir, "cg1.db")
  const store = yield* storeOn(file)
  yield* store.save("cg1/a", "1")
  const conn = conns.get(file)
  assert.ok(conn !== undefined, "no connection was opened on the file")
  // (the control: stalled within a longer wait, the call is answered)
  wait = STALL * 4
  assert.equal(thrown(() => conn.stall(STALL)), undefined, "the control: a call stalled within its wait was not answered")
  yield* store.save("cg1/a", "2")
  wait = WAIT
  const first = thrown(() => conn.stall(STALL))
  assert.ok(first !== undefined, "the stalled call was answered past its wait")
  assert.ok(first.ms < WAIT + GAP, `the stalled call failed after ${Math.round(first.ms)} ms, its wait ${WAIT} ms`)
  assert.ok(String(first.error).includes(file) && /did not answer a call in 300 ms/.test(String(first.error)), `the stalled call's error does not name the file and its wait: ${String(first.error)}`)
  const next = yield* timed(store.save("cg1/a", "3"))
  assert.ok(Exit.isFailure(next.exit), "a write after the timeout succeeded")
  assert.ok(goneSaid(file, String(next.exit)), `a write after the timeout does not say the connection is gone: ${String(next.exit)}`)
  assert.ok(next.ms < AT_ONCE, `a write after the timeout failed after ${Math.round(next.ms)} ms, not at once`)
  yield* Effect.sleep(STALL + 500)
  const late = yield* timed(store.save("cg1/a", "4"))
  assert.ok(Exit.isFailure(late.exit), "a write once the stall's answer was due succeeded")
  assert.ok(goneSaid(file, String(late.exit)), `a write once the stall's answer was due does not say the connection is gone: ${String(late.exit)}`)
  assert.ok(late.ms < AT_ONCE, `a write once the stall's answer was due failed after ${Math.round(late.ms)} ms, not at once`)
}))

const cg2 = check("CG-2 a store whose connection is gone fails its writes and deletes at once, naming it, and its close ends", Effect.gen(function* () {
  const file = join(dir, "cg2.db")
  const scope = yield* Scope.make()
  const store = yield* Effect.map(Layer.buildWithScope(ShemCluster.sqliteStore(file), scope), (ctx) => Context.get(ctx, ShemProvider.Store))
  yield* store.save("cg2/a", "1")
  const conn = conns.get(file)
  assert.ok(conn !== undefined, "no connection was opened on the file")
  wait = WAIT
  assert.ok(thrown(() => conn.stall(STALL)) !== undefined, "the stalled call was answered past its wait")
  for (const [what, e] of [["a write", store.save("cg2/b", "2")], ["a delete", store.remove!("cg2/a")]] as const) {
    const r = yield* timed(e as Effect.Effect<unknown, unknown>)
    assert.ok(Exit.isFailure(r.exit) && goneSaid(file, String(r.exit)), `${what} does not fail naming the connection gone: ${String(r.exit)}`)
    assert.ok(r.ms < AT_ONCE, `${what} failed after ${Math.round(r.ms)} ms, not at once`)
  }
  const closed = yield* timed(Scope.close(scope, Exit.void))
  assert.ok(closed.ms < GAP, `the store's close took ${Math.round(closed.ms)} ms`)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* cg1
  yield* cg2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

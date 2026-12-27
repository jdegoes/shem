/**
 * The first-call bound on Effect Cluster (`startBoundOf`): a call from Effect code whose `ShemCall` entity no runner
 * opens ends `Unavailable` (`NotStarted`, not run) at its bound, and never runs after; a call whose shard is only being
 * handed on (its runner killed) starts within the bound, and the lag it took is measured against the bound.
 *
 * - FCB1: one runner that holds no shards (`assignedShardGroups: []`), alone on its file, so no runner holds the shard
 *   of any entity: a call of `sbrun.go` ends `Unavailable`, `NotStarted`, `ran: false`, at the bound (not before), its
 *   record a tombstone. Then a runner that holds every shard joins: the call's `Open`, still in the message storage,
 *   is delivered, finds the tombstone and opens nothing; the actor never runs the call, while a call made then runs.
 * - FCB2: the measured start lag. A child runner (`start-bound-runner.ts`) and the runner that joined share the shards;
 *   the child is killed (SIGKILL), and 24 calls are made at once, some to actors on its shards, which wait for the
 *   shards to be taken (once the child is found dead, ticket 123): every call answers, none past the bound, and the
 *   longest wait is reported against it.
 * - FCB3: no `NotStarted` after an element. On a file of its own, a child runner (`ticket27-runner.ts`) holds every
 *   shard, and this process's runner none; a call of `t27fwd.relay` (an actor streaming a function's elements, 3 s
 *   apart) hears an element, then the child is killed (SIGKILL), so no runner holds the call's shard. The call had
 *   started, so its first-call bound does not end it: past the bound it is still waiting. Then a runner that holds
 *   every shard joins, before the call's mid-call bound (`midCallBoundOf`, `mid-call-bound.ts`), and the call ends,
 *   never `Unavailable` (`NotStarted`): looked at halfway between the two bounds, it is still waiting.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cause, Effect, Exit, Layer, Scope } from "effect"
import { Sharding } from "effect/cluster"
import { Actor } from "shem"
import { unavailableIn } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { log, Run, run } from "./start-bound-app.js"
import * as Ch from "effect/Channel"
import { Fwd, fwd, stream } from "./ticket27-app.js"
import { endOf } from "./gates.js"

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-start-bound-"))
const sqlite = join(dir, "sb.db")
const base = await portBlock(6)
const children: Array<ChildProcess> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })
const here = dirname(fileURLToPath(import.meta.url))
const bound = ShemCluster.startBoundOf(undefined)

const check = (name: string, body: Effect.Effect<string, unknown, any>, limit: number) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body as Effect.Effect<string, unknown, never>, limit))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
/** The call records (`~call/<handle>`, not their elements) in the file, with what each holds. */
const records = (): Array<{ readonly id: string; readonly snapshot: string }> => {
  const db = new DatabaseSync(sqlite)
  try {
    db.exec("pragma busy_timeout = 5000")
    return (db.prepare("select id, snapshot from shem_actors where id like '~call/%'").all() as Array<{ id: string; snapshot: string }>).filter((r) => !r.id.slice(6).includes("/"))
  } catch { return [] } finally { db.close() }
}
const readLocks = (): Array<{ readonly shard_id: string; readonly address: string }> => {
  const db = new DatabaseSync(sqlite)
  try { db.exec("pragma busy_timeout = 5000"); return db.prepare("select shard_id, address from cluster_locks").all() as Array<{ shard_id: string; address: string }> } catch { return [] } finally { db.close() }
}
const go = (ctx: unknown, k: string) => Effect.exit(Effect.provide(Actor.client(Run)({ k }).go({ tag: k }), ctx as never) as unknown as Effect.Effect<string, unknown>)

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const a = yield* Layer.buildWithScope(ShemCluster.host({ actors: [run], sqlite, runner: { port: base }, sharding: { assignedShardGroups: [] } }) as never, scope)
  let b: unknown

  yield* check("FCB1 a call no runner opens (its shard held by none) ends Unavailable at the first-call bound, NotStarted, not run, and never runs after", Effect.gen(function* () {
    yield* Effect.sleep("3 seconds")
    const began = Date.now()
    const exit = yield* go(a, "sb1")
    const took = Date.now() - began
    const u = unavailableIn(exit)
    assert.ok(u !== undefined, `the call ended ${Exit.isSuccess(exit) ? `with ${exit.value}` : Cause.pretty(exit.cause).split("\n")[0]}, not Unavailable`)
    assert.equal(u.reason._tag, "NotStarted", `its reason: ${JSON.stringify(u.reason)}`)
    assert.equal(u.ran, false)
    assert.ok(took >= bound - 1000, `it ended after ${took} ms, before its bound of ${bound} ms`)
    assert.ok(took <= bound + 15_000, `it ended after ${took} ms, long past its bound of ${bound} ms`)
    // a runner that holds every shard joins: the call's `Open` is delivered to it, finds the tombstone, opens nothing
    const joined = Date.now()
    b = yield* Layer.buildWithScope(ShemCluster.host({ actors: [run], sqlite, runner: { port: base + 1 } }) as never, scope)
    yield* shardsShared(sqlite, [`localhost:${base + 1}`])
    for (let i = 0; i < 600 && records().length > 0; i++) yield* Effect.sleep(100)
    assert.deepEqual(records(), [], "the tombstone goes once its Open is answered")
    // (the control: a call made now runs, in this process, where the actor is)
    const later = yield* go(a, "sb1-later")
    assert.ok(Exit.isSuccess(later) && later.value === "sb1-later", `the control: a call once a runner holds the shards answers (${Exit.isSuccess(later) ? later.value : Cause.pretty(later.cause).split("\n")[0]})`)
    assert.ok(log.ran.includes("sb1-later"), "the control: the actor runs in this process")
    assert.ok(!log.ran.includes("sb1"), "the call heard as not run ran")
    console.log(`# ${u.why}`)
    return `Unavailable after ${took} ms, the bound ${bound} ms; the shards held ${Math.round((Date.now() - joined) / 100) / 10} s after, and it never ran`
  }), bound + 120_000)

  yield* check("FCB2 a call whose shard is handed on (its runner killed) starts within the first-call bound; the start lag measured against it", Effect.gen(function* () {
    assert.ok(b !== undefined, "FCB1 left no runner holding shards")
    const proc = spawn(process.execPath, [join(here, "start-bound-runner.js"), sqlite, String(base + 2)], { stdio: ["ignore", openSync(join(dir, "c.log"), "a"), openSync(join(dir, "c.log"), "a")] })
    children.push(proc)
    yield* shardsShared(sqlite, [`localhost:${base + 1}`, `localhost:${base + 2}`])
    const keys = Array.from({ length: 24 }, (_, i) => `sb2-${i}`)
    // (which calls' actors are on the shards the child holds as it dies: they wait for those shards to be taken)
    const shardOf = (k: string) => Effect.provide(Effect.gen(function* () { const s = yield* Sharding.Sharding; return s.getShardId(`sbrun/arg:{"k":"${k}"}` as never, "default").toString() }), a as never) as unknown as Effect.Effect<string>
    const childs = new Set(readLocks().filter((l) => l.address === `localhost:${base + 2}`).map((l) => l.shard_id))
    const onChild = new Set<string>()
    for (const k of keys) if (childs.has(yield* shardOf(k))) onChild.add(k)
    proc.kill("SIGKILL")
    const began = Date.now()
    const ends = yield* Effect.forEach(keys, (k) => Effect.map(go(a, k), (x) => ({ k, x, took: Date.now() - began })), { concurrency: "unbounded" })
    const wrong = ends.filter((e) => !Exit.isSuccess(e.x) || e.x.value !== e.k)
    assert.deepEqual(wrong.map((e) => `${e.k} after ${e.took} ms: ${Exit.isSuccess(e.x) ? e.x.value : Cause.pretty(e.x.cause).split("\n")[0]}`), [])
    const longest = Math.max(...ends.map((e) => e.took))
    // (the control: some call's actor was on the killed runner's shards, so waited for them to be taken; on one node
    // they are taken once it is found dead, not once its locks lapse, ticket 123)
    assert.ok(onChild.size > 0, `the control: no call's actor was on the ${childs.size} shard(s) the killed runner held`)
    const waited = Math.max(...ends.filter((e) => onChild.has(e.k)).map((e) => e.took))
    assert.ok(longest < bound, `a call took ${longest} ms, past the bound of ${bound} ms`)
    return `24 calls, ${onChild.size} on the killed runner's shards (the longest of those ${waited} ms after the kill), the longest ${longest} ms, ${Math.round((longest / bound) * 100)}% of the bound of ${bound} ms`
  }), 180_000)
  yield* check("FCB3 a call that has had an element is not ended by its first-call bound when no runner holds its shard: it waits, and ends once a runner does, never NotStarted", Effect.gen(function* () {
    const file = join(dir, "fcb3.db")
    const own = yield* Scope.make()
    const caller = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite: file, runner: { port: base + 3 }, sharding: { assignedShardGroups: [] } }) as never, own)
    const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), file, String(base + 4)], { env: { ...process.env, T27_NAME: "r1", T27_GAP: "3000" }, stdio: ["ignore", openSync(join(dir, "fcb3.log"), "a"), openSync(join(dir, "fcb3.log"), "a")] })
    children.push(proc)
    yield* shardsShared(file, [`localhost:${base + 4}`])
    const elements: Array<string> = []
    let end: string | undefined, endedAt = 0
    const began = Date.now()
    Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(Ch.runForEach(Actor.client(Fwd)({ k: "fcb3" }).relay({ call: "fcb3" }) as never, (e: string) => Effect.sync(() => { elements.push(e) }))),
      (x) => Effect.sync(() => { end = Exit.isFailure(x) && unavailableIn(x) !== undefined ? `Unavailable ${unavailableIn(x)!.reason._tag}` : endOf(x); endedAt = Date.now() })), caller as never) as Effect.Effect<void>)
    for (let i = 0; i < 300 && elements.length === 0 && end === undefined; i++) yield* Effect.sleep(100)
    assert.ok(elements.length > 0, `the control: the call had no element in 30 s (it ended ${end})`)
    proc.kill("SIGKILL")
    const killed = Date.now()
    // (past the bound from the call's start, and from the kill: no runner holds the shard, and the call waits)
    // (halfway from the first-call bound to the mid-call bound, which counts from a poll sent after the element)
    yield* Effect.sleep(Math.max(0, began + (bound + ShemCluster.midCallBoundOf(undefined)) / 2 - Date.now()))
    assert.equal(end, undefined, `the call ended ${end} ${endedAt - began} ms after it began, after ${elements.length} element(s), with no runner holding its shard`)
    const joined = Date.now()
    yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite: file, runner: { port: base + 5 } }) as never, own)
    const ended = (): string | undefined => end
    for (let i = 0; i < 1200 && ended() === undefined; i++) yield* Effect.sleep(100)
    const last = ended()
    assert.ok(last !== undefined, "the call did not end within 120 s of a runner holding its shard")
    assert.ok(!last.startsWith("Unavailable NotStarted"), `the call ended ${last} after ${elements.length} element(s)`)
    yield* Scope.close(own, Exit.void)
    return `${elements.length} element(s) before the kill; still waiting ${Math.round((joined - began) / 1000)} s after it began (the bound ${bound} ms), ${Math.round((joined - killed) / 1000)} s after the kill; it ended ${last} ${Math.round((endedAt - joined) / 1000)} s after a runner joined`
  }), bound + 240_000)
  yield* Scope.close(scope, Exit.void)
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(body)
process.exit(failed ? 1 : 0)

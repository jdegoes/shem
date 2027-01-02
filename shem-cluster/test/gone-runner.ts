/**
 * Ticket 478: a runner whose file's writing connection is gone (ticket 474) stops, and its shards are released through
 * a fresh connection, so another runner takes them at once, without waiting on its process, which lives on. On one
 * node a runner's life is its process's (ticket 123): before this ticket such a runner kept its shards for as long as
 * its process lived, every lock operation of its failing, their entities unreachable.
 *
 * Two runners on one SQLite file, on the default leases (15 s): p in this process, c a child (`fencing-runner.ts`, with
 * `FENCE_GONE_FILE`). A ledger whose shard c holds, found by a stamp c applies. Then c's connection is made gone (a call
 * its worker answers only after the call's wait, as a disk too busy to answer does), and:
 * - GR-1 c stops, and says its release is made; once it is, the file holds no lock of c's, no registration and no
 *   identity of it; p then takes the ledger's shard, c's process alive throughout; a stamp sent after is applied once,
 *   by p. Its control: c held the shard for 3 s before, nothing moving it.
 * Judged by progress, each step seen to happen, not by how long it took: on a busy disk the release and the take wait
 * for the file, as every write does. What it rules out is a runner that keeps its shards (its process lives on, so none
 * is ever taken) or whose rows stay (its shards moving only once its lease has lapsed, the wait this ticket removes).
 * The waits have guards only, so that a step that never comes ends the run (`HANG_GUARD`).
 * Watched as `lease-lapse.ts` does: p's takes from the provider's `acquired` hook, c's lines through a pipe; the file
 * read (no write) once c says its release is made.
 * Its mutants (test/gone-runner-mutants.mjs): `gone-unheard` leaves the runner as it was ("c did not stop");
 * `locks-kept` and `registration-kept` leave c's locks or its registration in the file ("still in the file").
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createWriteStream, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Context, Effect, Exit, Layer, Scope } from "effect"
import { Sharding } from "effect/cluster"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Ledger, ledger } from "./fencing-app.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"

const here = dirname(fileURLToPath(import.meta.url))
const children: Array<ReturnType<typeof spawn>> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })

/** How long each step is waited for at most: only so that a step that never comes ends the run, not a bound. */
const HANG_GUARD = 75_000

const scenario = Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gone-runner-"))
  const sqlite = join(dir, "gone.db")
  const goneFile = join(dir, "gone")
  const base = yield* Effect.promise(() => portBlock(20))
  const log = createWriteStream(join(dir, "c.log"))
  const child = spawn(process.execPath, [join(here, "fencing-runner.js"), sqlite, String(base + 1)], {
    env: { ...process.env, FENCE_NAME: "c", FENCE_GONE_FILE: goneFile, FENCE_DEFAULTS: "1" }, stdio: ["ignore", "pipe", "pipe"]
  })
  children.push(child)
  let cOut = ""
  const heard = (chunk: Buffer) => { const text = chunk.toString("utf8"); cOut += text; log.write(text) }
  child.stdout!.on("data", heard)
  child.stderr!.on("data", heard)
  const P = `localhost:${base}`, C = `localhost:${base + 1}`
  const pTook = new Map<string, Array<number>>()
  const tookWaiters: Array<() => void> = []
  const pTookSince = (shard: string, since: number) => pTook.get(shard)?.find((t) => t >= since)
  const hooks = globalThis as { [k: symbol]: object | undefined }
  const hookKey = Symbol.for("shem/cluster/testing")
  hooks[hookKey] = { ...hooks[hookKey], acquired: (runner: string, shards: ReadonlyArray<string>) => {
    if (runner !== P) return
    const now = Date.now()
    for (const s of shards) pTook.set(s, [...(pTook.get(s) ?? []), now])
    for (const w of tookWaiters.splice(0)) w()
  } }
  const pTakes = (shard: string, since: number, ms: number) => new Promise<number | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(pTookSince(shard, since)), ms)
    const look = () => { const t = pTookSince(shard, since); if (t !== undefined) { clearTimeout(timer); resolve(t) } else tookWaiters.push(look) }
    look()
  })
  const read = <A>(f: (db: DatabaseSync) => A, otherwise: A): A => {
    const db = new DatabaseSync(sqlite)
    try { db.exec("pragma busy_timeout = 5000"); return f(db) } catch { return otherwise } finally { db.close() }
  }
  const lockOf = (shard: string) => read((db) => (db.prepare("select address from cluster_locks where shard_id = ?").get(shard) as { address?: string } | undefined)?.address, undefined)
  const rowsOf = (table: string) => read((db) => Number((db.prepare(`select count(*) as n from ${table} where address = ?`).get(C) as { n: number | bigint }).n), -1)
  /** Once c's output has a line matching `re`, waiting at most `ms` (a guard): whether it came. */
  const cSays = (re: RegExp, ms: number) => new Promise<boolean>((resolve) => {
    const until = Date.now() + ms
    const look = setInterval(() => { if (re.test(cOut) || Date.now() > until) { clearInterval(look); resolve(re.test(cOut)) } }, 50)
  })
  const alive = () => child.exitCode === null && child.signalCode === null
  const scope = yield* Scope.make()
  return yield* Effect.gen(function* () {
    const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [ledger], sqlite, runner: { port: base } }) as never, scope) as Effect.Effect<Context.Context<never>>
    const inCtx = <A>(e: Effect.Effect<A, unknown, unknown>) => Effect.runPromise(Effect.provide(e, ctx) as Effect.Effect<A>)
    const shardOf = (key: string) => inCtx(Effect.gen(function* () { const s = yield* Sharding.Sharding; return s.getShardId(key as never, "default").toString() }))
    yield* shardsShared(sqlite, [P, C])
    let k = "", shard = ""
    for (let next = 0; next < 400 && k === ""; next++) {
      const s = yield* Effect.promise(() => shardOf(`arg:{"k":"l${next}"}`))
      if (lockOf(s) !== C) continue
      yield* Effect.promise(() => inCtx(Actor.client(Ledger)({ k: `l${next}` }).stamp({ tag: `first-l${next}` })))
      if (cOut.includes(`stamped first-l${next}@c\n`)) { k = `l${next}`; shard = s }
    }
    assert.ok(k !== "", "the control: c applied no ledger's stamp")
    // (the control: c holds the shard 3 s, nothing moving it)
    const heldFrom = Date.now()
    yield* Effect.sleep("3 seconds")
    assert.equal(pTookSince(shard, heldFrom), undefined, "the control: p took the ledger's shard while c's connection was there")
    assert.equal(lockOf(shard), C, "the control: c no longer holds the ledger's shard before its connection is gone")
    const gone = Date.now()
    writeFileSync(goneFile, "")
    const cLines = () => cOut.split("\n").filter((l) => /connection gone|stops|released|releasing/.test(l)).join(" | ")
    assert.ok(yield* Effect.promise(() => cSays(/connection gone/, HANG_GUARD)), "c's connection was not made gone")
    assert.ok(yield* Effect.promise(() => cSays(/runner \S+ stops, its connection gone/, HANG_GUARD)), `c did not stop once its connection was gone: ${cLines()}`)
    assert.ok(yield* Effect.promise(() => cSays(/shards, registration and identity released/, HANG_GUARD)), `c's release was not made: ${cLines()}`)
    const released = Date.now()
    assert.notEqual(lockOf(shard), C, "c's lock of the ledger's shard is still in the file after its release")
    for (const t of ["cluster_locks", "cluster_runners", "shem_runner"]) assert.equal(rowsOf(t), 0, `c's rows in ${t} are still in the file after its release`)
    const took = yield* Effect.promise(() => pTakes(shard, gone, HANG_GUARD))
    assert.ok(took !== undefined, `p did not take the ledger's shard once c's release was made, c's process alive: ${cLines()}`)
    assert.ok(alive(), "c's process ended: the shard moved on its death, not its stop")
    yield* Effect.promise(() => inCtx(Actor.client(Ledger)({ k }).stamp({ tag: "after" })))
    const entries = yield* Effect.promise(() => inCtx(Actor.client(Ledger)({ k }).log()))
    const after = entries.filter((e) => e.startsWith("after@"))
    assert.deepEqual(after, ["after@p"], `the stamp sent after the move: ${after.join(", ") || "none"}`)
    assert.ok(alive(), "c's process ended before the run did")
    return `c released ${released - gone} ms after its connection was gone, p took the ledger's shard ${took - gone} ms after, c alive`
  }).pipe(Effect.ensuring(Effect.gen(function* () {
    yield* Scope.close(scope, Exit.void)
    child.kill("SIGKILL")
  })))
}) as unknown as Effect.Effect<string, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(scenario, "120 seconds")))
const name = "GR-1 a runner whose connection is gone stops and its shards are released: another runner takes them, its process alive"
if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
else console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
process.exit(Exit.isSuccess(exit) ? 0 : 1)

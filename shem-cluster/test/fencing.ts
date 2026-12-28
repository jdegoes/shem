/**
 * Fencing: a runner judged dead while it lives, whose shard another runner takes over, lands no write after the
 * takeover, and no effect of it shows twice or out of place (decision 391: one owner at a time, as on Cloudflare and
 * Golem). Safety never rests on the judgement of a runner's life (ticket 123): on one node a stalled live runner keeps
 * its shards (`runner-life.ts`), so the takeover here is forced, p judging c dead (the test hook `life`) while c
 * stalls, as a wrong judgement would.
 *
 * Two runners on one SQLite file, with short leases (`fencing-app.ts`): this process (p) and a child (c,
 * `fencing-runner.ts`) whose first `slow` turn blocks its event loop until this test opens its gate, as SQLite's
 * synchronous wait for another process's write lock blocked runners on a loaded disk. A ledger held by c is sent `a0` (applied by c), then `slow`
 * (c stalls in that turn, before saving it); p, judging c dead, takes its shards over, applying `slow` again
 * (redelivered: c never answered it) and then `b1`. Then c resumes, in the middle of its `slow` turn, still holding the
 * ledger in memory as it was before `b1`: the test opens c's gate only once it has seen p apply `b1`, so nothing races
 * the stall (ticket 186: a stall of 20 s, sized from a round timed when c loaded, ran 9.9 s under a full suite's load,
 * and c resumed before p applied `b1`). Without fencing c saved that turn over p's, and `b1` was lost: the ledger
 * read `a0,s`. With it, c's save is refused (the ledger's generation moved on when p took it), c stops the ledger
 * instead, and the ledger reads `a0`, `s` and `b1`, each once.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import { Sharding } from "effect/cluster"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Ledger, ledger, sharding } from "./fencing-app.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

// (a guard on p's takeover, not a window it races: c stays frozen until the gate opens; LL2, lease-lapse.ts, bounds the
// takeover itself)
const TAKE_GUARD = 19_000
const dir = tempDir(join(tmpdir(), "shem-cluster-fencing-"))
const sqlite = join(dir, "fence.db")
const base = await portBlock(20)
const here = dirname(fileURLToPath(import.meta.url))
const log = join(dir, "c.log")
const gate = join(dir, "gate")
const child = spawn(process.execPath, [join(here, "fencing-runner.js"), sqlite, String(base + 1)], {
  env: { ...process.env, FENCE_GATE: gate }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")]
})
process.on("exit", () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const cLog = () => { try { return readFileSync(log, "utf8") } catch { return "" } }
const P = `localhost:${base}`, C = `localhost:${base + 1}`
// (p judges c dead once c stalls: forced, as a wrong judgement of c's life would be)
let forced = false
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { life: (a: string) => forced && a === C ? "dead" : undefined }

/** Who holds a shard's lock now, read from the file (as Sharding's own storage keeps it). */
const lockOf = (shard: string): string | undefined => {
  const db = new DatabaseSync(sqlite)
  try {
    db.exec("pragma busy_timeout = 5000")
    return (db.prepare("select address from cluster_locks where shard_id = ?").get(shard) as { address?: string } | undefined)?.address
  } catch { return undefined } finally { db.close() }
}
const until = async (ok: () => boolean | Promise<boolean>, ms: number, what: string | (() => string)) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await ok()) return; await new Promise((r) => setTimeout(r, 100)) }
  throw new Error(`${typeof what === "string" ? what : what()}, in ${ms} ms`)
}

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [ledger], sqlite, runner: { port: base }, sharding }) as never, scope) as Effect.Effect<Context.Context<never>>
  const inCtx = <A>(e: Effect.Effect<A, unknown, unknown>) => Effect.runPromise(Effect.provide(e, ctx) as Effect.Effect<A>)
  const shardOf = (key: string) => inCtx(Effect.gen(function* () { const s = yield* Sharding.Sharding; return s.getShardId(key as never, "default").toString() }))
  // (the shards spread over both runners: c holds some)
  const held = (who: string) => { const db = new DatabaseSync(sqlite); try { return (db.prepare("select count(*) as n from cluster_locks where address = ?").get(who) as { n: number }).n } catch { return 0 } finally { db.close() } }
  yield* Effect.promise(() => until(() => held(C) >= 50, 60_000, () => `the control: c never held 50 shards (it holds ${held(C)}, p ${held(P)})`))
  // a ledger whose shard c holds, sent `a0`, then `slow`, until c stalls in a `slow` turn (shards still moving between
  // the runners may take one to p first, which applies its `slow` without stalling: another ledger is tried)
  let k = "", shard = "", next = 0
  let book = Actor.client(Ledger)({ k: "none" })
  let slow: Fiber.Fiber<unknown> | undefined
  for (let attempt = 0; attempt < 8 && slow === undefined; attempt++) {
    k = ""
    for (; next < 400; next++) {
      const s = yield* Effect.promise(() => shardOf(`arg:{"k":"l${next}"}`))
      if (lockOf(s) === C) { k = `l${next++}`; shard = s; break }
    }
    assert.ok(k !== "", "the control: c held no ledger's shard")
    book = Actor.client(Ledger)({ k })
    // (each ledger's first tag its own, so c's log tells which ledger c applied it to)
    const first = `a0-${k}`
    yield* Effect.promise(() => inCtx(book.add({ tag: first })))
    if (!cLog().includes(`applied ${first} after nothing`)) continue   // (p applied it: another ledger)
    // `slow`: c stalls in its turn; p takes the shard over
    const f = Effect.runFork(Effect.provide(Effect.exit(book.slow({ tag: "s" })), ctx) as Effect.Effect<unknown>)
    const began = yield* Effect.promise(() => until(() => /stalling/.test(cLog()), 10_000, "").then(() => true, () => false))
    if (began) { slow = f; forced = true }
  }
  assert.ok(slow !== undefined, "the control: c never stalled in a slow turn (8 ledgers tried)")
  yield* Effect.promise(() => until(() => lockOf(shard) === P, TAKE_GUARD, "the control: p never took the ledger's shard while c stalled"))
  assert.ok(!/resumed/.test(cLog()), "the control: c resumed before its gate opened (before p took the shard)")
  yield* Effect.promise(() => inCtx(book.add({ tag: "b1" })))
  const seen = yield* Effect.promise(() => inCtx(book.log()))
  assert.ok(seen.includes("b1"), `the control: p applied b1 (${seen.join(",")})`)
  assert.ok(!/resumed/.test(cLog()), "the control: c resumed before its gate opened (before p applied b1)")
  // c resumes, mid-turn, once its gate opens; then whatever it does lands or is refused
  writeFileSync(gate, "open")
  yield* Effect.promise(() => until(() => /resumed/.test(cLog()), 10_000, "c never resumed, its gate open"))
  yield* Fiber.await(slow)
  yield* Effect.sleep("4 seconds")
  const after = yield* Effect.promise(() => inCtx(book.log()))
  const stored = (() => {
    const db = new DatabaseSync(sqlite)
    try { return (db.prepare("select snapshot from shem_actors where id = ?").get(`fence-ledger/arg:{"k":"${k}"}`) as { snapshot?: string } | undefined)?.snapshot } finally { db.close() }
  })()
  yield* Scope.close(scope, Exit.void)
  const counts = (tags: ReadonlyArray<string>) => [`a0-${k}`, "s", "b1"].map((t) => `${t} ${tags.filter((x) => x === t).length}`).join(", ")
  assert.deepEqual([...after].sort(), [`a0-${k}`, "b1", "s"], `after c resumed the ledger reads ${after.join(",")} (${counts(after)}), not a0, s and b1 once each; stored: ${stored?.slice(0, 300)}`)
  // (and c's write was the one refused: its save of the slow turn, after p's)
  const refusal = cLog().split("\n").find((l) => l.startsWith(`fenced: Shem/fence-ledger/arg:{"k":"${k}"}`))
  assert.ok(refusal !== undefined, "the control: c's save was never refused (no split brain came)")
  return `c stalled in its slow turn until p had applied b1, judged dead, while p took the ledger over; c's save was refused; the ledger reads ${after.join(",")}`
}) as unknown as Effect.Effect<string, unknown, never>

const name = "fencing: a runner judged dead while it lives (forced), whose shard another takes, lands no write after the takeover (the ledger keeps every tag once)"
const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "120 seconds")))
let failed = false
if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
  console.log(`# c's log:\n${cLog().split("\n").filter((l) => /^\[|^stall|^resumed|^runner/.test(l)).slice(-30).map((l) => `#   ${l}`).join("\n")}`)
}
child.kill("SIGKILL")
process.exit(failed ? 1 : 0)

/**
 * A release flood on a slow file: a runner holding all 300 shards hands half of them to a runner that joins, while
 * each release it makes costs 1.5 s more (another process takes the file's write lock for 1.5 s whenever it sees the
 * runner hold fewer locks than before), and the two hold the shards as assigned within the lease less 3 s (12 s) of
 * the new runner's registration: below the lease, so by handing them over, not by waiting for their locks to expire.
 * (Made together, the releases cost a few 1.5 s waits, and the new runner's acquire, every half second, takes them as
 * they come free: about 6 s at most. Made one by one, each given a second, they were seen in dozens of commits, with
 * hundreds of retries, and took longer; so the releases' commits are counted too: at most 4, a batch while the one
 * before waits its turn.)
 *
 * Effect Cluster releases each shard by itself, and `SqlRunnerStorage` gave each release a second, counting the wait
 * for the file's one connection: 150 releases queued, each waiting most of a second for the write lock, timed out
 * faster than they ended, were made again, and none ended (a livelock; eight three-runner tests beside busy loops and
 * disk hogs saw 461 retries over 80 s), while the runner's lock refreshes, queued behind them, lapsed. The releases are
 * now made in the background, together, with no deadline (`leased`).
 *
 * p in this process, c a child (`fencing-runner.ts`), on the default leases; the lock holder a third process.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { spawn } from "node:child_process"
import { openSync, readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Context, Effect, Exit, Layer, Scope } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { ledger } from "./fencing-app.js"
import { portBlock } from "./ports.js"
import { shardsHeld, shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { childWrites } from "./writes.js"

const here = dirname(fileURLToPath(import.meta.url))
const children: Array<ReturnType<typeof spawn>> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })
const BOUND = 12_000

const body = Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-release-flood-"))
  const sqlite = join(dir, "flood.db")
  const base = yield* Effect.promise(() => portBlock(20))
  const P = `localhost:${base}`, C = `localhost:${base + 1}`
  const scope = yield* Scope.make()
  // (closed by Effect.ensuring, not a `finally`: a failed or interrupted `yield*` skips a generator's `finally`)
  return yield* Effect.gen(function* () {
    yield* Layer.buildWithScope(ShemCluster.host({ actors: [ledger], sqlite, runner: { port: base } }) as never, scope) as Effect.Effect<Context.Context<never>>
    yield* shardsShared(sqlite, [P])
    // from now on each release of p's is followed by 1.5 s of the write lock held (seen as p holding fewer locks)
    // (its writes made by the rule every writer to the file keeps, `childWrites`)
    const holder = spawn(process.execPath, [...childWrites(`
      const db = writer(${JSON.stringify(sqlite)}); await whenFree(db, () => db.exec("create table if not exists held (x)"))
      const count = db.prepare("select count(*) as n from cluster_locks where address = ?")
      const held = () => count.get(${JSON.stringify(P)}).n
      let seen = held()
      const look = () => {
        const now = held()
        if (now >= seen) { seen = now; return setTimeout(look, 1) }
        seen = now
        console.log("release")
        whenFree(db, () => db.exec("begin immediate")).then(() => {
          db.exec("insert into held values (1)")
          setTimeout(() => { db.exec("commit"); setTimeout(look, 1) }, 1500)
        }, (e) => { console.error(e); process.exit(1) })
      }
      look(); console.log("holding")`)], { stdio: ["ignore", "pipe", "inherit"] })
    children.push(holder)
    yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
    // (how many times the holder saw p's locks fall: once a commit of releases, or of several back to back)
    let falls = 0
    holder.stdout!.on("data", (d: Buffer) => { falls += String(d).split("\n").filter((l) => l === "release").length })
    const log = join(dir, "c.log")
    const child = spawn(process.execPath, [join(here, "fencing-runner.js"), sqlite, String(base + 1)], {
      env: { ...process.env, FENCE_NAME: "c", FENCE_DEFAULTS: "1" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")]
    })
    children.push(child)
    // (from c's registration: its row in the runners table)
    const registered = (): boolean => { const db = new DatabaseSync(sqlite); try { db.exec("pragma busy_timeout = 5000"); return db.prepare("select 1 from cluster_runners where address = ?").get(C) !== undefined } catch { return false } finally { db.close() } }
    yield* Effect.promise(async () => { const end = Date.now() + 60_000; while (!registered()) { if (Date.now() > end) throw new Error("the control: c never registered"); await new Promise((r) => setTimeout(r, 50)) } })
    const at = Date.now()
    const shared = yield* Effect.exit(shardsShared(sqlite, [P, C], BOUND))
    const took = Date.now() - at
    if (Exit.isFailure(shared)) {
      const held = shardsHeld(sqlite)
      let cLog = ""
      try { cLog = readFileSync(log, "utf8").split("\n").slice(-8).join("\n") } catch { /* none */ }
      throw new Error(`the runners did not hold the shards as assigned within ${BOUND} ms of c's registration (p ${held.get(P) ?? 0}, c ${held.get(C) ?? 0}); c's log:\n${cLog}`)
    }
    // (and in few commits: made one by one, the releases were seen falling dozens of times, each retried)
    if (falls > 4) throw new Error(`p's releases were seen in ${falls} commits, not made together (at most 4)`)
    return `held as assigned ${took} ms after c registered, p's releases seen in ${falls} commit(s), each followed by 1.5 s of the write lock held`
  }).pipe(Effect.ensuring(Effect.gen(function* () {
    yield* Scope.close(scope, Exit.void)
    for (const c of children) c.kill("SIGKILL")
  })))
}) as unknown as Effect.Effect<string, unknown, never>

const name = "release flood: a runner holding every shard hands half to a runner joining while each release it makes costs 1.5 s more, within the lease less 3 s, by handing them over"
const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "150 seconds")))
if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
else console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
process.exit(Exit.isSuccess(exit) ? 0 : 1)

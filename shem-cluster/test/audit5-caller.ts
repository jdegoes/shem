/**
 * The caller process of the fifth audit's stalled-caller test (`audit5-stall.ts`, which stops it with SIGSTOP and
 * resumes it with SIGCONT):
 *
 *     A5_MILLIS=<ms> node dist/test/audit5-caller.js <sqlite> <port>
 *
 * A runner of the cluster that holds no shards (`assignedShardGroups: []`), so every entity, the call's record and the
 * actor among them, is on the test's runner. Once the runners have met (3 s), it calls `a5work.go({ tag: "stalled",
 * millis: A5_MILLIS })` from Effect code, logging `calling`, then `answered <answer>`, `answered interrupted` or
 * `answered failed <cause>` as the call ends. With `A5_HOLD_MS`, once its lease is saved it holds the file's write lock
 * (`BEGIN IMMEDIATE` on a connection of its own) for that long, logging `holding` and `released`: the forced run of
 * `audit5-stall.ts`'s probe.
 */
import { Effect, Exit, Layer } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Work, work } from "./audit5-app.js"

const [sqlite, port] = process.argv.slice(2)
const millis = Number(process.env.A5_MILLIS ?? "30000")
Effect.runFork(Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.host({ actors: [work], sqlite: sqlite!, runner: { port: Number(port) }, sharding: { assignedShardGroups: [] } }) as never)
  console.log(`runner on ${port}`)
  yield* Effect.sleep("3 seconds")
  console.log("calling")
  const hold = Number(process.env.A5_HOLD_MS ?? "0")
  if (hold > 0) yield* Effect.forkScoped(Effect.gen(function* () {
    // (the hold taken once the lock is free, as the store's own writers wait for it, `whenFreeForTesting`)
    const db = ShemCluster.writerForTesting(sqlite!)
    const leased = () => db.prepare("select count(*) as n from shem_actors where id like '~owner/%'").get() as { n: number }
    for (let i = 0; i < 2_000 && leased().n === 0; i++) yield* Effect.sleep(5)
    yield* Effect.promise(() => ShemCluster.whenFreeForTesting(db, () => db.exec("begin immediate")))
    console.log("holding")
    yield* Effect.sleep(hold)
    db.exec("rollback")
    console.log("released")
    db.close()
  }))
  const x = yield* Effect.exit(Effect.provide(Actor.client(Work)().go({ tag: "stalled", millis }), ctx) as unknown as Effect.Effect<string, unknown>)
  console.log(`answered ${Exit.isSuccess(x) ? x.value : Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}`}`)
  return yield* Effect.never
})) as Effect.Effect<never>)

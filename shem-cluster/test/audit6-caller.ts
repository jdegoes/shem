/**
 * The caller process of the sixth audit's stalled-caller test (`audit6-stall.ts`, which stops it with SIGSTOP and
 * resumes it with SIGCONT, or kills it):
 *
 *     A6_TAG=<tag> node dist/test/audit6-caller.js <sqlite> <port>
 *
 * A runner of the cluster that holds no shards (`assignedShardGroups: []`), so every entity, the call's record, the
 * actor and the function call among them, is on the test's runner. Once the runners have met (3 s), it calls
 * `a6work.go({ tag: A6_TAG })` from Effect code, logging `calling`, then `answered <answer>`, `answered interrupted` or
 * `answered failed <cause>` as the call ends.
 */
import { Effect, Exit, Layer } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { gate, Work, work } from "./audit6-app.js"

const [sqlite, port] = process.argv.slice(2)
const tag = process.env.A6_TAG ?? "a"
Effect.runFork(Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.host({ actors: [work], functions: gate, sqlite: sqlite!, runner: { port: Number(port) }, sharding: { assignedShardGroups: [] } }) as never)
  console.log(`runner on ${port}`)
  yield* Effect.sleep("3 seconds")
  console.log("calling")
  const x = yield* Effect.exit(Effect.provide(Actor.client(Work)().go({ tag }), ctx) as unknown as Effect.Effect<string, unknown>)
  console.log(`answered ${Exit.isSuccess(x) ? x.value : Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}`}`)
  return yield* Effect.never
})) as Effect.Effect<never>)

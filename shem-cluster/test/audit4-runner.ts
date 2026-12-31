/**
 * One runner process of the fourth audit's real-cluster test of finding 4 (`audit4-killed.ts` spawns it and kills it
 * with SIGKILL):
 *
 *     A4_CALLS=<n> node dist/test/audit4-runner.js <sqlite> <port>
 *
 * It hosts the audit's application (`audit4-app.ts`) and, once the runners have shared the shards (6 s), calls
 * `a4slow.go({ millis: A4_MILLIS })` from Effect code `A4_CALLS` times, logging `calling <i>` as each starts and
 * `answered <i> <answer>` as each ends.
 */
import { Effect, Exit, Layer } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { accountLoops } from "./gates.js"
import { burst, cut, hear, once, recv, sender, Slow, slow } from "./audit4-app.js"
import { runChild } from "./child-runner.js"

const [sqlite, port] = process.argv.slice(2)
// (its read loops' reads, accounted beside the file for the gates' probe: gates.ts, accountLoops)
accountLoops(sqlite!)
const calls = Number(process.env.A4_CALLS ?? "0")
const millis = Number(process.env.A4_MILLIS ?? "4000")
runChild(`on ${port}`, { sqlite: sqlite!, port: port! }, Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.host({ actors: [sender, hear, cut, slow], functions: Layer.mergeAll(recv, once, burst), sqlite: sqlite!, runner: { port: Number(port) } }) as never)
  console.log(`runner on ${port}`)
  yield* Effect.sleep("6 seconds")
  for (let i = 0; i < calls; i++) {
    console.log(`calling ${i}`)
    yield* Effect.forkDetach(Effect.flatMap(Effect.exit(Effect.provide(Actor.client(Slow)().go({ millis }), ctx) as unknown as Effect.Effect<string>),
      (x) => Effect.sync(() => console.log(`answered ${i} ${Exit.isSuccess(x) ? x.value : "not"}`))))
  }
  return yield* Effect.never
})) as Effect.Effect<never>)

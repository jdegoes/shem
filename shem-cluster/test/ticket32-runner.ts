/**
 * One runner process of ticket 32's T32-21 (`ticket32.ts` spawns it and kills it with SIGKILL, so nothing of its stop
 * runs: no finalizer, no release of its shard locks, no unregistering):
 *
 *     node dist/test/ticket32-runner.js <sqlite> <port> <sharding, JSON> <retention, ms>
 *
 * It hosts T32's desk (`ticket32-app.ts`), alone on the file, so it takes every shard; submits `next`, kept
 * `<retention>` after its end; and logs `submitted <handle>` once the submission is kept.
 */
import { Effect, Layer, Logger } from "effect"
import { Actor, Invocation } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Desk, desk } from "./ticket32-app.js"
import { runChild } from "./child-runner.js"

const [sqlite, port, sharding, retention] = process.argv.slice(2)
runChild(`on ${port}`, { sqlite: sqlite!, port: port! }, Effect.scoped(Effect.gen(function* () {
  const host = (ShemCluster.host({ actors: [desk], sqlite: sqlite!, runner: { port: Number(port) }, sharding: JSON.parse(sharding!) as ShemCluster.ShardingSettings }) as unknown as Layer.Layer<never>)
    .pipe(Layer.provide(Logger.layer([])))
  const ctx = yield* Layer.build(host)
  const r = yield* Invocation.withRetention(Actor.client(Desk)().next.submit(), `${Number(retention)} millis`).pipe(Effect.provide(ctx))
  console.log(`submitted ${r.handle}`)
  return yield* Effect.never
})) as Effect.Effect<never>)

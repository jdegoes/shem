// Compile-time checks for the Effect Cluster provider's `serve`, adversarial
// pass 65 (type-only; never run). Each line marked "rejects a correct
// program" must compile once the hole is closed (decision 248).
import { Effect, Layer } from "effect"
import { Actor, Fn, ShemProvider } from "shem"
import { serve } from "./shem-cluster.js"
import { Counter, counter, Price, price } from "./app.js"

const at = { sqlite: "cluster.db", runner: { port: 34431 } } as const

export const typeOnly65 = () => {
  const bump = Effect.flatMap(Actor.client(Counter)({ start: 0 }), (c) => c.next())
  // fine on memory: `host`'s Layer provides counter's evidence
  const onMemory: Effect.Effect<number, unknown> = bump.pipe(Effect.provide(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory))))
  // rejects a correct program: serve hosts counter (its Layer builds `host(counter)`) and provides the provider, yet not counter's evidence
  const onCluster: Effect.Effect<number, unknown> = bump.pipe(Effect.provide(serve({ actors: [counter], ...at })))
  // the functions go in under the actors (`Layer.provide`): their evidence is not the runner's to give Effect code
  const quote = Fn.client(Price).pipe(Effect.flatMap((f) => f({ item: "tea" })))
  // @ts-expect-error serve provides no function's evidence: price is the actors', not this program's
  const onClusterFn: Effect.Effect<number, unknown> = quote.pipe(Effect.provide(serve({ actors: [counter], functions: price, ...at })))
  return [onMemory, onCluster, onClusterFn]
}

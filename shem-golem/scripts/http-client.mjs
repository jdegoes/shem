// Effect code outside Golem calling Shem actors served by this application,
// with Shem's client API over the ShemHttp router (Http.provider). Run by
// test.sh: node scripts/http-client.mjs <start>
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, ShemProvider } from "shem"

const start = Number(process.argv[2])
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
const env = ShemProvider.remote({ actors: [Counter, Ticker] }).pipe(Layer.provideMerge(Http.provider("http://localhost:9006/shem")))
const out = await Effect.runPromise(Effect.gen(function* () {
  const c = yield* Actor.client(Counter)({ start })
  const t = yield* Actor.client(Ticker)()
  return { next: yield* c.next(), ticks: Array.from(yield* Ch.runCollect(t.count({ to: 2 }))) }
}).pipe(Effect.provide(env)))
console.log(JSON.stringify(out))

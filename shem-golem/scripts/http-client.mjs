// Effect code outside Golem calling Shem actors hosted by this application,
// with Shem's client API over the ShemHttp router (Http.provider). Run by
// test.sh: node scripts/http-client.mjs <start>
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, ShemProvider } from "shem"

const start = Number(process.argv[2])
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const env = ShemProvider.remote({ actors: [Counter, Ticker] }).pipe(Layer.provideMerge(Http.provider(`${(process.env.SHEM_GOLEM_HTTP ?? "http://shem.localhost:9006").replace(/\/+$/, "")}/shem`)))
const out = await Effect.runPromise(Effect.gen(function* () {
  const c = Actor.client(Counter)({ start })
  const t = Actor.client(Ticker)()
  return { next: yield* c.next(), ticks: Array.from(yield* Ch.runCollect(t.count({ to: 2 }))) }
}).pipe(Effect.provide(env)))
console.log(JSON.stringify(out))

// Compile-time checks for the Effect Cluster provider's `host`, adversarial pass 86, decision 269 (type-only; never run).
// Each `@ts-expect-error` names a wrong program that compiles; each line marked "rejects a correct program" fails
// to compile while the hole is open.
// (1: `HostOptions` in shem's internal/launch.ts says `functions` may be left out only when the actors call no
// function, with `{ readonly functions: unknown }`, which `undefined` satisfies (and the optional `functions?:
// Layer` takes it too, without exactOptionalPropertyTypes), so `functions: undefined`, or `c ? price : undefined`,
// hosts actors whose functions nothing implements: `host` reads `options.functions ?? Layer.empty`.
// 2: `host` types its functions' requirements as at most the runner's `Store`, but its Layer gives them the
// runner's `Sharding` and the `ShemProvider` too (`Layer.provide(functions)` under `provideMerge(provider)` and
// `provideMerge(runner(options))`), so a function calling an Effect Cluster entity, or reading the provider's
// registry, is refused though it runs.)
import { Effect, Schema, Exit } from "effect"
import type { Sharding } from "effect/cluster"
import { Actor, Fn, ShemProvider, Call, Method } from "shem"
import { host } from "./shem-cluster.js"
import { desk, price } from "./app.js"

const at = { sqlite: "cluster.db", runner: { port: 34431 } } as const

// 1. desk requests price; a `functions` that is undefined implements nothing
export const undefinedFunctions86 = (prod: boolean) => {
  // @ts-expect-error desk requests price, which an undefined functions does not implement
  const a = host({ actors: [desk], functions: undefined, ...at })
  // @ts-expect-error desk requests price, which the functions may not implement (undefined when not prod)
  const b = host({ actors: [desk], functions: prod ? price : undefined, ...at })
  // (control: price given)
  const c = host({ actors: [desk], functions: price, ...at })
  return [a, b, c]
}

// 2. functions needing what host's Layer provides them besides the Store
// (an Effect Cluster entity's client call, as `Entity.client` gives one: it needs the runner's Sharding)
declare const greet86: (name: string) => Effect.Effect<string, never, Sharding.Sharding>
const Greet86 = Fn.define("greet86", { argument: { name: Schema.String }, result: Schema.String })
const greet86Fn = Fn.implement(Greet86)(({ name }) => greet86(name))
const Hello86 = Actor.define("hello86", { methods: { hi: { result: Schema.String } } })
const hello86 = Actor.implement(Hello86)({ methods: { hi: Method.implement(Hello86.methods.hi)({ calls: { g: Call.one(Greet86) },
  on: { start: ({ request }) => [request.g({ name: "a" })], response: { g: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] } } }) } })
const Count86 = Fn.define("count86", { result: Schema.Number })
const count86Fn = Fn.implement(Count86)(() => Effect.map(ShemProvider.registry, (r) => r.actors.length))
const Tally86 = Actor.define("tally86", { methods: { n: { result: Schema.Number } } })
const tally86 = Actor.implement(Tally86)({ methods: { n: Method.implement(Tally86.methods.n)({ calls: { g: Call.one(Count86) },
  on: { start: ({ request }) => [request.g()], response: { g: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] } } }) } })

export const runnerServices86 = () => [
  // rejects a correct program: the function needs Sharding, which host's runner provides it
  host({ actors: [hello86], functions: greet86Fn, ...at }),
  // rejects a correct program: the function reads the registry, whose ShemProvider `host` provides it
  host({ actors: [tally86], functions: count86Fn, ...at })
]

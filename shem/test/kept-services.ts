/**
 * Ticket 297: a kept run's services (the coordinator's ruling, 2026-12-28, superseding decision 815's Effect-callers
 * clause). A run one per key (a call with a key its caller gave, through its provider's table) is shared: callers
 * attach to it, it outlives its first, and after a crash it reruns with none. So it runs with its host's services, its
 * implementation's build context, a client of every function its host hosts (its own included) and the evidence of
 * every actor it hosts, never a caller's.
 * A plain call, without a key, runs in its caller's fiber and keeps its caller's services.
 *
 * - KS1 memory, KS2 SQLite: `ksfree` (built over the provider) and `ksreg` (registered), each built with a service of
 *   its own Layer (`BuildOnly`). Called with a key, each run sees its build service, calls its own client and a
 *   sibling's (`ksleaf`, merged beside it, not provided to it), calls an actor hosted beside it (`samekey`, whose
 *   `Actor.Available` its host gives, not its build: SK5's `pair`, test/same-key.ts, before the evidence was given),
 *   and does not see `CallerOnly`, which only its caller provides. Called without a key, each sees `CallerOnly` and its
 *   build service.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Cause, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Fn, Idempotency, ShemProvider } from "../src/shem/index.js"
import { storeOf } from "./function-table-app.js"
import { SameKey, sameKey } from "./same-key-app.js"

class CallerOnly extends Context.Service<CallerOnly, { readonly from: string }>()("test/kept-services/CallerOnly") {}
class BuildOnly extends Context.Service<BuildOnly, { readonly from: string }>()("test/kept-services/BuildOnly") {}
const Mode = Schema.Literals(["leaf", "own", "sibling", "actor", "build", "caller"])
const KsFree = Fn.define("ksfree", { argument: { mode: Mode }, result: Schema.String })
const KsReg = Fn.define("ksreg", { argument: { mode: Mode }, result: Schema.String })
const KsLeaf = Fn.define("ksleaf", { result: Schema.String })

/** What a call heard: `v:<value>`, or `e:<the cause's first line>`. */
const heard = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isSuccess(exit) ? `v:${String(exit.value)}` : `e:${Cause.pretty(exit.cause).split("\n")[0]}`
const BOUND = "10 seconds"
const body = (self: typeof KsFree | typeof KsReg) => ({ mode }: { readonly mode: typeof Mode.Type }) => Effect.gen(function* () {
  if (mode === "leaf") return "leaf"
  if (mode === "own") return `own ${heard(yield* Effect.exit(Fn.client(self as typeof KsFree)({ mode: "leaf" })))}`
  if (mode === "sibling") return `sibling ${heard(yield* Effect.exit(Fn.client(KsLeaf)()))}`
  if (mode === "actor") return `actor ${heard(yield* Effect.exit(Effect.timeout(Actor.client(SameKey)({ id: "ks" }).get() as Effect.Effect<number>, BOUND)))}`
  if (mode === "build") return (yield* Effect.serviceOption(BuildOnly))._tag === "Some" ? "build seen" : "build not seen"
  return (yield* Effect.serviceOption(CallerOnly))._tag === "Some" ? "caller seen" : "caller not seen"
}) as Effect.Effect<string>
const build = Layer.succeed(BuildOnly, { from: "build" })
const ksFree = Fn.implement(KsFree)(body(KsFree)).pipe(Layer.provide(build))
const ksReg = Fn.implement(KsReg)(body(KsReg)).pipe(Layer.provide(build))
const ksLeaf = Fn.implement(KsLeaf)(() => Effect.succeed("leaf"))
const functions = Layer.mergeAll(ksFree, ksLeaf, ShemProvider.register(KsReg).pipe(Layer.provideMerge(ksReg)), ShemProvider.host(sameKey))

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.map(Effect.exit(Effect.scoped(body)), (exit) => {
  if (exit._tag === "Success") console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 14).join("\n  ")}`) }
})

const ks = (sqlite: boolean) => Effect.gen(function* () {
  const store = sqlite ? yield* storeOf("SQLite") : undefined
  const provider = store === undefined ? ShemProvider.memory : ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store)))
  const ctx = yield* Layer.build(functions.pipe(Layer.provideMerge(provider as never), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>)
  let n = 0
  const call = (f: typeof KsFree | typeof KsReg, mode: typeof Mode.Type, kept: boolean) => {
    const c = Fn.client(f as typeof KsFree)({ mode }) as Effect.Effect<string>
    const e = Effect.provideService(kept ? Idempotency.withIdempotencyKey(c, `k${n++}`) : c, CallerOnly, { from: "caller" })
    return Effect.map(Effect.exit(Effect.timeout(Effect.provide(e, ctx), BOUND)), heard)
  }
  for (const [f, what] of [[KsFree, "a function built over the provider"], [KsReg, "a registered function"]] as const) {
    assert.equal(yield* call(f, "build", true), "v:build seen", `${what}, kept: its run sees its build service`)
    assert.equal(yield* call(f, "own", true), "v:own v:leaf", `${what}, kept: its run calls its own client`)
    assert.equal(yield* call(f, "sibling", true), "v:sibling v:leaf", `${what}, kept: its run calls a sibling's client, merged beside it`)
    assert.equal(yield* call(f, "actor", true), "v:actor v:0", `${what}, kept: its run calls an actor hosted beside it`)
    assert.equal(yield* call(f, "caller", true), "v:caller not seen", `${what}, kept: its run does not see a service only its caller provides`)
    assert.equal(yield* call(f, "caller", false), "v:caller seen", `${what}, plain: the call sees its caller's service`)
    assert.equal(yield* call(f, "build", false), "v:build seen", `${what}, plain: the call sees its build service`)
  }
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("KS1 memory: a kept run has its host's services, its own and its siblings' clients and its actors, never its caller's; a plain call keeps its caller's", ks(false))
  yield* check("KS2 SQLite: a kept run has its host's services, its own and its siblings' clients and its actors, never its caller's; a plain call keeps its caller's", ks(true))
}))
if (failed) process.exit(1)

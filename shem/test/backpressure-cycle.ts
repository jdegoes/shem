/**
 * Wait-for cycles under the bounds on memory and SQLite (ticket 111): two actors each waiting for room on the other's
 * stream wait for ever, so the provider finds the cycle and ends the wait that closed it, `Unavailable`
 * `BackpressureCycle`, naming the chain (`internal/local.ts`, `cycleFrom`). A cycle through a function run is not
 * detected and waits (decision 800: a run's other fibers are invisible to the provider). Each check streams elements of 500,000
 * characters (16 fill a stream's 8,000,000) through an actor that, for each element its callee answers, sends it two
 * more (so its stream to the callee fills, and then the callee's to it):
 * - BC1 (memory) and BC2 (SQLite): an actor and an echoing actor: a cycle of actors' turns, ended at once; the actor's
 *   request ends `BackpressureCycle`, the chain naming both.
 * - BC3: an actor and a function run that answers each element before it takes the next: the run's element waits on
 *   the actor, the actor's turn on the run's input, a cycle through a run: not ended, it waits.
 * - BC4, acyclic (self-test): an actor feeding a run that takes nothing and answers nothing: the actor waits on the
 *   run, the run on nobody: not ended.
 * - BC5, acyclic through two actors (self-test): an actor feeding a relay actor that feeds that run: the actor waits on
 *   the relay, a party, whose turns wait on the run, none: a chain of two parties ending at a party waiting on nobody,
 *   not ended.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import type { Pull } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<string, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.suspend(() => body))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const SIZE = 500_000
const item = (i: number) => String(i).padStart(6, "0") + "x".repeat(SIZE - 8)

const Echo = Actor.define("bcecho", { make: { name: Schema.String }, methods: { echo: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const echo = Actor.implement(Echo)({
  methods: { echo: Method.implement(Echo.methods.echo)({ on: { received: ({ element, emit }) => [emit(element)] } }) }
})
/** Answers each element before it takes the next. */
const Seq = Fn.define("bcseq", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const seq = Fn.implement(Seq)(() => Ch.fromTransform((upstream: Pull.Pull<string, unknown, unknown>) => Effect.succeed(upstream)) as never)
/** Takes nothing, answers nothing. */
const Hold = Fn.define("bchold", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const hold = Fn.implement(Hold)(() => Ch.fromTransform(() => Effect.succeed(Effect.never)) as never)
/** An actor that sends what its caller sends to its call `c`, and two elements back for each `c` answers; its caller
 *  hears how `c` ended (`String(outcome)`). */
const pump = <D extends Parameters<typeof Call.one>[0]>(name: string, callee: D, to: (argument: string) => unknown, arg?: unknown) => {
  const Def = Actor.define(name, { make: { name: Schema.String }, methods: { go: { argument: Schema.String, receives: Schema.String, result: Schema.String } } })
  const impl = Actor.implement(Def)({
    methods: {
      go: Method.implement(Def.methods.go)({
        calls: { c: Call.one(callee) },
        on: {
          start: ({ argument, request }: any) => [request.c(arg, to(argument))],
          received: ({ element, calls, send }: any) => calls.c ? [send(calls.c, element)] : [],
          emitted: { c: ({ element, calls, send }: any) => calls.c ? [send(calls.c, element), send(calls.c, element)] : [] },
          response: { c: ({ response, succeed }: any) => [succeed(String(response))] }
        }
      } as never)
    }
  } as never)
  return { Def, impl }
}
const loop = pump("bcloop", Echo.methods.echo, (argument) => Actor.idFor(Echo)({ name: argument }))
const pseq = pump("bcpseq", Seq, () => undefined)
const phold = pump("bcphold", Hold, () => undefined)
/** Feeds `phold` (its `go("")`, on the actor named by its argument), a relay to the run that takes nothing. */
const prelay = pump("bcprelay", phold.Def.methods.go as never, (argument) => Actor.idFor(phold.Def as never)({ name: argument }), "")

const server = (store?: Layer.Layer<ShemProvider.Store>) => {
  const hosted = Layer.mergeAll(ShemProvider.host(echo, loop.impl as never),
    ShemProvider.host(pseq.impl as never).pipe(Layer.provide(seq)), ShemProvider.host(phold.impl as never).pipe(Layer.provide(hold)),
    ShemProvider.host(prelay.impl as never))
  return (store ? hosted.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store)) : hosted.pipe(Layer.provideMerge(ShemProvider.memory))).pipe(Layer.provide(quiet))
}
const on = <A>(store: boolean, body: Effect.Effect<A, unknown, ShemProvider.ShemProvider>) =>
  Effect.scoped(Effect.flatMap(Layer.build(server(store ? ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-bc-")), "shem.db")) : undefined)), (ctx) => Effect.provide(body, ctx)))

/** Pump `p`'s `go`, fed one element and then nothing (its input never ends), forked. */
const started = (p: { readonly Def: unknown }, name: string, argument: string) => {
  const input = Ch.concatWith(Ch.fromIterable([item(0)]), () => Ch.fromEffect(Effect.never))
  const call = (Actor.client(p.Def as never) as any)({ name }).go(argument)
  return Effect.forkScoped(Ch.runDrain(Ch.pipeTo(input as never, call)) as Effect.Effect<string, unknown>)
}
/** The call ended for a cycle, its chain naming each of `names`, within `bound` (a cycle not ended waits for ever). */
const endedForCycle = (f: Fiber.Fiber<string, unknown>, names: ReadonlyArray<string>, bound: string) => Effect.gen(function* () {
  const out = yield* Effect.timeoutOption(Fiber.join(f), bound as never)
  if (out._tag === "None") return assert.fail(`the cycle was not ended within ${bound}: its parties wait for ever`)
  assert.ok(out.value.includes(CYCLE), `the request ended, but not for a cycle: ${out.value.slice(0, 300)}`)
  for (const n of names) assert.ok(out.value.includes(n), `the chain names ${n}: ${out.value.slice(0, 400)}`)
  return out.value.slice(out.value.indexOf(CYCLE), out.value.indexOf(CYCLE) + 160)
})
/** Every fiber and the event loop have had their turns. */
// (`BackpressureCycle` in words, `reasonText`)
const CYCLE = "a cycle of parties each waiting for room"
const turns = Effect.gen(function* () { for (let i = 0; i < 20; i++) { yield* Effect.yieldNow; yield* Effect.promise(() => new Promise((r) => setImmediate(r))) } })

const bcActors = (store: boolean) => on(store, Effect.scoped(Effect.gen(function* () {
  const f = yield* started(loop, "a", "b")
  return yield* endedForCycle(f, ["actor bcloop/", "actor bcecho/"], "30 seconds")
})))
const bc3 = on(false, Effect.scoped(Effect.gen(function* () {
  const f = yield* started(pseq, "a", "")
  // (the run's element waits on the actor once the actor's stream back is full, and the actor's turn on the run's input
  // once its own is: many rounds of turns, still open)
  for (let i = 0; i < 200; i++) yield* turns
  assert.ok(f.pollUnsafe() === undefined, `a cycle through a function run was ended: ${String(f.pollUnsafe())}`.slice(0, 400))
  return "an actor and a run each waiting on the other; not ended, it waits"
})))
const bc4 = on(false, Effect.scoped(Effect.gen(function* () {
  const input = Effect.sync(() => item(0)) as Pull.Pull<string, never, void>
  const call = (Actor.client(phold.Def as never) as any)({ name: "a" }).go("")
  const pull = (yield* Ch.toTransform(call as import("effect").Channel.Channel<never, unknown, string, string, never, void>)(input as never, yield* Effect.scope)) as Effect.Effect<never, unknown>
  const f = yield* Effect.forkScoped(pull)
  // (the actor waits on the run once its stream holds 16; the run waits on nobody: many rounds of turns, still open)
  for (let i = 0; i < 200; i++) yield* turns
  assert.ok(f.pollUnsafe() === undefined, `an acyclic chain was ended: ${String(f.pollUnsafe())}`.slice(0, 400))
  return "the actor waits on a run that waits on nobody; not ended"
})))
const bc5 = on(false, Effect.scoped(Effect.gen(function* () {
  const input = Effect.sync(() => item(0)) as Pull.Pull<string, never, void>
  const call = (Actor.client(prelay.Def as never) as any)({ name: "a" }).go("r")
  const pull = (yield* Ch.toTransform(call as import("effect").Channel.Channel<never, unknown, string, string, never, void>)(input as never, yield* Effect.scope)) as Effect.Effect<never, unknown>
  const f = yield* Effect.forkScoped(pull)
  // (the relay's turns wait on the run once its stream holds 16, and the actor on the relay once its own does: many
  // rounds of turns, still open)
  for (let i = 0; i < 400; i++) yield* turns
  assert.ok(f.pollUnsafe() === undefined, `an acyclic chain was ended: ${String(f.pollUnsafe())}`.slice(0, 400))
  return "the actor waits on a relay that waits on a run that waits on nobody; not ended"
})))
await Effect.runPromise(Effect.gen(function* () {
  yield* check("BC1 memory: an actor and an echo, each waiting on the other's stream, end BackpressureCycle", bcActors(false))
  yield* check("BC2 SQLite: an actor and an echo, each waiting on the other's stream, end BackpressureCycle", bcActors(true))
  yield* check("BC3 memory: an actor and a run that answers before it takes, each waiting on the other, are not ended: a cycle through a run waits", bc3)
  yield* check("BC4 memory, self-test: an actor waiting on a run that waits on nobody is not ended", bc4)
  yield* check("BC5 memory, self-test: an actor waiting on a relay actor that waits on a run waiting on nobody is not ended", bc5)
}))
if (failed) process.exit(1)

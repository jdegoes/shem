/**
 * Property suite: two definitions of one name that agree on JSON (pass 127, a type-safety review). A caller's
 * definition and the callee's may differ in their types while their JSON agrees (a number carried as a string beside
 * a string): `ShemProvider.remote` resolves them as one, by their JSON (`fingerprint`), and each side reads values
 * through its own Schemas: the caller encodes what it sends with its definition and decodes what it hears, the callee
 * decodes and encodes with its own (`viaJson` and `callJson` in internal/execute.ts, the wire in internal/local.ts).
 * Pass 127 found that a remote function's received elements (its `receives`) skipped both: the callee read a value of
 * the caller's type as one of its own, a number where its Schema says a string (T1, G4).
 *
 * Dimensions (decision 289, every combination): the kind (a function through `remote`, an actor through `remote`),
 * the position (argument, result, error, emits, receives, and an actor's constructor, got-or-created by `Actor.client` or
 * created by `Actor.create`), the pair of Schemas (the caller's a number from a string and the callee's a string, the
 * reverse, the same inside a struct, and one Schema on both sides), and where (memory, SQLite). 2 x 7 x 4 x 2, less a
 * function's constructors: 96 cases. Pass 127 found a second hole with it: `Actor.create` encoded its argument with
 * the hosted definition's constructor, not the caller's, so a value of the caller's type died as "Expected string".
 *
 * The oracle: every value the callee sees is a value of its own Schema, every value the caller hears one of its own,
 * and each is the value sent read through the hearer's Schemas.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`.
 */
import { Cause, Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Fn, ShemProvider, Method } from "../../src/shem/index.js"
import { fingerprint } from "../../src/shem/internal/launch.js"
import type { Failure } from "./common.js"
import { fail, finish, same } from "./common.js"
import { combinations, Coverage, dimension, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

const KINDS = ["function", "actor"] as const
const POSITIONS = ["argument", "result", "error", "emits", "receives", "make", "create"] as const
const PAIRS = ["number from string / string", "string / number from string", "struct of either", "one Schema"] as const
const WHERE = ["memory", "SQLite"] as const
type Position = typeof POSITIONS[number]
type Pair = typeof PAIRS[number]

/** Each pair: the caller's Schema and value, the callee's Schema and the value it must see. */
const pairOf = (p: Pair): { readonly caller: Schema.Top; readonly callerValue: unknown; readonly callee: Schema.Top; readonly calleeValue: unknown } =>
  p === "number from string / string" ? { caller: Schema.NumberFromString, callerValue: 5, callee: Schema.String, calleeValue: "5" }
  : p === "string / number from string" ? { caller: Schema.String, callerValue: "7", callee: Schema.NumberFromString, calleeValue: 7 }
  : p === "struct of either" ? { caller: Schema.Struct({ n: Schema.NumberFromString }), callerValue: { n: 3 }, callee: Schema.Struct({ n: Schema.String }), calleeValue: { n: "3" } }
  : { caller: Schema.String, callerValue: "same", callee: Schema.String, calleeValue: "same" }

interface Case { readonly kind: string; readonly position: Position; readonly pair: Pair; readonly where: string }
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
let made = 0

/** One signature at one position: the pair's Schema there, a Boolean result where the callee reports what it saw. */
const signatureOf = (position: Position, s: Schema.Top) =>
  position === "argument" ? { argument: s, result: Schema.Boolean }
  : position === "result" ? { result: s }
  : position === "error" ? { error: s }
  : position === "emits" ? { emits: s }
  : position === "receives" ? { receives: s, result: Schema.Boolean }
  : { result: Schema.Boolean }

const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.suspend(() => {
  const { caller, callerValue, callee, calleeValue } = pairOf(cs.pair)
  const name = `twin${made++}`
  /** What the callee saw, checked against its own Schema and the value it must see. */
  const seen: Array<unknown> = []
  const saw = (v: unknown): boolean => { seen.push(v); return Schema.is(callee as never)(v) && same(v, calleeValue) }
  const dir = cs.where === "SQLite" ? tempDir(join(scratch, "shem-twin-")) : undefined
  const platform = dir
    ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, "shem.db"))))
    : ShemProvider.memory
  let calleeLayer: Layer.Layer<never, unknown, never>
  let heard: Effect.Effect<ReadonlyArray<unknown>, unknown, never>
  if (cs.kind === "function") {
    const FK = Fn.define(name, signatureOf(cs.position, caller) as never) as never
    const FC = Fn.define(name, signatureOf(cs.position, callee) as never) as never
    const impl = (Fn.implement as any)(FC)((argument: unknown) =>
      cs.position === "argument" ? Effect.succeed(saw(argument))
      : cs.position === "result" ? Effect.succeed(calleeValue)
      : cs.position === "error" ? Effect.fail(calleeValue)
      : cs.position === "emits" ? Ch.fromIterable([calleeValue])
      : Fn.fold(false, (_: boolean, v: unknown) => Cause.Done(saw(v))))
    const remote = ShemProvider.remote({ functions: [FK] } as never).pipe(Layer.provide(ShemProvider.register(FC as never)), Layer.provide(impl))
    calleeLayer = remote as never
    const c: any = Fn.client(FK)
    const call = Effect.suspend(() =>
      cs.position === "argument" ? Effect.map(c(callerValue), (b) => [b])
      : cs.position === "result" ? Effect.map(c(), (v) => [v])
      : cs.position === "error" ? Effect.map(Effect.flip(c()), (v) => [v])
      : cs.position === "emits" ? Effect.map(Ch.runCollect(c()), (vs) => [...vs])
      : Effect.map(Ch.runDrain(Ch.pipeTo(Ch.fromIterable([callerValue]), c())), (b) => [b]))
    heard = call as unknown as Effect.Effect<ReadonlyArray<unknown>, unknown, never>
    if (fingerprint(FK) !== fingerprint(FC)) return Effect.succeed(fail("the pair's definitions do not agree on JSON (the case is no twin)"))
  } else {
    const make = cs.position === "make" || cs.position === "create"
    const DK = Actor.define(name, { ...(make ? { make: caller } : {}), methods: { m: signatureOf(cs.position, caller) } } as never) as never
    const DC = Actor.define(name, { ...(make ? { make: callee } : {}), methods: { m: signatureOf(cs.position, callee) } } as never) as any
    const impl = (Actor.implement as any)(DC)({
      ...(make ? { state: callee, on: { start: ({ argument }: any) => ({ state: argument }) } } : {}),
      methods: {
        m: cs.position === "emits" ? Method.implement(DC.methods.m)({ on: { start: ({ emit, succeed }: any) => [emit(calleeValue), succeed()] } })
          : cs.position === "receives" ? Method.implement(DC.methods.m)({ on: { received: ({ element, succeed }: any) => [succeed(saw(element))] } })
          : ({ argument, state, succeed, fail: failWith }: any) =>
            cs.position === "argument" ? [succeed(saw(argument))]
            : cs.position === "result" ? [succeed(calleeValue)]
            : cs.position === "error" ? [failWith(calleeValue)]
            : [succeed(saw(state))]
      }
    })
    calleeLayer = ShemProvider.remote({ actors: [DK] } as never).pipe(Layer.provideMerge(ShemProvider.host(impl))) as never
    // (Actor.create gives an Effect of a client; Actor.client gives the client, a value, decision 346)
    const client = (cs.position === "create" ? (Actor.create as any)(DK)(callerValue) : Effect.succeed((Actor.client as any)(DK)(...(make ? [callerValue] : [])))) as Effect.Effect<any, never, never>
    heard = Effect.flatMap(client, (c: any) =>
      cs.position === "argument" ? Effect.map(c.m(callerValue), (b) => [b])
      : cs.position === "result" || make ? Effect.map(c.m(), (v) => [v])
      : cs.position === "error" ? Effect.map(Effect.flip(c.m()), (v) => [v])
      : cs.position === "emits" ? Effect.map(Ch.runCollect(c.m()), (vs) => [...vs])
      : Effect.map(Ch.runDrain(Ch.pipeTo(Ch.fromIterable([callerValue]), c.m())), (b) => [b])) as never
    if (fingerprint(DK) !== fingerprint(DC)) return Effect.succeed(fail("the pair's definitions do not agree on JSON (the case is no twin)"))
  }
  const env = calleeLayer.pipe(Layer.provideMerge(platform), Layer.provide(Logger.layer([])))
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(Effect.timeout(heard.pipe(Effect.provide(env as Layer.Layer<never, unknown, never>)), "3 seconds"))
    if (Exit.isFailure(exit)) return fail(`the call failed: ${String(Cause.squash(exit.cause)).split("\n")[0]}`)
    const values = exit.value
    // the callee reports what it saw (a Boolean) where the pair's value went to it; else the caller hears the value
    const toCallee = cs.position === "argument" || cs.position === "receives" || cs.position === "make" || cs.position === "create"
    if (toCallee) return values.length === 1 && values[0] === true ? undefined
      : fail(`the callee saw ${JSON.stringify(seen)} (${seen.map((v) => typeof v).join(", ")}), not ${JSON.stringify(calleeValue)}, a value of its own Schema`)
    if (values.length !== 1 || !Schema.is(caller as never)(values[0]) || !same(values[0], callerValue))
      return fail(`the caller heard ${JSON.stringify(values)} (${values.map((v) => typeof v).join(", ")}), not ${JSON.stringify(callerValue)}, a value of its own Schema`)
    return undefined
  }).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(Cause.squash(cause)).split("\n")[0]}`))),
    Effect.ensuring(Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })))
})

finish(Effect.gen(function* () {
  const dims = [dimension("kind", KINDS), dimension("position", POSITIONS), dimension("pair", PAIRS), dimension("where", WHERE)]
  const cov = new Coverage("twin-definitions", dims)
  // (a function has no constructor)
  const rows = combinations(dims).filter((row) => !(row["kind"] === "function" && (row["position"] === "make" || row["position"] === "create")))
  yield* shapePass("twin-definitions: two definitions of one name that agree on JSON each read every value through their own Schemas, at every position, functions and actors", cov, rows,
    (row): Case => ({ kind: row["kind"]!, position: row["position"] as Position, pair: row["pair"] as Pair, where: row["where"]! }),
    runCase, (x) => `${x.kind} / ${x.position} / ${x.pair} / ${x.where}`)
  cov.report()
}))

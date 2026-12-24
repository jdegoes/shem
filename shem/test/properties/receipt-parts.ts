/**
 * Property suite: a receipt rebuilt from its parts (pass 114, a type-safety review). A receipt is data: its actor, its
 * method and its handle, stored and read back through `Invocation.receiptSchema(method)` (decision 271: "a receipt
 * rebuilt from its parts (stored columns, a decoded Struct)"). `Invocation.attach(D)(receipt)` types the call by the
 * receipt's `method`. Pass 114 found that memory and SQLite decoded the invocation by the method its handle was
 * submitted with, while the call's form (an Effect, or a Channel) and its type came from the receipt's: a receipt of
 * `label` (a string) holding the handle of a `count` submission (a number) attached as `label`'s call and answered 7,
 * typed as a string (T1).
 *
 * Dimensions (decision 289, every combination): the method the handle was submitted with and the receipt's method
 * (each of: one number, one string, a stream of numbers, a stream of strings), when it is attached (after the
 * invocation ended, while it runs), and where (memory, SQLite). 4 x 4 x 2 x 2 = 64 cases.
 *
 * The oracle, by the types alone: the attached call ends (within 3 seconds), and every element it emits and the
 * result it ends with is a value of the receipt's method's Schemas. A receipt whose method is the handle's must end
 * with that invocation's own outcome; one whose method is another's is not that invocation, and fails with
 * `ReceiptNotFound` (as a handle never submitted does on every provider, ticket 32).
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`.
 */
import { Effect, Exit, Layer, Logger, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish } from "./common.js"
import { combinations, Coverage, dimension, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

const METHODS = ["count", "label", "nums", "words"] as const
type MethodName = typeof METHODS[number]
const WHEN = ["after it ended", "while it runs"] as const
const WHERE = ["memory", "SQLite"] as const

const R = Actor.define("prparts", {
  methods: {
    count: { result: Schema.Number },
    label: { result: Schema.String },
    nums: { emits: Schema.Number },
    words: { emits: Schema.String }
  }
})
const later = { t: Call.one(Timer.Sleep) }
const r = Actor.implement(R)({
  methods: {
    count: Method.implement(R.methods.count)({ calls: later, on: { start: ({ request }) => [request.t({ millis: 60 })], response: { t: ({ succeed }) => [succeed(7)] } } }),
    label: Method.implement(R.methods.label)({ calls: later, on: { start: ({ request }) => [request.t({ millis: 60 })], response: { t: ({ succeed }) => [succeed("seven")] } } }),
    nums: Method.implement(R.methods.nums)({ calls: later, on: { start: ({ request, emit }) => [emit(1), request.t({ millis: 60 })], response: { t: ({ emit, succeed }) => [emit(2), succeed()] } } }),
    words: Method.implement(R.methods.words)({ calls: later, on: { start: ({ request, emit }) => [emit("a"), request.t({ millis: 60 })], response: { t: ({ emit, succeed }) => [emit("b"), succeed()] } } })
  }
})
/** What each method's invocation ends with: its elements and its result. */
const expected: Record<MethodName, { readonly elements: ReadonlyArray<unknown>; readonly value: unknown }> = {
  count: { elements: [], value: 7 }, label: { elements: [], value: "seven" }, nums: { elements: [1, 2], value: undefined }, words: { elements: ["a", "b"], value: undefined }
}
const streams = (m: MethodName) => m === "nums" || m === "words"

interface Case { readonly handle: MethodName; readonly receipt: MethodName; readonly when: string; readonly where: string }
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()

type Heard = { readonly elements: ReadonlyArray<unknown>; readonly value: unknown }
const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.suspend(() => {
  const dir = cs.where === "SQLite" ? tempDir(join(scratch, "shem-receipt-parts-")) : undefined
  const platform = dir
    ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, "shem.db"))))
    : ShemProvider.persistent.pipe(Layer.provide(ShemProvider.memoryStore))
  const env = ShemProvider.host(r).pipe(Layer.provideMerge(platform), Layer.provide(Logger.layer([])))
  return Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env)
    const c = Actor.client(R)()
    const submit: Effect.Effect<{ readonly actor: Actor.Id<string>; readonly handle: string }, never, Actor.ClientRequirements<typeof R>> =
      cs.handle === "count" ? c.count.submit() : cs.handle === "label" ? c.label.submit() : cs.handle === "nums" ? c.nums.submit() : c.words.submit()
    const submitted = yield* Effect.provide(submit, ctx)
    if (cs.when === "after it ended") yield* Effect.sleep("300 millis")
    // the receipt as a store gives it back: its parts, decoded by the receipt's method's Schema
    const parts = { actor: { actor: submitted.actor.actor, key: submitted.actor.key }, method: cs.receipt, handle: submitted.handle }
    const attach = Invocation.attach(R)
    const heard: Effect.Effect<Heard, unknown, Layer.Success<typeof env>> =
      cs.receipt === "count" ? Effect.map(Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.count))(parts)), (call) => call), (value) => ({ elements: [], value }))
      : cs.receipt === "label" ? Effect.map(Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.label))(parts)), (call) => call), (value) => ({ elements: [], value }))
      : cs.receipt === "nums" ? Effect.map(Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.nums))(parts)), (call) => Ch.runCollect(call)), (elements) => ({ elements, value: undefined }))
      : Effect.map(Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.words))(parts)), (call) => Ch.runCollect(call)), (elements) => ({ elements, value: undefined }))
    const exit = yield* Effect.exit(Effect.timeout(Effect.provide(heard, ctx), "3 seconds"))
    const m = R.methods[cs.receipt]
    if (Exit.isSuccess(exit)) {
      const { elements, value } = exit.value
      const strays = elements.filter((e) => !Schema.is(m.schemas.emits)(e))
      if (strays.length > 0) return fail(`the ${cs.receipt} receipt's call emitted ${JSON.stringify(strays)}, not values of its method's emits`)
      if (!streams(cs.receipt) && !Schema.is(m.schemas.result)(value)) return fail(`the ${cs.receipt} receipt's call answered ${JSON.stringify(value)} (${typeof value}), not a value of its method's result`)
    }
    if (cs.handle === cs.receipt) {
      if (Exit.isFailure(exit)) return fail(`the receipt did not end with its invocation's outcome: ${String(exit.cause).split("\n")[0]}`)
      const want = expected[cs.handle]
      if (JSON.stringify(exit.value.elements) !== JSON.stringify(want.elements) || exit.value.value !== want.value) return fail(`the receipt heard ${JSON.stringify(exit.value)}, not ${JSON.stringify(want)}`)
      return undefined
    }
    // another method's handle: not that invocation (ReceiptNotFound, ticket 32), never another method's outcome
    if (Exit.isSuccess(exit)) return fail(`the ${cs.receipt} receipt holding a ${cs.handle} handle ended with ${JSON.stringify(exit.value)}, not ReceiptNotFound`)
    if (!(Option.getOrUndefined(Exit.findErrorOption(exit)) instanceof Invocation.ReceiptNotFound)) return fail(`the ${cs.receipt} receipt holding a ${cs.handle} handle ended ${String(exit.cause).split("\n")[0]}, not ReceiptNotFound`)
    return undefined
  })).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n")[0]}`))), Effect.ensuring(Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })))
})

finish(Effect.gen(function* () {
  const dims = [dimension("handle's method", METHODS), dimension("receipt's method", METHODS), dimension("attached", WHEN), dimension("where", WHERE)]
  const cov = new Coverage("receipt-parts", dims)
  yield* shapePass("receipt-parts: a receipt rebuilt from its parts attaches as its method's call only to an invocation of that method, and every value it hears is of that method's type", cov, combinations(dims),
    (row): Case => ({ handle: row["handle's method"] as MethodName, receipt: row["receipt's method"] as MethodName, when: row["attached"]!, where: row["where"]! }),
    runCase, (x) => `${x.handle} handle / ${x.receipt} receipt / ${x.when} / ${x.where}`)
  cov.report()
}))

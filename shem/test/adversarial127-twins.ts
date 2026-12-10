/**
 * Adversarial checks, pass 127 (a type-safety review, under decision 297). `ShemProvider.remote` resolves a caller's
 * definition against the implementation's by their JSON, and each side reads values through its own Schemas (the
 * caller encodes with its definition, the callee decodes with its own: internal/execute.ts, "two definitions agree on
 * the encoded form only (which resolution compares)"). A function's received elements skipped both: a caller whose
 * definition receives numbers carried as strings (`Schema.NumberFromString`) sent `1`, and the callee, whose
 * definition receives strings, read the number `1` as its string (T1: a value of a type the types call impossible;
 * G4: a value does not cross unchanged). Its arguments, results, errors and emitted elements, and every actor position, were
 * already read through each side's Schemas. And `Actor.create` encoded its argument with the hosted definition's
 * constructor, not the caller's (as `Actor.client` and every call do): a creation with a value of the caller's type
 * died as "Expected string" (G4: a value of the declared Schema refused). Every position and kind:
 * `properties/twin-definitions.ts`.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Cause, Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

// the implementation's definition: it receives strings, and reports the type of each one it heard
const Heard = Fn.define("adv127heard", { receives: Schema.String, result: Schema.String })
// the caller's: the same JSON, read as numbers
const Sent = Fn.define("adv127heard", { receives: Schema.NumberFromString, result: Schema.String })
const heard = Fn.implement(Heard)(() =>
  Fn.fold("", (seen: string, s: string) => s === "0" ? Cause.Done(seen) : `${seen}${typeof s} ${JSON.stringify(s)};`))

const sendAll = (platform: typeof ShemProvider.memory) => Effect.runPromise(Effect.gen(function* () {
  const c = Fn.client(Sent)
  return yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), c()))
}).pipe(Effect.timeout("3 seconds"), Effect.provide(ShemProvider.remote({ functions: [Sent] }).pipe(
  Layer.provide(ShemProvider.register(Heard)), Layer.provide(heard), Layer.provideMerge(platform)))))

await check("ADV127-1 a remote function hears each element its caller sends as a value of its own Schema (it heard the caller's numbers as its strings)", async () => {
  const seen = await sendAll(ShemProvider.memory)
  if (seen !== `string "1";string "2";`) throw new Error(`the callee heard ${seen || "nothing (it never heard its \"0\")"}`)
})

await check("ADV127-2 the same over a persistent provider", async () => {
  const seen = await sendAll(ShemProvider.persistent.pipe(Layer.provide(ShemProvider.memoryStore)))
  if (seen !== `string "1";string "2";`) throw new Error(`the callee heard ${seen || "nothing (it never heard its \"0\")"}`)
})

// the hosted actor's definition: constructed from a string, which it reports with its type
const Made = Actor.define("adv127made", { make: Schema.String, methods: { what: { result: Schema.String } } })
// the caller's: the same JSON, read as a number
const Asked = Actor.define("adv127made", { make: Schema.NumberFromString, methods: { what: { result: Schema.String } } })
const made = Actor.implement(Made)({ state: Schema.String, methods: { what: ({ state, succeed }) => [succeed(`${typeof state} ${JSON.stringify(state)}`)] },
  on: { start: ({ argument: s }) => ({ state: s }) } })

await check("ADV127-3 Actor.create through another definition that agrees on JSON encodes its argument with the caller's Schema (it died: \"Expected string\")", async () => {
  const what = await Effect.runPromise(Effect.gen(function* () {
    const c = yield* Actor.create(Asked)(5)
    return yield* c.what()
  }).pipe(Effect.timeout("3 seconds"), Effect.provide(ShemProvider.remote({ actors: [Asked] }).pipe(
    Layer.provideMerge(ShemProvider.host(made)), Layer.provideMerge(ShemProvider.memory)))))
  if (what !== `string "5"`) throw new Error(`the actor was made from ${what}`)
})

if (failed) process.exitCode = 1

/**
 * Adversarial checks, pass 126 (a type-safety review, under decision 297). A policy's `timeout` is any
 * `Duration.Input` (the guide: "a `DurationObject` (`{ seconds: 1 }`) among them, whose keys are checked"), and
 * `Fn.implement` refuses only "a `timeout` that is no duration of zero or more". A DurationObject's fields are
 * additive, so `{ seconds: 2, milliseconds: -500 }` is 1.5 seconds, a duration of zero or more, as Effect reads it, and
 * as the tuple `[2, -500000000]`, which `Fn.implement` took. The types take both; the run time refused the object when
 * the implementation was built ("the timeout's milliseconds -500 is not a count of zero or more": T1, an operation
 * refused at build that the types accept, the class of pass 125). Compile-time side: adversarial126-types.ts.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Duration, Effect, Schema } from "effect"
import { Fn } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

const F = Fn.define("adv126f", { argument: { x: Schema.Number }, result: Schema.Number })
const answered = (timeout: Duration.Input) =>
  Effect.runPromise(Effect.flatMap(Fn.client(F), (c) => c({ x: 1 })).pipe(Effect.provide(Fn.implement(F)(({ x }) => Effect.succeed(x + 1), { timeout }))))

await check("ADV126-1 a DurationObject with a negative field in a whole of zero or more is taken, as the tuple of the same duration is, and the call answers (it was refused when built: \"not a count of zero or more\")", async () => {
  for (const timeout of [{ seconds: 2, milliseconds: -500 }, { minutes: 1, seconds: -30 }, { seconds: 1, milliseconds: -1000 }, [2, -500_000_000] as const]) {
    const n = await answered(timeout)
    if (n !== 2) throw new Error(`the call with timeout ${JSON.stringify(timeout)} answered ${n}`)
  }
})

await check("ADV126-2 a DurationObject whose whole is negative is still refused when built, naming its negative field; the timeout is still honoured", async () => {
  for (const [timeout, field] of [[{ seconds: -1 }, "seconds"], [{ seconds: 1, milliseconds: -1500 }, "milliseconds"]] as const) {
    let refused: unknown
    try { Fn.implement(F)(({ x }) => Effect.succeed(x), { timeout }) } catch (e) { refused = e }
    if (!String(refused).includes(`timeout's ${field}`)) throw new Error(`timeout ${JSON.stringify(timeout)} was ${refused === undefined ? "taken" : `refused as ${String(refused)}`}`)
  }
  // (and the 1.5 seconds are 1.5 seconds: a call slower than that ends interrupted)
  const exit = await Effect.runPromiseExit(Effect.flatMap(Fn.client(F), (c) => c({ x: 1 })).pipe(
    Effect.provide(Fn.implement(F)(({ x }) => Effect.as(Effect.sleep("3 seconds"), x), { timeout: { seconds: 2, milliseconds: -1900 } }))))
  if (exit._tag !== "Failure") throw new Error("a call of 3 seconds under a 100 ms timeout answered")
})

if (failed) process.exit(1)

/**
 * Adversarial checks, pass 125 (a type-safety review, under decision 297). A policy's `timeout` is any
 * `Duration.Input` (the guide: "a `DurationObject` (`{ seconds: 1 }`) among them, whose keys are checked"), and
 * `Fn.implement` refuses only "a `timeout` that is no duration of zero or more". `{ seconds: Infinity }` is a
 * duration of zero or more: Effect reads it as no time limit, as it reads the number `Infinity`, which `Fn.implement`
 * takes. The types take it; the run time refused it when the implementation was built ("the timeout's seconds
 * Infinity is not a finite count of zero or more"), while `{ minutes: 1e308, hours: 1e308 }`, as infinite in total,
 * was taken (T1: an operation refused at build that the types accept). Compile-time side: adversarial125-types.ts.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Duration, Effect, Schema } from "effect"
import { Fn } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

const F = Fn.define("adv125f", { argument: { x: Schema.Number }, result: Schema.Number })
const answered = (timeout: Duration.Input) =>
  Effect.runPromise(Effect.flatMap(Fn.client(F), (c) => c({ x: 1 })).pipe(Effect.provide(Fn.implement(F)(({ x }) => Effect.succeed(x + 1), { timeout }))))

await check("ADV125-1 a timeout of { seconds: Infinity } is taken, as Infinity is, and the call answers (it was refused when built: \"not a finite count\")", async () => {
  for (const timeout of [Infinity, { seconds: Infinity }, { milliseconds: Infinity }, { minutes: 1e308, hours: 1e308 }]) {
    const n = await answered(timeout)
    if (n !== 2) throw new Error(`the call with timeout ${JSON.stringify(timeout)} answered ${n}`)
  }
})

await check("ADV125-2 a DurationObject's field that is NaN or negative is still refused when built, naming it", () => {
  for (const timeout of [{ seconds: Number.NaN }, { seconds: -1 }]) {
    let refused: unknown
    try { Fn.implement(F)(({ x }) => Effect.succeed(x), { timeout }) } catch (e) { refused = e }
    if (!String(refused).includes("timeout's seconds")) throw new Error(`timeout ${String(timeout.seconds)} seconds was ${refused === undefined ? "taken" : `refused as ${String(refused)}`}`)
  }
})

if (failed) process.exit(1)

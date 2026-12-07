// Adversarial compile-time checks, pass 126 (a type-safety review, under decision 297). Type-only: every check is
// inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept. (The run that showed the hole is in adversarial126-policy.ts.)
import { Effect, Schema } from "effect"
import { Fn } from "../src/shem/index.js"

// (1: T1. A policy's `timeout` is any `Duration.Input`, and a DurationObject's fields are additive: `{ seconds: 2,
// milliseconds: -500 }` is 1.5 seconds, as the tuple `[2, -500000000]` is. The types take both; the run time refused
// the object when the implementation was built ("the timeout's milliseconds -500 is not a count of zero or more").
// Every duration shape, a negative part in a whole of zero or more among them: `properties/options-sites.ts`.)
const F126 = Fn.define("f126", { argument: { x: Schema.Number }, result: Schema.Number })
// accepted, and built: a negative part in a positive whole, as an object and as a tuple
export const mixedObjectTimeout126 = () => Fn.implement(F126)(({ x }) => Effect.succeed(x), { timeout: { seconds: 2, milliseconds: -500 } })
export const mixedTupleTimeout126 = () => Fn.implement(F126)(({ x }) => Effect.succeed(x), { timeout: [2, -500_000_000] })
// refused: a field that is no number
// @ts-expect-error a DurationObject's field is a number
export const stringFieldTimeout126 = () => Fn.implement(F126)(({ x }) => Effect.succeed(x), { timeout: { seconds: 2, milliseconds: "-500" } })

// Adversarial compile-time checks, pass 125 (a type-safety review, under decision 297). Type-only: every check is
// inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept. (The run that showed the hole is in adversarial125-policy.ts.)
import { Effect, Schema } from "effect"
import { Fn } from "../src/shem/index.js"

// (1: T1. A policy's `timeout` is any `Duration.Input` (the guide: "a `DurationObject` (`{ seconds: 1 }`) among them"),
// and `{ seconds: Infinity }` is one: Effect reads it as no time limit, as it reads `Infinity`, which `Fn.implement`
// takes. The types take both; the run time refused the object when the implementation was built ("the timeout's
// seconds Infinity is not a finite count of zero or more"). Every number shape of a duration, as a number and as a
// DurationObject's field: `properties/options-sites.ts`, the policy's `timeout`.)
const F125 = Fn.define("f125", { argument: { x: Schema.Number }, result: Schema.Number })
// accepted, and built: an infinite timeout, as a number and as a DurationObject's field
export const infiniteTimeout125 = () => Fn.implement(F125)(({ x }) => Effect.succeed(x), { timeout: Infinity })
export const infiniteObjectTimeout125 = () => Fn.implement(F125)(({ x }) => Effect.succeed(x), { timeout: { seconds: Infinity } })
// refused: a field that is no number
// @ts-expect-error a DurationObject's field is a number
export const stringFieldTimeout125 = () => Fn.implement(F125)(({ x }) => Effect.succeed(x), { timeout: { seconds: "1" } })

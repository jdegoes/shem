// Adversarial compile-time checks, pass 122 (a type-safety review, under decision 297). Type-only: every check is
// inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept. (The run that showed the hole is in adversarial122.ts.)
import { Effect, Layer, Schema } from "effect"
import { Actor, Harness, Model, ShemProvider } from "../src/shem/index.js"

// (1: T1. A creation, `Actor.create(D)`, is a function definition and a tool of a loop harness: these types take it,
// and its requirement, `D` available, is the harness's. The run time refused the harness when built ("tools an array is not a
// list of tools": a creation is a callable value, and the options check took only objects). The check now takes every
// function definition and method tool. Every tool shape: `properties/options-sites.ts`, the harness's `tools`.)
const C122 = Actor.define("c122", { methods: { next: { result: Schema.Number } } })
const c122 = Actor.implement(C122)({ methods: { next: ({ succeed }) => [succeed(1)] } })
const model122 = Model.scripted(() => ({ text: "done" }))
// accepted: the created actor type is hosted beside the harness
export const creationTool122 = () => Effect.runPromise(Effect.scoped(Effect.provide(Effect.void,
  ShemProvider.host(Harness.loop({ tools: [Actor.create(C122)] })).pipe(Layer.provide(model122),
    Layer.provide(ShemProvider.host(c122)), Layer.provideMerge(ShemProvider.memory)))))
// refused: the actor type it creates is available nowhere
export const creationToolUnhosted122 = () => {
  const env = ShemProvider.host(Harness.loop({ tools: [Actor.create(C122)] })).pipe(Layer.provide(model122), Layer.provideMerge(ShemProvider.memory))
  // @ts-expect-error the creation tool needs its actor type available (ActorAvailable<"c122", ...>)
  return Effect.runPromise(Effect.scoped(Effect.provide(Effect.void, env)))
}

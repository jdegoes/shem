// Adversarial compile-time checks, pass 113 (a type-safety review, under decision 297): the public API outside the
// slot keys passes 109 to 112 worked over (provider `serve`s, client forms, receipts, Http, MCP, tools, options).
// Type-only: every check is inside a function never called. A plain line that errors is a correct program the types
// reject; a `@ts-expect-error` line, a wrong program they accept, or a correct one they reject at a documented limit.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"

// (1: T1. A method tool bound to an id typed by its actor type's name alone (`Actor.Id<"ap113">`, as a helper's
// parameter is typed) made `Fn.toolkit`'s handlers need `ActorEvidence<"ap113", any>`, which the evidence of any
// definition of that name met. The guide (Workspaces and tools): "its handlers need that actor type available (the
// definition its id names), as `Actor.attach` does"; and (Checked at compile time) "a different definition of the
// same name does not count, for actors as for functions". With another definition of the name hosted, whose `approve`
// answers a number, the program compiled and the handlers' Layer died when built: "Error: Fn.toolkit: the ap113
// available here has no method approve like the tool's". It now needs `ActorWithMethod<"ap113", "approve", Sg>`
// (internal/launch.ts): the evidence of a definition of that name whose `approve` fits the tool's. `types-tools.ts`
// covers every shape: against the old types it finds 12 holes.)
const Approver113 = Actor.define("ap113", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.String }, decide: { argument: Schema.Boolean } } })
const Other113 = Actor.define("ap113", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Number } } })
const Without113 = Actor.define("ap113", { methods: { decide: { argument: Schema.Boolean } } })
const approver113 = Actor.implement(Approver113)({ methods: { approve: ({ succeed }) => [succeed("yes")], decide: () => [] } })
const other113 = Actor.implement(Other113)({ methods: { approve: ({ succeed }) => [succeed(7)] } })
const without113 = Actor.implement(Without113)({ methods: { decide: () => [] } })
const handlers113 = (to: Actor.Id<"ap113">) => Fn.toolkit(Actor.tool(Approver113.methods.approve, { to })).handlers
const built113 = <R>(env: Layer.Layer<R, never, never>) => (to: Actor.Id<"ap113">) =>
  Effect.scoped(Layer.build(handlers113(to))).pipe(Effect.provide(env))
export const toolkitOfItsDefinition113 = (to: Actor.Id<"ap113">) => {
  const e: Effect.Effect<unknown, unknown, never> = built113(ShemProvider.host(approver113).pipe(Layer.provideMerge(ShemProvider.memory)))(to)
  return e
}
export const toolkitOfAnotherDefinition113 = (to: Actor.Id<"ap113">) => {
  // @ts-expect-error the ap113 hosted answers approve with a number, the tool's with a string
  const e: Effect.Effect<unknown, unknown, never> = built113(ShemProvider.host(other113).pipe(Layer.provideMerge(ShemProvider.memory)))(to)
  return e
}
export const toolkitOfDefinitionWithoutMethod113 = (to: Actor.Id<"ap113">) => {
  // @ts-expect-error the ap113 hosted has no approve
  const e: Effect.Effect<unknown, unknown, never> = built113(ShemProvider.host(without113).pipe(Layer.provideMerge(ShemProvider.memory)))(to)
  return e
}

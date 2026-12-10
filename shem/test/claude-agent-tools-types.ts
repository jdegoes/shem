// Type-only (never run): `ClaudeAgent.harness` takes `Harness.loop`'s options, typed alike (decision 391): what the
// loop's types refuse, its types refuse, and its tools' requirements are the actor implementation's, so a function
// tool not provided is a compile error, as with the loop.
import { Effect, Layer, Schema } from "effect"
import { Actor, ClaudeAgent, Fn, Harness, Model, ShemProvider } from "../src/shem/index.js"

const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number })
const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length))
const Ticks = Fn.define("ticks", { description: "Stream ticks", emits: Schema.Number })
const Clock = Actor.define("clock391t", { methods: { wait: { argument: { ms: Schema.Number } } } })
const query: ClaudeAgent.QueryFunction = () => { throw new Error("unused") }
const sdk = Layer.merge(ClaudeAgent.layer(query), ClaudeAgent.memorySessions)
const model = Model.scripted(() => ({ text: "" }))

// A function tool provided: the harness builds with nothing left to provide.
export const provided: Layer.Layer<any, never, never> = ShemProvider.host(ClaudeAgent.harness({ tools: [Price] })).pipe(
  Layer.provide(ClaudeAgent.run), Layer.provide(Layer.merge(sdk, price)), Layer.provide(ShemProvider.memory))

export const missingTool = () => {
  // @ts-expect-error the harness's tool price is not implemented
  const l: Layer.Layer<any, never, never> = ShemProvider.host(ClaudeAgent.harness({ tools: [Price] })).pipe(Layer.provide(ClaudeAgent.run), Layer.provide(sdk), Layer.provide(ShemProvider.memory))
  return l
}
// (the loop alike)
export const missingLoopTool = () => {
  // @ts-expect-error the harness's tool price is not implemented
  const l: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: [Price] })).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return l
}

export const namedTwice = () => {
  // @ts-expect-error a tool name used twice is a requirement no Layer provides
  const l: Layer.Layer<any, never, never> = ShemProvider.host(ClaudeAgent.harness({ tools: [Price, Price] })).pipe(Layer.provide(ClaudeAgent.run), Layer.provide(Layer.merge(sdk, price)), Layer.provide(ShemProvider.memory))
  return l
}
export const streaming = () => {
  // @ts-expect-error a streaming function is not a tool
  const l: Layer.Layer<any, never, never> = ShemProvider.host(ClaudeAgent.harness({ tools: [Ticks] })).pipe(Layer.provide(ClaudeAgent.run), Layer.provide(sdk), Layer.provide(ShemProvider.memory))
  return l
}

export const refused = () => [
  // @ts-expect-error a method is a tool only through Actor.tool(method, { to }) or a binding
  ClaudeAgent.harness({ tools: [Clock.methods.wait] }),
  // @ts-expect-error not an option of the loop's
  ClaudeAgent.harness({ tool: [Price] }),
  // @ts-expect-error a step limit is a number
  ClaudeAgent.harness({ maxSteps: "3" }),
  // @ts-expect-error workspaceTools is true, false or { exclude }
  ClaudeAgent.harness({ workspaceTools: "yes" }),
  // @ts-expect-error exclude names the workspace's methods
  ClaudeAgent.harness({ workspaceTools: { exclude: ["delete"] } }),
  // @ts-expect-error context files are a list of paths
  ClaudeAgent.harness({ contextFiles: "AGENTS.md" }),
  // @ts-expect-error a skill has a name, a description and a path
  ClaudeAgent.harness({ skills: [{ name: "review" }] }),
  // the options the loop takes
  ClaudeAgent.harness({ workspaceTools: { exclude: ["exec"] }, contextFiles: [], skills: [{ name: "r", description: "d", path: "p" }], maxSteps: 3, as: Harness.named("claude391t") })
]

export const runOwned = () => {
  // @ts-expect-error maxTurns is set by each run (the harness's maxSteps)
  const l: Layer.Layer<ClaudeAgent.Sdk> = ClaudeAgent.layer(query, { maxTurns: 3 })
  return l
}

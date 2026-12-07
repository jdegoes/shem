// Adversarial compile-time checks, pass 15: type-safety holes an adversarial
// read found (decision 197). Each expected error names a wrong program that
// once compiled.
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import type * as McpServer from "effect/ai/McpServer"
import { Actor, Fn, Harness, Mcp, ShemProvider, TestRuntime } from "../src/shem/index.js"

// 1. (Incomplete, decision 196: `NotATool`/`StreamsAsTool`.) A streaming
//    function or method whose yields are `Schema.Unknown` is taken as a tool
//    by `Fn.toolkit` and `Mcp.serve`: `StreamsAsTool` reads `unknown extends Y`
//    as "a signature known only at runtime" (an MCP tool's), though this one
//    is fully known and streams. `checkTools` refuses it when the list is
//    built; the native harness's `Unary` rejects the same function statically.
const YieldsUnknown = Fn.define("yu15", { argument: { x: Schema.Number }, result: Schema.Number, yields: Schema.Unknown })
const yieldsUnknown = Fn.implement(YieldsUnknown)(({ x }) => Ch.end(x))
export const toolkitStreamingUnknown = () => {
  const { handlers } = Fn.toolkit(YieldsUnknown)
  // @ts-expect-error yu15 streams: it is not a tool
  const layer: Layer.Layer<any, never, ShemProvider.ShemProvider> = handlers.pipe(Layer.provide(yieldsUnknown))
  return layer
}
export const mcpServeStreamingUnknown = () => {
  // @ts-expect-error yu15 streams: it is not a tool
  const layer: Layer.Layer<never, never, McpServer.McpServer> = Mcp.serve(YieldsUnknown).pipe(Layer.provide(yieldsUnknown))
  return layer
}
const Feed = Actor.define("feed15", { methods: { watch: { result: Schema.Number, yields: Schema.Unknown } } })
const feed = Actor.implement(Feed)({ methods: { watch: ({ succeed }) => [succeed(1)] } })
export const toolkitStreamingUnknownMethod = () => {
  const { handlers } = Fn.toolkit(Actor.tool(Feed.methods.watch, { to: Actor.upsert(Feed)() }))
  // @ts-expect-error feed15.watch streams: it is not a tool
  const layer: Layer.Layer<any, never, ShemProvider.ShemProvider> = handlers.pipe(Layer.provide(ShemProvider.host(feed)))
  return layer
}

// 2. (Incomplete, the same test elsewhere.) The native harness's `Unary`
//    (`OneValue`) reads `string extends Sg["name"]` as "known only at
//    runtime", so a streaming function whose name is typed `string` (a name
//    from configuration) is taken as a tool; `Harness.native` refuses it
//    when built. (`Fn.toolkit` rejects the same function, through its parts.)
declare const configuredName: string
const StreamsByName = Fn.define(configuredName, { argument: { x: Schema.Number }, result: Schema.Number, yields: Schema.Number })
// (since decision 251 the harness takes its list as given, refusing a streaming tool in its needs: where it is hosted)
export const nativeStreamingNamedString = () => {
  const harness = Harness.native({ tools: [StreamsByName], workspaceTools: false })
  // @ts-expect-error the function streams: it is not a tool
  const hosted: Layer.Layer<any, never, ShemProvider.ShemProvider> = ShemProvider.host(harness)
  return hosted
}

// 3. `TestRuntime.messageClient(d, id)` infers the id's actor type from the
//    id alone, so an id typed `Actor.Id<string>` (what `ids()` returns) is
//    taken for any definition, and its messages go to whatever actor the id
//    names. `invoke` and `Actor.attach` both refuse such an id.
const Counter = Actor.define("counter15", { methods: { value: { result: Schema.Number } } })
declare const runtime: TestRuntime
declare const someId: Actor.Id<string>
export const messageClientUntypedId = () => {
  // @ts-expect-error the id's actor type is not known to be counter15
  const client = runtime.messageClient(Counter, someId)
  return client
}

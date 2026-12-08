// Clients as tools (decision 345): Fn.tool names a client, a composite
// included, and Fn.toolkit and Mcp.serve take it. A tool call through the
// toolkit behaves as the client's call, on success and on error, and the
// tool's Schemas are the client's. Harness.native refuses a client tool: a
// durable turn calls functions by address.
import assert from "node:assert/strict"
import { Effect, Layer, Schema, Stream } from "effect"
import { Fn, Harness, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Parse = Fn.define("parse", { argument: { text: Schema.String }, result: Schema.Struct({ item: Schema.String }), error: Schema.Literal("unparseable"), description: "Parse an order." })
const parse = Fn.implement(Parse)(({ text }) => text === "" ? Effect.fail("unparseable" as const) : Effect.succeed({ item: text }))
const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") })
const price = Fn.implement(Price)(({ item }) => item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const))

const quote = Fn.andThen(Fn.client(Parse), Fn.client(Price))
const quoteTool = Fn.tool(quote, { name: "quote", description: "Price an order." })
const shown = Fn.tool(Fn.map(Fn.client(Price), Schema.String, (n) => `$${n}`), { name: "shown" })

/** The results a toolkit's handler streams for one call: each `{ result, isFailure }`. */
const handle = (tk: any, name: string, params: unknown) =>
  Effect.flatMap(tk.handle(name, params), (s: any) => Stream.runCollect(s)) as Effect.Effect<ReadonlyArray<{ readonly result: unknown; readonly isFailure: boolean }>>

const program = Effect.gen(function* () {
  // T1. A client tool's call is the client's call; its failure goes back to the model.
  const { toolkit, handlers } = Fn.toolkit(quoteTool, shown, Parse)
  const tk: any = yield* Effect.provide(toolkit as unknown as Effect.Effect<unknown>, handlers as unknown as Layer.Layer<never>)
  const r1 = yield* Effect.provide(handle(tk, "quote", { text: "tea" }), handlers as never)
  assert.deepEqual(r1.map((r) => [r.result, r.isFailure]), [[3, false]])
  const r2 = yield* Effect.provide(handle(tk, "quote", { text: "milk" }), handlers as never)
  assert.deepEqual(r2.map((r) => [r.result, r.isFailure]), [["unknown item", true]])
  const r3 = yield* Effect.provide(handle(tk, "shown", { item: "tea" }), handlers as never)
  assert.deepEqual(r3.map((r) => r.result), ["$3"])
  ok("T1 a client tool's call through Fn.toolkit is the client's call, on success and on error")

  // T2. Its Schemas are the client's; its description the one given, else the client's.
  const tools = (tk as { tools: Record<string, { description?: string; parametersSchema: unknown; successSchema: unknown }> }).tools
  assert.equal(tools.quote!.description, "Price an order.")
  assert.equal(tools.quote!.successSchema !== undefined, true)
  assert.equal(Fn.tool(Fn.client(Parse), { name: "p" }).description, "Parse an order.")
  assert.equal(tools.parse!.description, "Parse an order.")
  ok("T2 a client tool takes the client's Schemas, and its description unless one is given")

  // T3. What the types cannot see is refused when called.
  assert.throws(() => (Fn.tool as any)(Price, { name: "x" }), /a function's definition is a tool as it is/)
  assert.throws(() => (Fn.tool as any)(quote, {}), /give the tool a \{ name \}/)
  assert.throws(() => Fn.toolkit(quoteTool, Fn.tool(Fn.client(Parse), { name: "quote" }) as never), /"quote" used twice/)
  assert.throws(() => Harness.native({ tools: [quoteTool] as never }), /a list of tools|by address/)
  const Count = Fn.define("count", { argument: { to: Schema.Number }, yields: Schema.Number })
  assert.throws(() => Fn.toolkit(Fn.tool(Fn.client(Count), { name: "count" }) as never), /streams/)
  ok("T3 a definition given to Fn.tool, a missing name, a name used twice, a native harness and a streaming client are refused")
})

Effect.runPromise(program.pipe(Effect.provide(Layer.mergeAll(parse, price).pipe(Layer.provideMerge(ShemProvider.memory))))).catch((e) => { console.error(e); process.exit(1) })

// T4 (type-only): a client tool's needs are the toolkit's; a native harness takes no client tool.
export const typeOnly = () => {
  const { handlers } = Fn.toolkit(quoteTool)
  const h: Layer.Layer<any, never, Fn.AvailableOf<Fn.SignatureOf<typeof Parse>> | Fn.AvailableOf<Fn.SignatureOf<typeof Price>>> = handlers
  // @ts-expect-error a native harness's tools are addresses (definitions, method tools)
  Harness.native({ tools: [quoteTool] })
  // @ts-expect-error a name used twice
  Fn.toolkit(quoteTool, Fn.tool(Fn.client(Parse), { name: "quote" })).handlers.pipe(Layer.provide(Layer.mergeAll(parse, price)), Layer.provide(ShemProvider.memory), Layer.launch, Effect.runPromise)
  return h
}

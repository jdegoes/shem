/**
 * MCP, both ways, through Effect AI:
 *
 * - **Serve** Shem functions as MCP tools: `Mcp.serve(Price, Search)` is a
 *   Layer registering their toolkit with Effect AI's `McpServer` (it needs
 *   each function available, as any caller does).
 * - **Import** an MCP server's tools as Shem functions: `Mcp.tools(client)`
 *   gives their definitions and a Layer implementing them, for a native
 *   harness's `tools`; or, untyped, as ambient Shem functions:
 *   `Mcp.publish(client)` lists the server's tools and publishes each to
 *   the provider's ambient environment (untyped, with an argument Schema
 *   rebuilt from the tool's JSON Schema), so agents can discover and call
 *   them like any ambient function.
 */
import { Effect, JsonSchema, Layer, Schema, SchemaRepresentation } from "effect"
import type * as McpClient from "effect/ai/McpClient"
import * as McpServer from "effect/ai/McpServer"
import type { Definition, Fn, Signature } from "./internal/function.js"
import type { FnAvailable, FnAvailableOf, FunctionService } from "./internal/launch.js"
import { fnKey, ShemProvider } from "./internal/launch.js"
import type { ClientTool, NamedTwice, NotATool } from "./internal/tools.js"
import { toolkitForMcp } from "./internal/tools.js"

/** Serve these Shem functions, or clients named as tools (`Fn.tool`), as tools of the MCP server in context. */
export const serve = <const Fs extends ReadonlyArray<Fn<any> | ClientTool<any, any, any>>>(...fns: Fs): Layer.Layer<never, never, McpServer.McpServer | (Fs[number] extends infer F ? F extends Definition<infer Sg> ? FnAvailableOf<Sg> : F extends ClientTool<any, any, infer R> ? R : never : never) | NamedTwice<Fs> | NotATool<Fs>> => {
  const t = toolkitForMcp(...(fns as unknown as []))   // which checks the list again when built
  return McpServer.toolkit(t.toolkit as never).pipe(Layer.provide(t.handlers as never)) as never
}

/** A tool as a server lists it. */
export interface ListedTool { readonly name: string; readonly description?: string | undefined; readonly inputSchema: unknown }
/** What a server answers a tool call. */
export interface CallResult {
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string | undefined }>
  readonly structuredContent?: unknown
  readonly isError?: boolean | undefined
}
/** An MCP client at the protocol's level (McpTest's `makeClient` gives one): `tools/list` answers one page,
 *  `{ tools }`, and a tool is called by its name. */
export interface RpcToolSource {
  readonly listTools: () => Effect.Effect<{ readonly tools: ReadonlyArray<ListedTool> }, unknown>
  readonly callTool: (request: { readonly name: string; readonly arguments?: Record<string, unknown> }) => Effect.Effect<CallResult, unknown>
}
/** The MCP clients this takes: Effect AI's connected `McpClient` (whose `listTools` answers every page's tools,
 *  and whose `callTool` takes the listed descriptor), or a protocol-level client (`RpcToolSource`, as McpTest's). */
export type ToolSource = McpClient.McpClient | RpcToolSource
/** A client's tools, and how to call one, whichever form it has (told apart by what `listTools` answers). */
const connect = (source: ToolSource): Effect.Effect<{ readonly tools: ReadonlyArray<ListedTool>; readonly call: (tool: ListedTool, args: Record<string, unknown>) => Effect.Effect<CallResult, unknown> }, unknown> =>
  Effect.map((source.listTools as () => Effect.Effect<ReadonlyArray<ListedTool> | { readonly tools: ReadonlyArray<ListedTool> }, unknown>)(), (r) =>
    Array.isArray(r)
      // Effect AI's McpClient: the descriptor itself is what it calls
      ? { tools: r as ReadonlyArray<ListedTool>, call: (tool, args) => (source.callTool as (p: { readonly tool: ListedTool; readonly arguments?: Record<string, unknown> }) => Effect.Effect<CallResult, unknown>)({ tool, arguments: args }) }
      : { tools: (r as { readonly tools: ReadonlyArray<ListedTool> }).tools, call: (tool, args) => (source as RpcToolSource).callTool({ name: tool.name, arguments: args }) })

/** A schema whose refs all name definitions under `prefix` (what the importer resolves): its named schemas,
 *  under `definitions` or `$defs` alike, and any other local pointer (`#/properties/x`, as zod v3 writes a
 *  reused or recursive schema; `#`, the root) moved to a definition of its own, cycles included. */
const namedRefs = (root: Record<string, unknown>, prefix: string): { schema: Record<string, unknown>; definitions: Record<string, unknown> } => {
  const { $defs, definitions: defs07, ...body } = root as { $defs?: Record<string, unknown>; definitions?: Record<string, unknown> }
  const named: Record<string, unknown> = { ...defs07, ...$defs }
  const pointers = new Map<string, string>()
  let next = 0
  const pending: Array<[string, unknown]> = []
  const resolve = (pointer: string): unknown => pointer.split("/").slice(1).reduce<unknown>((at, part) => {
    const k = decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~")
    return at !== null && typeof at === "object" && Object.hasOwn(at, k) ? (at as Record<string, unknown>)[k] : undefined
  }, root)
  const refOf = (ref: string): string => {
    const m = /^#\/(?:definitions|\$defs)\/([^/]+)$/.exec(ref)
    if (m) return prefix + m[1]
    if (ref !== "#" && !ref.startsWith("#/")) return ref
    let name = pointers.get(ref)
    if (name === undefined) {
      const target = resolve(ref)
      if (target === undefined) return ref
      // (a name neither the server's own definitions nor an earlier pointer use: one running counter)
      do name = `shem.ref${next++}`; while (Object.hasOwn(named, name))
      pointers.set(ref, name)
      pending.push([name, target])
    }
    return prefix + name
  }
  const rewrite = (j: unknown): unknown =>
    Array.isArray(j) ? j.map(rewrite)
    : j !== null && typeof j === "object" ? Object.fromEntries(Object.entries(j).map(([k, v]) => [k, k === "$ref" && typeof v === "string" ? refOf(v) : rewrite(v)]))
    : j
  const schema = rewrite(body) as Record<string, unknown>
  const definitions: Record<string, unknown> = Object.fromEntries(Object.entries(named).map(([k, v]) => [k, rewrite(v)]))
  for (let i = 0; i < pending.length; i++) {
    const [name, target] = pending[i]!
    const { $defs: _a, definitions: _b, $schema: _c, ...t } = (target !== null && typeof target === "object" && !Array.isArray(target) ? target : {}) as Record<string, unknown>
    definitions[name] = target !== null && typeof target === "object" && !Array.isArray(target) ? rewrite(t) : target
  }
  return { schema, definitions }
}
/** An MCP tool as an untyped Shem function (JSON in, JSON out). */
const functionOf = (callTool: (tool: ListedTool, args: Record<string, unknown>) => Effect.Effect<CallResult, unknown>, tool: ListedTool): FunctionService => {
  // a server's tool names are its own: one Shem keeps (`shem.sleep`, `create:…`) would be taken for a timer or a creation
  if (/^(shem\.|create:)/.test(tool.name)) throw new Error(`Mcp: the server's tool ${tool.name} has a name Shem keeps (shem., create:)`)
  // (as Fn.define refuses them: a URL path cannot carry them)
  if (tool.name === "" || tool.name === "." || tool.name === "..") throw new Error(`Mcp: the server's tool "${tool.name}" has a name a URL path cannot carry`)
  const argument = (() => {
    // with the schema's own definitions (a server puts named schemas under `$defs`, as Mcp.serve does);
    // failing that, any object (an MCP tool's input is always one)
    // a draft-07 schema (its `$schema`, or `definitions`) converted to 2020-12 first (refs, tuples); a
    // `pattern` imported as a plain string (patterns are checked by the server, which owns the tool)
    try {
      const raw = (tool.inputSchema ?? {}) as { $schema?: string; definitions?: unknown }
      const draft07 = (typeof raw.$schema === "string" && raw.$schema.includes("draft-07")) || raw.definitions !== undefined
      const { schema, definitions } = namedRefs(raw, draft07 ? "#/definitions/" : "#/$defs/")
      const doc = draft07 ? JsonSchema.fromSchemaDraft07({ ...schema, definitions } as never)
        : { dialect: "draft-2020-12", schema, definitions }
      return SchemaRepresentation.fromJsonSchemaDocument(doc as never, { patterns: "ignore" } as never)
    }
    catch { return Schema.Record(Schema.String, Schema.Unknown) }
  })()
  const definition = {
    kind: "function", name: tool.name, owner: "",
    ...(tool.description ? { description: tool.description } : {}),
    schemas: { argument, result: Schema.Unknown, error: Schema.Unknown, yields: Schema.Never, receives: Schema.Never }
  } as unknown as Fn<McpSignature>
  return {
    definition,
    call: (a: unknown) => Effect.flatMap(Effect.orDie(callTool(tool, a as Record<string, unknown>)), (r) => {
      // the structured content, or the text: one block as JSON (as Mcp.serve answers), several kept, each as text
      const value = r.structuredContent ?? (() => {
        const texts = r.content.filter((c) => c.type === "text").map((c) => c.text ?? "")
        if (texts.length > 1) return texts
        const t = texts[0]
        try { return t === undefined ? null : JSON.parse(t) } catch { return t }
      })()
      return r.isError ? Effect.fail(value) : Effect.succeed(value)
    })
  }
}

/** An MCP server's tools as Shem functions: their definitions (argument
 *  Schemas rebuilt from the tools' JSON Schemas; results untyped JSON) and
 *  the Layer implementing them over the client. */
export interface Tools {
  readonly definitions: ReadonlyArray<Fn<McpSignature>>
  readonly layer: Layer.Layer<FnAvailable<string, McpSignature>>
}
/** An MCP tool's signature: its argument and result known only at runtime (no kind: checked there), and one value
 *  per call, neither yielding nor receiving, as `functionOf` builds it (decision 254). */
export interface McpSignature extends Signature { readonly owner: ""; readonly yields: never; readonly receives: never }
/**
 * An MCP server's tools as typed-by-their-schemas Shem functions, for a
 * native harness's `tools` (or any actor's children):
 *
 *     const env = Layer.unwrap(Effect.map(Mcp.tools(client), (mcp) =>
 *       ShemProvider.host(Harness.native({ tools: mcp.definitions }))
 *         .pipe(Layer.provide(Layer.merge(model, mcp.layer)))))
 */
export const tools = (source: ToolSource): Effect.Effect<Tools, unknown> =>
  Effect.map(connect(source), ({ tools: listed, call }) => {
    const fns = listed.map((t) => functionOf(call, t))
    const layer = fns.reduce<Layer.Layer<FnAvailable<string, McpSignature>>>(
      (acc, f) => Layer.merge(acc, Layer.succeed(fnKey(f.definition.name), f)) as never, Layer.empty as never)
    return { definitions: fns.map((f) => f.definition as Fn<McpSignature>), layer }
  })

/** Publish an MCP server's tools to the provider's ambient environment. */
export const publish = (source: ToolSource): Effect.Effect<ReadonlyArray<string>, unknown, ShemProvider> =>
  Effect.gen(function* () {
    const provider = yield* Effect.service(ShemProvider)
    const { tools, call } = yield* connect(source)
    for (const tool of tools) yield* provider.publish(functionOf(call, tool))
    return tools.map((t) => t.name)
  })

// Adversarial compile-time checks, pass 59: type-safety holes an adversarial read found (decision 241).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { ClaudeAgent, Fn } from "../src/shem/index.js"

// 1. `Fn.toolkit`'s `toolkit` types each tool's parameters as the function's argument (`ToolOf`), but its
//    parameters Schema (`toolOf`, decision 195) decodes `{ value }` for an argument whose JSON is not an
//    object and `{}` for none: a handler written for the toolkit (`toolkit.toLayer`), or a decode through
//    its `parametersSchema`, is typed for what it never receives.
const Echo59 = Fn.define("echo59", { argument: Schema.String, result: Schema.String })
const Nothing59 = Fn.define("nothing59", { result: Schema.String })
export const ownHandlers59 = () => {
  const { toolkit } = Fn.toolkit(Echo59, Nothing59)
  return toolkit.toLayer({
    // @ts-expect-error a string argument's tool decodes { value }: s.toUpperCase is not a function
    echo59: (s: string) => Effect.succeed(s.toUpperCase()),
    // @ts-expect-error a tool taking nothing decodes the empty object, not undefined
    nothing59: (none: void) => Effect.succeed(String(none))
  })
}
export const ownHandlersWrapped59 = () => {
  const { toolkit } = Fn.toolkit(Echo59, Nothing59)
  return toolkit.toLayer({
    // rejects a correct program: the handler of what the parameters Schema decodes
    echo59: (p: { readonly value: string }) => Effect.succeed(p.value.toUpperCase()),
    // rejects a correct program: the empty object a tool taking nothing decodes
    nothing59: (_: {}) => Effect.succeed("none")
  })
}
export const decodedParams59 = () => {
  const { toolkit } = Fn.toolkit(Echo59)
  // @ts-expect-error the parameters Schema decodes { value: "hi" } to an object, not a string
  const s: string = Schema.decodeUnknownSync(toolkit.tools.echo59.parametersSchema)({ value: "hi" })
  return s
}

// 2. `ClaudeAgent.layer(query)` with the Claude Agent SDK's own `query` (the guide's example) does not
//    compile: `QueryFunction` gives the prompt messages whose `uuid` is any string (the SDK takes a UUID's
//    template type), and reads messages whose `message` is an object (the SDK's `permission_denied`
//    system message has a string). The SDK's shapes, in part, as @anthropic-ai/claude-agent-sdk 0.3.334
//    declares them (Shem does not depend on the SDK):
type Uuid59 = `${string}-${string}-${string}-${string}-${string}`
interface SdkUser59 { type: "user"; message: { role: "user"; content: string }; parent_tool_use_id: string | null; uuid?: Uuid59 }
declare const queryUuid59: (params: { prompt: string | AsyncIterable<SdkUser59>; options?: { cwd?: string } }) => ClaudeAgent.Query
interface Denied59 { type: "system"; subtype: "permission_denied"; tool_name: string; message: string }
interface SdkQuery59 extends AsyncIterable<ClaudeAgent.SdkMessage | Denied59> { interrupt(): Promise<unknown> }
declare const queryDenied59: (params: { prompt: string | AsyncIterable<ClaudeAgent.UserMessage>; options?: { cwd?: string } }) => SdkQuery59
export const sdkUuid59 = () =>
  // rejects a correct program: the SDK's query, whose user messages' uuid is a UUID's template type
  ClaudeAgent.layer(queryUuid59, { cwd: "/repo" })
export const sdkDenied59 = () =>
  // rejects a correct program: the SDK's query, one of whose messages carries a string `message`
  ClaudeAgent.layer(queryDenied59, { cwd: "/repo" })

// Adversarial compile-time checks, pass 14: type-safety holes an adversarial
// read found (decision 196). Each line marked "rejects a correct program"
// once failed to compile; each expected error names a wrong program that
// once compiled.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema, Exit } from "effect"
import type * as McpServer from "effect/ai/McpServer"
import { Actor, Fn, Harness, Mcp, ShemProvider, Call, Method } from "../src/shem/index.js"

// 1. (Incomplete, decision 195.) A function typed `Fn<any>` (an element of a
//    list typed `Fn.AnyTool` or `Fn<any>`, the very types the APIs take) is a
//    request or evidence whose signature is `any`, which absorbs every other
//    signature in a union. Pass 13 mapped it to `Fn<Signature>` only in a
//    loop harness's `"fn:*"` slot (an array); elsewhere it still absorbs.
const F14 = Fn.define("f14", { argument: { x: Schema.Number }, result: Schema.Number })
const G14 = Fn.define("g14", { argument: { x: Schema.Number }, result: Schema.Number })
declare const anyTool: Fn.AnyTool
declare const anyFn: Fn.Fn<any>
declare const mcp: Mcp.Tools
//    (a) a loop harness's tools as a tuple: the slot `fn:1` is
//        `Many<Norm<Fn.AnyTool>>`, a request of `any`, so the harness needs
//        neither its tool f14 nor the model
export const hostHarnessWithAnyToolInTuple = () => {
  // @ts-expect-error neither the model nor the tool f14 is implemented
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: [F14, anyTool], workspaceTools: false })).pipe(Layer.provide(ShemProvider.memory))
  return layer
}
export const hostHarnessWithAnyFnInTuple = () => {
  // @ts-expect-error neither the model nor the tool f14 is implemented
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: [F14, anyFn], workspaceTools: false })).pipe(Layer.provide(ShemProvider.memory))
  return layer
}
//    (b) `Mcp.serve` (and `Fn.toolkit`): f14's requirement is absorbed into
//        `FnAvailable<string, any>`, which an MCP client's tools discharge
export const mcpServeWithAnyFn = () => {
  // @ts-expect-error f14 is not implemented
  const layer: Layer.Layer<never, never, McpServer.McpServer> = Mcp.serve(F14, anyFn).pipe(Layer.provide(mcp.layer))
  return layer
}
//    (c) `ShemProvider.remote({ functions })` with a list typed by its own
//        constraint provides `FnAvailable<any, any>`: evidence for every
//        function, though it resolves only g14
const someFns: ReadonlyArray<Fn.Fn<any>> = [G14]
export const remoteAnyFns = () => {
  // @ts-expect-error f14 is neither implemented nor resolved
  const program: Effect.Effect<void, never, ShemProvider.ShemProvider> = Effect.provide(Effect.suspend(() => { const c = Fn.client(F14); return Effect.asVoid(c({ x: 1 })) }), Layer.orDie(ShemProvider.remote({ functions: someFns })))
  return program
}

// 2. (Over-tight.) `request(id)` with an id that carries no definition
//    (`Actor.Id<N>`) tests `string extends N` and `[N] extends
//    [UnionToIntersection<N>]` before `RefFromSlots`; on a helper's generic
//    name both defer, so the child awaiting the helper's actor's `get` is
//    unreachable (the same program with a literal name compiles).
//    (Decision 196: a known limit, documented. The id carries no definition, so
//    its methods come from the children's slots, keyed through the helper's
//    generic name, which TypeScript cannot decide; an id with its definition,
//    as below, routes, and so does `call`.)
export const clientOfHelperId = <const N extends `svc14.${string}`>(name: N, untyped: Actor.Id<N>) => {
  const Svc = Actor.define(name, { methods: { get: { result: Schema.Number } } })
  const id = untyped as Actor.Id<N, typeof Svc>
  const Caller = Actor.define("caller14a", { methods: { run: { result: Schema.Number } } })
  return Actor.implement(Caller)({
    methods: {
      run: Method.implement(Caller.methods.run)({
        calls: { get: Call.one(Svc.methods.get) },
        on: {
          // a request to the helper's actor, awaited by a child (through an id with its definition)
          start: ({ request }) => [request.get(undefined, id)],
          response: { get: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
        }
      })
    }
  })
}

// 3. (Incomplete, decision 195.) `RefFromSlots` routes when `[N] extends [O]`
//    (every actor the id may name is the child's owner), one way only: a
//    child awaiting the `get` of an actor whose name is typed by a pattern
//    (`a14.${string}`) takes `request(Actor.Id<"a14.y">).get()` as an output,
//    though the child may await `a14.x`; the runtime then finds no child (it
//    routes by the id's actor and name) and the handler returns `{ trigger }`.
declare const patternName: `a14.${string}`
const AP = Actor.define(patternName, { methods: { get: { result: Schema.Number } } })
const Runner = Actor.define("runner14", { methods: { run: { result: Schema.Number } } })
export const clientOfLiteralIdPatternChild = (id: Actor.Id<"a14.y">) => Actor.implement(Runner)({
  methods: {
    run: Method.implement(Runner.methods.run)({
      calls: { get: Call.one(AP.methods.get) },
      on: {
        // (decision 373's migration dropped this check with the comment "a request goes to the call it names,
        // whatever type of a14.… the id names", which was false: the id picks the actor the request goes to, so an
        // a14.y id sent a14.x's get to a14.y, decoded as a14.x's result (the audit of decision 380, decision 382).
        // Refused since decision 384: for an actor name typed by a pattern, the id must carry a definition with
        // this method; a helper generic over the name passes its own id, which does.)
        // @ts-expect-error an untyped id for an actor whose name is a pattern may name another actor type
        start: ({ request }) => [request.get(undefined, id)],
        response: { get: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
      }
    })
  }
})

// 4. (Over-tight.) `Mcp.serve` and `Fn.toolkit` check `Unary` in their
//    arguments, which a helper forwarding its list (generic) cannot satisfy;
//    `Harness.loop({ tools })` takes the same forwarded list, and all three
//    refuse a streaming tool when built (`checkTools`).
export const serveForwarded = <const Fs extends ReadonlyArray<Fn.Fn<any>>>(...fns: Fs) =>
  // rejects a correct program: the helper's functions served over MCP
  Mcp.serve(...fns)
export const toolkitForwarded = <const Fs extends ReadonlyArray<Fn.Fn<any>>>(...fns: Fs) =>
  // rejects a correct program: a toolkit of the helper's functions
  Fn.toolkit(...fns)
export const harnessForwarded = <const Ts extends ReadonlyArray<Fn.AnyTool>>(...tools: Ts) =>
  // (accepted: the same forwarding)
  Harness.loop({ tools })

// 5. An actor named "" compiles (`Actor.define` refuses only "/"), and its
//    methods' requests are typed by their kind (`method`: an id is required),
//    but the runtime tells actor requests from function requests by
//    `owner !== ""` (host.ts `addressOf`, engine.ts `startWith`, launch.ts
//    `requirements`): `call("get", undefined, id)` goes to a function named
//    `get`, and a linked child's `{ to, argument }` is sent as the argument.
//    (Decision 196: `Actor.define("")` gives no definition, in an overload a
//    generic helper's name cannot match, and refuses it when it runs.)
const Nameless = Actor.define("", { methods: { get: { result: Schema.Number } } })
// @ts-expect-error an actor's name may not be "" (its requests would be routed as function requests)
export const namelessImpl = () => Actor.implement(Nameless)

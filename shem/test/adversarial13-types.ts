// Adversarial compile-time checks, pass 13: type-safety holes an adversarial
// read found (decision 195). Each line marked "rejects a correct program"
// once failed to compile; each expected error names a wrong program that
// once compiled.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, Harness, ShemProvider, Call, Method } from "../src/shem/index.js"

// 1. A request's target is told by `Sg["owner"] extends ""` (node.ts: `Target`,
//    `CallArgs`, `Route`, `StartOf`), not by the signature's kind or by overlap:
//    for an actor a helper defines, even under a pattern of its own
//    (`svc.${string}`, which overlap decides against ""), the test defers, so
//    `call` with the actor id, `.trigger()` on an unrouted request, and a linked
//    child's `startWith` are refused. (Pass 12 fixed `request(id).m()` only.)
const helperSvc = <const N extends `svc.${string}`>(name: N) =>
  Actor.define(name, { methods: { get: { result: Schema.Number }, put: { argument: { v: Schema.Number } } } })
//    (a) `call(child, argument, id)`
export const callHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const Svc = helperSvc(name)
  const Caller = Actor.define("caller13a", { methods: { run: { argument: { id: Actor.idSchema(Svc) } } } })
  return Actor.implement(Caller)({
    methods: {
      run: Method.implement(Caller.methods.run)({
        calls: { put: Call.one(Svc.methods.put) },
        on: {
          // rejects a correct program: a request to the helper's actor, with its id
          start: ({ argument: state, request }) => [request.put({ v: 1 }, state.id)],
          response: { put: ({ succeed }) => [succeed()] }
        }
      })
    }
  })
}
//    (b) `request(id).m().trigger()` with no child awaiting `m` (since decision 380, `trigger.<call>(argument, id)`)
export const triggerHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const Svc = helperSvc(name)
  const Caller = Actor.define("caller13b", { methods: { run: { argument: { id: Actor.idSchema(Svc) } } } })
  return Actor.implement(Caller)({
    methods: {
      run: Method.implement(Caller.methods.run)({
        calls: { put: Call.one(Svc.methods.put) },
        on: {
          // rejects a correct program: fire and forget to the helper's actor
          start: ({ argument: state, request, succeed, trigger }) => [trigger.put({ v: 1 }, state.id), succeed()]
        }
      })
    }
  })
}
//    (c) a linked child's `startWith` (`{ to, argument }`)
export const linkHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const Svc = helperSvc(name)
  const Caller = Actor.define("caller13c", { make: { id: Actor.idSchema(Svc) }, methods: { run: { result: Schema.Number } } })
  return Actor.implement(Caller)({
    state: Schema.Struct({ id: Actor.idSchema(Svc) }),
    calls: { get: Call.linked(Svc.methods.get) },
    // rejects a correct program: the linked request names the helper's actor
    startWith: { get: (argument) => ({ to: argument.id, argument: undefined }) },
    methods: { run: ({ succeed }) => [succeed(1)] },
  on: { start: ({ argument: a }) => ({ state: a }) }
  })
}

// 2. `Fn.AnyTool` is `Fn<any> | MethodTool<…>`: a loop harness given tools
//    typed `ReadonlyArray<Fn.AnyTool>` gets the slot `"fn:*"` of `Fn<any>`,
//    whose request signature is `any`, which absorbs every other request
//    (`RequestsOf` is a union) and makes `FunctionRequirements<any>` never: the
//    harness needs neither its tool nor even `Model.Step`.
const F13 = Fn.define("f13", { argument: { x: Schema.Number }, result: Schema.Number })
const anyTools: ReadonlyArray<Fn.AnyTool> = [F13]
export const hostHarnessWithAnyTools = () => {
  // @ts-expect-error neither the model nor the tool f13 is implemented
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: anyTools, workspaceTools: false })).pipe(Layer.provide(ShemProvider.memory))
  return layer
}

// 3. `CreationRequirements` tests `"create" extends K`, which a kindless signature
//    (K inferred as unknown) passes: a hand-written function whose result is
//    an actor id is taken for a creation, so the actor needs that actor type
//    available, though it only calls a function. (Decision 194 classifies a
//    kindless signature by its owner: it is a function.)
const Svc13 = Actor.define("svc13", { methods: { get: { result: Schema.Number } } })
type FindSig = {
  readonly name: "find13"; readonly owner: ""; readonly argument: void; readonly result: Actor.Id<"svc13", typeof Svc13>
  readonly error: never; readonly emits: never; readonly receives: never
}
declare const Find: Fn.Fn<FindSig>
export const hostCallerOfIdFunction = () => {
  const Caller = Actor.define("caller13d", { methods: { run: { result: Schema.Number } } })
  const caller = Actor.implement(Caller)({
    methods: {
      run: Method.implement(Caller.methods.run)({
        calls: { find: Call.one(Find) },
        on: {
          start: ({ request }) => [request.find()],
          response: { find: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(1)] : [] }
        }
      })
    }
  })
  // rejects a correct program: the one function it calls implemented, nothing created
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(caller).pipe(Layer.provide(Fn.implement(Find)(() => Effect.die("unused"))), Layer.provide(ShemProvider.memory))
  return layer
}

// 4. `request(id)` with an id of a pattern type (`Actor.Id<\`a.${string}\`>`)
//    offers the methods of every child whose owner `extends` the pattern
//    (`RefFromSlots`): a child awaiting `a13.x`'s `get` makes
//    `request(id).get()` an output, though the id may name `a13.y`, for which
//    the runtime finds no child (it routes by the id's actor and name) and
//    returns `{ trigger }`. `call("get", undefined, id)` refuses the same id.
const AX = Actor.define("a13.x", { methods: { get: { result: Schema.Number } } })
const Runner = Actor.define("runner13", { methods: { run: { result: Schema.Number } } })
export const clientOfPatternId = (id: Actor.Id<`a13.${string}`>) => Actor.implement(Runner)({
  methods: {
    run: Method.implement(Runner.methods.run)({
      calls: { get: Call.one(AX.methods.get) },
      on: {
        // @ts-expect-error the id may name another a13.… type, whose get no child awaits: only `.trigger()`
        start: ({ request }) => [request.get(undefined, id)],
        response: { get: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
      }
    })
  }
})

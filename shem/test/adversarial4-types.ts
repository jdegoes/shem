// Adversarial compile-time checks, pass 4: type-safety holes an adversarial
// read found (decision 186). Each expected error below names a wrong
// program that once compiled; each line marked "rejects a correct program"
// once failed to compile. Type-only: every check is inside a function never
// called.
import { Schema } from "effect"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number })
const Ping = Fn.define("ping", { result: Schema.Number })

// 1. At the actor itself `succeed` takes no argument (its result is never:
//    Optional<never> is []), so it can be called, though the root has no
//    invocation of its own to end: the engine drops it (`end([])` returns).
//    Pass 3 made `emit` and `fail` uncallable on never; `succeed` was left.
const Root1 = Actor.define("root1", { methods: { go: { result: Schema.Number } } })
export const rootSucceed = () => Actor.implement(Root1)({
  on: {
    // @ts-expect-error the actor itself has no invocation to end (a one-turn method's succeed is in its handler)
    start: ({ succeed }) => [succeed()]
  },
  methods: { go: ({ succeed }) => [succeed(1)] }
})

// 2. `caller` is `never` wherever the node is not an invocation (the actor's
//    own `on` handlers, a request, a mode), and `callee` wherever it is not a
//    request (the actor, a one-turn method, an invocation, a mode). `never`
//    is assignable to every handle, so emitFor / succeedFor / failFor / send
//    on it take any value. At runtime the handle is undefined: an End with no
//    handle ends the node itself (with an unchecked value) or is dropped.
export const neverHandles = () => [
  Actor.implement(Root1)({
    calls: { p: Call.one(Price) },
    on: {
      // @ts-expect-error the actor itself has no caller (and "x" is no number)
      response: { p: ({ caller, succeedFor }) => [succeedFor(caller, "not a number")] }
    },
    methods: {
      // @ts-expect-error a one-turn method has no callee (it made no request)
      go: ({ callee, send, succeed }) => [send(callee, "anything"), succeed(1)]
    }
  }),
  Call.handled(Price, {
    // @ts-expect-error a request has no caller (it is the caller)
    on: { start: ({ caller, emitFor }) => [emitFor(caller, { any: "thing" })] }
  }),
  Method.implement(Root1.methods.go)({
    // @ts-expect-error an invocation has no callee
    on: { start: ({ callee, send }) => [send(callee, 42)] }
  })
]

// 3. Pass 3 typed the root's `self` by its methods (SelfId: an ActorId whose
//    definition is `SelfMethods<M>`), so it is no longer the id an
//    `Actor.idSchema(D)` field holds (`ActorId<N, D>`): an actor cannot hand
//    its own id to another actor, nor keep it in such a field. It is the
//    actor's id; the call runs (rejects a correct program).
const Worker = Actor.define("worker", { methods: { go: {} } })
const Registry = Actor.define("registry", { methods: { join: { argument: { member: Actor.idSchema(Worker) } } } })
export const selfAsTypedId = (registry: Actor.Id<"registry", typeof Registry>) => Actor.implement(Worker)({
  calls: { j: Call.one(Registry.methods.join) },
  methods: { go: ({ request, self }) => [request.j({ member: self }, registry)] }
})

// 4. `Actor.tool`'s last overload takes `options?: {}`, which any object
//    fits (no excess-property check against {}): a `to` of another actor
//    type, or a misspelled key, falls through to it and is typed unbound.
//    At runtime `methodTool` reads `options.to` anyway, so the first tool is
//    bound to an "other" actor and a harness sends clock.wait there.
const Clock = Actor.define("clock", { methods: { wait: { result: Schema.String } } })
const Other = Actor.define("other", { methods: { x: {} } })
export const toolOptions = (otherId: Actor.Id<"other", typeof Other>) => [
  // @ts-expect-error the tool's method is the clock's: it cannot be bound to an "other" actor
  Actor.tool(Clock.methods.wait, { to: otherId }),
  // @ts-expect-error "too" is not an option (a misspelling of "to": the tool silently stays unbound)
  Actor.tool(Clock.methods.wait, { too: Actor.idFor(Clock)() })
]

// 5. Pass 3 let a mode that takes nothing be entered without an argument;
//    `call` still demands one for a child whose function (or creation) takes
//    nothing, while `request(F)()` and `Actor.create(D)()` omit it
//    (CallArgs is [input: void, ...]: a void element of a tuple is required)
//    (rejects a correct program).
const Single = Actor.define("single", { methods: { go: {} } })
export const callArgumentless = () => Actor.implement(Root1)({
  calls: { p: Call.one(Ping), s: Call.one(Actor.create(Single)) },
  on: { start: ({ request }) => [request.p(), request.s()] },
  methods: { go: ({ succeed }) => [succeed(1)] }
})

// 6. `state` is unconstrained (`state?: ST`): a value that is not a Schema
//    (fields shorthand, as `make` and `argument` accept, or anything else) is
//    accepted and the state is typed null (TypeOf<ST, null>). At runtime the
//    value stands where the state Schema should (encoding a snapshot throws).
//    Likewise a request's `emit`, a mode's `result` and Core's `decision`.
export const stateNotASchema = () => [
  // @ts-expect-error state takes a Schema, not fields (the state would be typed null)
  Actor.implement(Root1)({ state: { n: Schema.Number }, methods: { go: ({ succeed }) => [succeed(1)] } }),
  // @ts-expect-error ... nor a string
  Method.implement(Root1.methods.go)({ state: "oops", on: { start: ({ succeed }) => [succeed(1)] } }),
  // @ts-expect-error a request's emit takes a Schema
  Call.handled(Price, { emit: { n: Schema.Number } }),
  // @ts-expect-error a mode's result takes a Schema
  Mode.make({ result: 5 }),
  // @ts-expect-error Core's decision takes a Schema
  Core.caller(Price, { decision: { n: Schema.Number } })
]

// 7. An invocation with an `init` but no `state` was typed as holding its
//    argument (InvocationState<undefined, Sg>), but `invocation` kept the
//    argument only when both were missing: the state was what `init` returned,
//    null ("Cannot read properties of null"). `init` is gone (decision 373): a
//    machine without a state holds its argument, and may not answer a state.
const Named = Actor.define("named", { methods: { go: { argument: { item: Schema.String }, result: Schema.Number } } })
export const initWithoutState = () => [
  Method.implement(Named.methods.go)({ on: { start: ({ argument, succeed }) => [succeed(argument.item.length)] } }),
  // @ts-expect-error without a state, the machine holds its argument: it answers outputs, not a state
  Method.implement(Named.methods.go)({ on: { start: ({ succeed }) => ({ state: null, do: [succeed(1)] }) } })
]

// 8. `on.ended` is keyed by every method (RootSpec's serving is all of
//    MethodSigs<D>), but `Ended` is raised only when an invocation child
//    ends (engine `end`): a handler for a one-turn method never runs.
export const endedOneTurn = () => Actor.implement(Root1)({
  // (refused when built, not in the types: its contextual typing would suffer) go is a one-turn method: no invocation child serves it, so ended.go never runs
  on: { ended: { go: () => [] } },
  methods: { go: ({ succeed }) => [succeed(1)] }
})

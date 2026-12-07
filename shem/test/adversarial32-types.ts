// Adversarial compile-time checks, pass 32: type-safety holes an adversarial
// read found (decision 214). Each `@ts-expect-error` names a wrong program that compiles.
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child } from "../src/shem/index.js"

const Host32 = Actor.define("host32", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })

// 1. `Child.linked` takes any child input, but the engine opens every linked
//    child as a request (`begin`: `child.target!.owner`, then `requestOf`).
//    A linked mode (a Schema, or `Child.mode`) has no target, so the actor's
//    start throws a TypeError; a linked invocation node opens a request to
//    its own method and is then driven as an invocation. Only a request (a
//    definition, or `Child.request`) can be linked.
// @ts-expect-error (decision 214) the refused child leaves the implementation without its children
export const linkedSchemaMode = () => Actor.implement(Host32)({
  children: {
    // @ts-expect-error a mode is no request: a linked child is opened as one
    m: Child.linked(Schema.Number)
  },
  startWith: { m: () => 1 },
  methods: { go: () => [], wait: () => [] }
})
// @ts-expect-error (decision 214) the refused child leaves the implementation without its children
export const linkedModeNode = () => Actor.implement(Host32)({
  children: {
    // @ts-expect-error a mode node is no request: a linked child is opened as one
    m: Child.linked(Child.mode({ argument: Schema.Number }))
  },
  startWith: { m: () => 1 },
  methods: { go: () => [], wait: () => [] }
})
// @ts-expect-error (decision 214) the refused child leaves the implementation without its children
export const linkedInvocationNode = () => Actor.implement(Host32)({
  children: {
    // @ts-expect-error an invocation node handles a method's invocations: it is no request to link
    m: Child.linked(Child.invocation(Host32.methods.wait, {}))
  },
  startWith: { m: () => ({ to: Actor.upsert(Host32)(), argument: 1 }) },
  methods: { go: () => [], wait: () => [] }
})

// 2. A `Child.modes` case may be an invocation node: `enter` starts it
//    locally as a mode (engine `Enter`: anything but a request is `create`d),
//    with no handle, yet its `caller` is typed `Incoming<Sg>`; `succeedFor`
//    on it builds an `End` whose handle is undefined (the engine reads
//    `o.handle.id`), and `succeed` answers no one.
// @ts-expect-error (decision 214) the refused child leaves the implementation without its children
export const invocationAsMode = () => Actor.implement(Host32)({
  children: {
    // @ts-expect-error an invocation node is not a mode: entered, it has no caller
    m: Child.modes({ a: Child.invocation(Host32.methods.wait, { on: { start: ({ caller, succeedFor }) => [succeedFor(caller, "x")] } }) })
  },
  // @ts-expect-error (decision 214) the refused modes child leaves `enter` no slot
  methods: { go: ({ enter }) => [enter("m", "a", 1)], wait: () => [] }
})

// Adversarial compile-time checks, pass 35: type-safety holes an adversarial
// read found (decision 217). Each `@ts-expect-error` names a wrong program that compiles.
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

const Price35 = Fn.define("price35", { argument: Schema.Number, result: Schema.String })
const Host35 = Actor.define("host35", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })

// 1. A node written inline where another node expects a child (in an
//    implementation's `methods`, in `children` through `Call.one`/`many`/
//    `linked`/`modes`) and declaring no `children` of its own infers its
//    children `S` from the contextual return type, `AnyDef = Def<any, any>`:
//    `S` is `any`, not the default `{}`. `Children<any>` is an index
//    signature and `UnlinkedChildren<any>` every string, so `call`, `done`,
//    `yielded` and `children.x` take any child name. The same node bound to
//    a `const` first (see `standalone`) is refused.
export const callInMethods = () => Actor.implement(Host35)({
  methods: {
    go: () => [],
    wait: Method.implement(Host35.methods.wait)({ on: { start: ({ request }) => [
      // @ts-expect-error `price` is no child of this invocation node: it declares none
      request.price(1)] } })
  }
})
export const doneInChildren = () => Actor.implement(Host35)({
  calls: { r: Call.many(Call.handled(Price35, { on: { response: {
    // @ts-expect-error `x` is no child: the handler would never run
    x: () => [] } } })) },
  methods: { go: () => [], wait: () => [] }
})
export const yieldedInMethods = () => Actor.implement(Host35)({
  methods: { go: () => [], wait: Method.implement(Host35.methods.wait)({ on: { emitted: {
    // @ts-expect-error `x` is no child: the handler would never run
    x: () => [] } } }) }
})
export const callInModeCase = () => Actor.implement(Host35)({ modes: { a: Mode.make({ on: { start: ({ request }) => [
  // @ts-expect-error `price` is no call of this mode
  request.price(1)] } }) }, methods: { go: () => [], wait: () => [] } })
export const doneInModeCase = () => Actor.implement(Host35)({ modes: { a: Mode.make({ on: { response: {
  // @ts-expect-error `x` is no call: the handler would never run
  x: () => [] } } }) }, methods: { go: () => [], wait: () => [] } })
export const childrenInLinked = () => Call.handled(Price35, { calls: { r: Call.linked(Call.handled(Price35, { on: { start: ({ calls }) => {
  // @ts-expect-error this request has no children: `x` is no slot
  const _x = calls.x; return [] } } })) }, startWith: { r: () => 1 } })
export const coreInMethods = () => Actor.implement(Host35)({
  methods: { go: () => [], wait: Core.callee(Host35.methods.wait, { decision: Schema.Number, decide: () => 1, outputs: ({ call }) => [
    // @ts-expect-error `price` is no child of this node
    call("price", 1)] }) }
})
// (already refused, for contrast: bound to a const, `S` takes its default, `{}`)
export const standalone = () => {
  const inv = Method.implement(Host35.methods.wait)({ on: { start: ({ request }) => [
    // @ts-expect-error (already refused) `price` is no child
    request.price(1)] } })
  return Actor.implement(Host35)({ methods: { go: () => [], wait: inv } })
}

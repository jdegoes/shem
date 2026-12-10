// Adversarial compile-time checks, pass 33: type-safety holes an adversarial
// read found (decision 215). Each `@ts-expect-error` names a wrong program that compiles.
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"

const Host33 = Actor.define("host33", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
const F33 = Fn.define("f33", { argument: Schema.Number, result: Schema.String })

// 1. `on.done` and `on.yielded` are mapped types over the node's (unlinked)
//    children. When that key set is empty they are `{}`, and TypeScript does
//    no excess-property check against `{}`: a handler keyed by a child the
//    node does not have (triggered `children`, a misspelling, or a linked
//    child, whose end is no `Done`) compiles and never runs. With one
//    matching child present the same key is refused (see `withSibling`).
export const doneNoChildren = () => Actor.implement(Host33)({
  on: { response: {
    // @ts-expect-error `price` is no child: the handler would never run
    price: () => [] } },
  methods: { go: () => [], wait: () => [] }
})
export const yieldedNoChildren = () => Actor.implement(Host33)({
  on: { emitted: {
    // @ts-expect-error `price` is no child: the handler would never run
    price: () => [] } },
  methods: { go: () => [], wait: () => [] }
})
export const doneOnlyLinked = () => Actor.implement(Host33)({
  calls: { c: Call.linked(Call.handled(F33, {})) },
  on: { response: {
    // @ts-expect-error a linked child's end ends its parent: it is never a `Done`
    c: () => [] } },
  startWith: { c: () => 1 },
  methods: { go: () => [], wait: () => [] }
})
export const doneInRequest = () => Call.handled(F33, {
  on: { response: {
    // @ts-expect-error `price` is no child: the handler would never run
    price: () => [] } }
})
export const yieldedInInvocation = () => Method.implement(Host33.methods.wait)({
  on: { emitted: {
    // @ts-expect-error `price` is no child: the handler would never run
    price: () => [] } }
})
export const doneInMode = () => Mode.make({
  on: { response: {
    // @ts-expect-error `price` is no child: the handler would never run
    price: () => [] } }
})
// (already refused, for contrast: one unlinked sibling makes the key set non-empty)
export const withSibling = () => Actor.implement(Host33)({
  calls: { c: Call.linked(Call.handled(F33, {})), p: Call.one(F33) },
  on: { response: {
    // @ts-expect-error (already refused) a linked child has no `done`
    c: () => [] } },
  startWith: { c: () => 1 },
  methods: { go: () => [], wait: () => [] }
})

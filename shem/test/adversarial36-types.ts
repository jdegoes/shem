// Adversarial compile-time checks, pass 36: type-safety holes an adversarial
// read found (decision 218). Each `@ts-expect-error` names a wrong program that compiles.
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Call, Fn } from "../src/shem/index.js"

const Price36 = Fn.define("price36", { argument: Schema.Number, result: Schema.String })
const Host36 = Actor.define("host36", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
const Count36 = Schema.Struct({ n: Schema.Number })
type Prices36 = { readonly p: ReturnType<typeof Call.many<typeof Price36>> }

// 1. `Actor.implement`'s result, `ActorImpl<D, ST, S, MI>`, does not carry `NoInfer` as the node
//    constructors' do since pass 35: written where an `Actor.Implementation` is expected (an annotated
//    variable, a function's declared return type), a config with no `state` or no `children` infers
//    `ST` and `S` from that expected type. The handlers then see a state, or children, the runtime
//    node does not have (its state Schema is `Schema.Null`; its children `{}`).
export const stateFromAnnotation = () => {
  // @ts-expect-error a state without a `state`: the state Schema comes from the annotation only
  const impl: Actor.Implementation<typeof Host36, typeof Count36, {}> = Actor.implement(Host36)({ methods: { go: ({ state }) => ({ state: { n: state.n + 1 } }), wait: () => [] }, on: { start: () => ({ state: { n: 0 } }) } })
  return impl
}
export const childrenFromAnnotation = () => {
  // @ts-expect-error `p` is no child: the config declares none, the annotation names it
  const impl: Actor.Implementation<typeof Host36, undefined, Prices36> = Actor.implement(Host36)({ methods: { go: ({ request }) => [request.p(1)], wait: () => [] } })
  return impl
}
// @ts-expect-error `p` is no child: the declared return type names it, the config declares none
export const childrenFromReturnType = (): Actor.Implementation<typeof Host36, undefined, Prices36> => Actor.implement(Host36)({ on: { response: { p: () => [] } }, methods: { go: () => [], wait: () => [] } })
// (already refused, for contrast: unannotated, `S` takes its default, `{}`)
export const unannotated = () => Actor.implement(Host36)({
  // @ts-expect-error (already refused) `p` is no child
  methods: { go: ({ request }) => [request.p(1)], wait: () => [] } })

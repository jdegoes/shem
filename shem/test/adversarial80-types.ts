// Adversarial compile-time checks, pass 80: type-safety holes an adversarial read found (decision 263).
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that
// compiled before the fix; each line marked "rejects a correct program" failed to compile before it. Lines marked
// "(refused at run time, decision 263)" are examples of a documented limit: the types cannot say it, and
// adversarial80.ts checks the refusal.
import { Schema, Exit } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"

// 1. A handler's reaction is outputs, or `{ state, do }`. Handlers are always typed through `Actor.implement`'s and
//    `Child.callee`'s inferred type parameters, where TypeScript does not check a returned object literal for
//    excess keys, so `{ state, does: [...] }` (a misspelled `do`) compiles. At run time `evolve` takes its `state`
//    and `outputs` reads `do ?? []`: the outputs are silently dropped (here `succeed` never reaches the caller, so
//    the one-turn method is a defect, "did not end its invocation", and the invocation ends interrupted; in an
//    invocation child it hangs). The same object outside an inferred context is refused (TS2353). Refused since
//    decision 393: the types read each handler's inferred reaction (a one-turn method's where the actor's config is
//    given, a machine's handler on its own line); at run time it is still that turn's defect (decision 263).
const Tally80 = Actor.define("tally80", { methods: { bump: { result: Schema.Number } } })
export const misspelledDo80 = () =>
  // @ts-expect-error `does` is not a key of a reaction (a misspelling of `do`): bump's reaction has another key
  Actor.implement(Tally80)({
    state: Schema.Number,
    methods: {
      bump: ({ state, succeed }) => ({ state: state + 1,
        does: [succeed(state + 1)] })
    },
  on: { start: () => ({ state: 0 }) }
  })
export const misspelledDoInvocation80 = () =>
  Method.implement(Tally80.methods.bump)({
    state: Schema.Number,
    // @ts-expect-error `does` is not a key of a reaction (a misspelling of `do`)
    on: { start: ({ succeed }) => ({ state: 1,
      does: [succeed(1)] }) }
  })

// 2. An inline Schema case of `Child.modes` is a mode that only holds data: it has no handlers and no children, so
//    it never ends (it is only removed, by `enter` of another mode or with its parent, and a removal reports no
//    `Done`). A modes slot whose every case is such a mode never reaches `done`, yet the types offer `done.<slot>`
//    (its outcome typed `{ ok: true, result: never } | { ok: false, interrupted: true }`), and, unlike `yielded`
//    for the same slot (decision 262), nothing refuses it when the actor is built. Unlike decision 262's cases this
//    is decidable in the types, generic Schemas included: `Norm` of a Schema is always a `ModeDef` (result and
//    error never). Now the `done` keys leave such a slot out, and it is refused when built (decision 263).
const Lamp80 = Actor.define("lamp80", { methods: { toggle: {}, lit: { result: Schema.Boolean } } })
export const deadModesDone80 = (log: Array<string>) =>
  Actor.implement(Lamp80)({
    modes: { off: Schema.Null, on: Schema.Number },
    on: {
      start: ({ enter }) => [enter("off", null)],
      response: {
        // @ts-expect-error a modes slot of inline Schema modes never ends: done.m never runs
        m: ({ response }) => { log.push(`ended ${Exit.isSuccess(response)}`); return [] }
      }
    },
    methods: {
      toggle: ({ calls, mode, enter }) => [mode?.mode === "on" ? enter("off", null) : enter("on", 1)],
      lit: ({ calls, mode, succeed }) => [succeed(mode?.mode === "on")]
    }
  })

// 3. Decision 253 made `Call.handled` one node type again "so a helper generic over a signature hosts it". An
//    inline child (`Call.one(f)`, `Call.many(f)`, the form the guide uses) still goes through `Norm`'s
//    distributive `RelayOf<Sg>`, which a helper's generic signature leaves unresolved: `UsedBy` cannot read its
//    `uses`, so `ProvidesField` demands a `provides` the node cannot give, and a helper generic over a whole
//    signature cannot even declare the child (no handler, no call). `Call.one(Call.handled(f, {}))` builds.
//    Now `Norm` gives one `RelayDef<Sg>` (decision 263); a union signature is still refused where it is called
//    (adversarial23-types.ts 2).
const Relay80 = Actor.define("relay80", { methods: { ping: {} } })
export const inlineChildInHelper80 = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>) =>
  // rejects a correct program: an inline child of a function given to a helper generic over its signature
  Actor.implement(Relay80)({ calls: { f: Call.many(f) }, methods: { ping: () => [] } })
export const inlineChildInInvocationHelper80 = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>) =>
  // rejects a correct program: the same in an invocation child
  Method.implement(Relay80.methods.ping)({ calls: { f: Call.one(f) } })
export const requestChildInHelper80 = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>) =>
  // (builds today: the request node form)
  Actor.implement(Relay80)({ calls: { f: Call.many(Call.handled(f, {})) }, methods: { ping: () => [] } })

// 4. `Actor.tool(method, { to })` binds the tool to `to`, or leaves it unbound (for each harness instance's
//    `bindings`) when `to` is undefined: `methodTool` reads `options.to ? { to } : {}`. Decision 187 lets `name`
//    be `string | undefined` for the same reason, but no overload takes `to: ActorId | undefined`, so a tool bound
//    to an approver that may not be configured (bound per instance otherwise) is refused; its type would be
//    `MethodTool<Sg, N, boolean, D>`, which `Harness.loop` takes and `Fn.toolkit` refuses when built. Now it is
//    (decision 263).
const Approver80 = Actor.define("approver80", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Boolean } } })
export const maybeBoundTool80 = (approver: Actor.Id<"approver80", typeof Approver80> | undefined) =>
  // rejects a correct program: a `to` that may be undefined (the tool is then unbound)
  Actor.tool(Approver80.methods.approve, { to: approver })

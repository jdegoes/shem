// Adversarial compile-time checks, pass 20: type-safety holes an adversarial
// read found (decision 202). Each `@ts-expect-error` names a wrong program that
// once compiled; each plain line marked "rejected" is a correct program the
// types once refused.
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Child, ClaudeAgent, Fn, Harness, ShemProvider } from "../src/shem/index.js"

// 1. `Sure` reads a tuple's fixed elements from its head only (`Leading`), so a
//    fixed element after a spread (`[...bs, a]`: `[...B[], A]`) is not surely
//    held: `host(...bs, a)` provides nothing for a20 (and b20's creation of a20
//    stays a requirement), and `remote({ functions: [...fs, F] })` nothing for f20,
//    though the README says "a tuple's fixed elements" are provided.
const A = Actor.define("a20", { methods: { go: { result: Schema.Number } } })
const B = Actor.define("b20", { methods: { go: { result: Schema.Number } } })
const F = Fn.define("f20", { result: Schema.Number })
const E = Fn.define("e20", { result: Schema.String })
const a = Actor.implement(A)({ methods: { go: ({ succeed }) => [succeed(1)] } })
const b = Actor.implement(B)({ children: { c: Child.many(Actor.create(A)) }, methods: { go: ({ call, succeed }) => [call("c"), succeed(1)] } })
export const hostTail = (bs: ReadonlyArray<typeof b>) => {
  // rejected: a20 is surely hosted (the tuple's last element), so b20's creation of it is met
  const env: Layer.Layer<never, never, never> = ShemProvider.host(...bs, a).pipe(Layer.provide(ShemProvider.memory))
  return env
}
export const remoteTail = (es: ReadonlyArray<typeof E>) => {
  // rejected: f20 is surely resolved (the tuple's last element)
  const l: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof F>>, ShemProvider.Unavailable, ShemProvider.ShemProvider> = ShemProvider.remote({ functions: [...es, F] })
  return l
}

// 2. A slot typed as a union (`cond ? Child.linked(G) : …`, which decision 200
//    reads member by member for requirements) is linked only when every member is
//    (`NonNullable<S[K]> extends One<any, true>` does not distribute), and its
//    `startWith` may return any member's argument (`StartOf` of a union of
//    signatures is the union of their arguments). (a) A slot that may be linked
//    needs no `startWith`, and the engine calls `d.startWith![name]!` on an
//    undefined `startWith` when the actor starts. (b) A `startWith` giving g20's
//    argument is accepted for a slot that may hold h20, which takes another.
const G = Fn.define("g20", { argument: { n: Schema.Number }, result: Schema.Number })
const H = Fn.define("h20", { argument: { s: Schema.String }, result: Schema.String })
const C = Actor.define("c20", { methods: { go: { result: Schema.Number } } })
export const maybeLinked = (linked: boolean) => {
  // @ts-expect-error a slot that may hold a linked child needs a startWith
  return Actor.implement(C)({ children: { g: linked ? Child.linked(G) : Child.one(G) }, methods: { go: ({ succeed }) => [succeed(1)] } })
}
export const maybeLinkedStarted = (linked: boolean) => {
  // rejected: the startWith such a slot needs is "not a known property"
  return Actor.implement(C)({ children: { g: linked ? Child.linked(G) : Child.one(G) }, startWith: { g: () => ({ n: 1 }) }, methods: { go: ({ succeed }) => [succeed(1)] } })
}
// (control, not a hole: a linked slot needs a startWith)
export const linkedControl = () => {
  // @ts-expect-error a linked child needs a startWith
  return Actor.implement(C)({ children: { g: Child.linked(G) }, methods: { go: ({ succeed }) => [succeed(1)] } })
}
export const eitherLinked = (useG: boolean) => {
  return Actor.implement(C)({
    children: { g: useG ? Child.linked(G) : Child.linked(H) },
    // @ts-expect-error the linked child may be h20, whose argument is { s: string }
    startWith: { g: () => ({ n: 1 }) },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
}

// 3. A handler sees a union-typed slot's handle as `never` (`Children<S>` tests
//    `S[K] extends One<…>`, `Many<…>`, `Modes<…>` on the whole union, which
//    matches none), so anything may be done with it; an optional slot's handle
//    (`{ ...(cond ? { g } : {}) }`, the form the README recommends) likewise
//    reads as `undefined` alone, `never` once checked.
export const unionHandle = (one: boolean) => {
  return Actor.implement(C)({
    children: { g: one ? Child.one(G) : Child.many(G) },
    methods: {
      go: ({ children, succeed }) => {
        // @ts-expect-error the handle is an Outgoing, undefined, or a record of them; not this
        const h: { readonly zz: 1 } = children.g
        return [succeed(h.zz)]
      }
    }
  })
}
// (control, not a hole: a one slot's handle is an Outgoing or undefined)
export const oneHandleControl = () => {
  return Actor.implement(C)({
    children: { g: Child.one(G) },
    methods: {
      go: ({ children, succeed }) => {
        // @ts-expect-error the handle is an Outgoing or undefined; not this
        const h: { readonly zz: 1 } = children.g
        return [succeed(h.zz)]
      }
    }
  })
}
export const optionalHandle = (withG: boolean) => {
  return Actor.implement(C)({
    children: { ...(withG ? { g: Child.one(G) } : {}) },
    methods: {
      go: ({ children, succeed }) => {
        const g = children.g
        if (g === undefined) return [succeed(0)]
        // @ts-expect-error the handle is an Outgoing; not this
        const h: { readonly zz: 1 } = g
        return [succeed(h.zz)]
      }
    }
  })
}

// 4. `Fn.toolkit`'s toolkit keys a tool by every name it may have: a tool whose
//    name is a union of literals (`Actor.tool(m, { to, name: cond ? "x" : "y" })`,
//    or `Fn.define(cond ? "p" : "q", …)`) types both `tools.x20` and `tools.y20`,
//    though the toolkit holds one (decision 201 dropped union-typed tools, not
//    union-named ones).
const D = Actor.define("d20", { methods: { ask: { argument: { q: Schema.String }, result: Schema.String } } })
export const unionNamedMethodTool = (x: boolean, id: Actor.Id<"d20", typeof D>) => {
  const { toolkit } = Fn.toolkit(Actor.tool(D.methods.ask, { to: id, name: x ? "x20" : "y20" }))
  // @ts-expect-error the toolkit may hold no tool y20
  const name: string = toolkit.tools.y20.name
  return name
}
export const unionNamedFunctionTool = (p: boolean) => {
  const PQ = Fn.define(p ? "p20" : "q20", { result: Schema.Number })
  const { toolkit } = Fn.toolkit(PQ)
  // @ts-expect-error the toolkit may hold no tool q20
  const name: string = toolkit.tools.q20.name
  return name
}

// 5. A harness implementation's definition is a type argument the implementation
//    need not hold: `ClaudeAgent.harness<typeof Reviewer>()` and
//    `Harness.loop<[], typeof Reviewer>()` (no `as`) are implementations of
//    `Harness` at runtime, so `host` installs "harness" while its type provides
//    `Actor.Available<reviewer20>`, and `Actor.create(Reviewer)` dies when run.
const Reviewer = Harness.named("reviewer20")
export const claudeWithoutAs = () => {
  // @ts-expect-error without `as`, the implementation is Harness's, not reviewer20's
  const l: Layer.Layer<Actor.AvailableOf<typeof Reviewer>, never, unknown> = ShemProvider.host(ClaudeAgent.harness<typeof Reviewer>())
  return l
}
export const nativeWithoutAs = () => {
  // @ts-expect-error without `as`, the implementation is Harness's, not reviewer20's
  const l: Layer.Layer<Actor.AvailableOf<typeof Reviewer>, never, unknown> = ShemProvider.host(Harness.loop<[], typeof Reviewer>({ workspaceTools: false }))
  return l
}

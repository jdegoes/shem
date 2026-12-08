// Adversarial compile-time checks, pass 54: type-safety holes an adversarial read found (decision 236).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

const Fa54 = Fn.define("fa54", { argument: { s: Schema.String }, result: Schema.Number })
const A54 = Actor.define("a54", { methods: {
  m: { argument: { s: Schema.String }, result: Schema.Number },
  n: { argument: { s: Schema.String }, result: Schema.Number },
  v: { result: Schema.Number },
  w: { result: Schema.Number }
} })
const B54 = Actor.define("b54", { methods: { m: { argument: { s: Schema.String }, result: Schema.Number } } })
const Self54 = Actor.define("self54", { methods: { run: { result: Schema.Number } } })
type Sg54<X> = Fn.SignatureOf<X>
// definitions typed as a union (`Fn<A | B>`): one of them at runtime
declare const dMix54: Fn.Definition<Sg54<typeof A54.methods.m> | Sg54<typeof Fa54>>
declare const dMN54: Fn.Definition<Sg54<typeof A54.methods.m> | Sg54<typeof A54.methods.n>>
declare const dAB54: Fn.Definition<Sg54<typeof A54.methods.m> | Sg54<typeof B54.methods.m>>
declare const dVW54: Fn.Definition<Sg54<typeof A54.methods.v> | Sg54<typeof A54.methods.w>>
declare const aid54: Actor.Id<"a54", typeof A54>
declare const aUntyped54: Actor.Id<"a54">
declare const abUntyped54: Actor.Id<"a54" | "b54">

// 1. `request(F)` of a definition typed as a union of a method and a function, with a request child for it:
//    `ClientIn`'s overload asks `IsMethod<Sg>` of the whole union (false for a method | function), so it gives a
//    function-form `Build`, with no actor id, and the slot routes it. If the definition is the method, the request
//    names no actor ("no actor for …"). `call("u", …)` on the same child is refused since decision 235.
export const clientMixed54 = (): void => { Actor.implement(Self54)({
  children: { u: Child.one(Child.caller(dMix54, {})) },
  // @ts-expect-error the definition may be a54's method m, whose request names its actor: request(id)
  methods: { run: ({ request, succeed }) => [request(dMix54)({ s: "x" }), succeed(1)] }
}) }

// 2. `request(id)` with an id that carries no definition is routed by the slots (`RefFromSlots`), whose `infer`
//    reads a union request's signature as one record: owner "a54", name "m" | "n" (or owners "a54" | "b54"). Each
//    name becomes a key whose request is `Routed`, but the slot holds one of them at runtime; a request for the
//    other finds no child, and `request` gives `{ trigger }` alone, not an output. (A regression of decision 235:
//    decision 234's per-member `RequestDef` made the slot no one child, so it offered nothing.)
export const clientIdUnionSlot54 = (): void => { Actor.implement(Self54)({
  children: { u: Child.one(Child.caller(dMN54, {})) },
  methods: { run: ({ request, succeed }) => [
    // @ts-expect-error the slot may await n, not m: the request may reach no child
    request(aUntyped54).m({ s: "x" }),
    // @ts-expect-error the slot may await m, not n: the request may reach no child
    request(aUntyped54).n({ s: "x" }),
    succeed(1)] }
}) }
export const clientIdUnionOwner54 = (): void => { Actor.implement(Self54)({
  children: { u: Child.one(Child.caller(dAB54, {})) },
  methods: { run: ({ request, succeed }) => [
    // @ts-expect-error the slot may await b54's m while the id names a54, or the reverse
    request(abUntyped54).m({ s: "x" }),
    succeed(1)] }
}) }

// 3. Over-tight since decision 235: a linked request of a union of methods that each take nothing must start with
//    `{ to, argument }` (`AcrossStartOf` makes `argument: void` required), where one such method starts with
//    `{ to }` alone (`OneStartOf`, and decision 235's "as `call` reads it"). Before decision 234 this built.
export const startUnionVoidMethods54 = Actor.implement(Self54)({
  children: { u: Child.linked(Child.caller(dVW54, {})) },
  startWith: { u: () => ({ to: aid54 }) },
  methods: { run: ({ succeed }) => [succeed(1)] }
})

// (decision 236) A correct program: an id carrying no definition still routes to a slot of one signature.
declare const dM54: Fn.Definition<Sg54<typeof A54.methods.m>>
export const clientIdOneSlot54 = (): void => { Actor.implement(Self54)({
  children: { u: Child.one(Child.caller(dM54, {})) },
  methods: { run: ({ request, succeed }) => [request(aUntyped54).m({ s: "x" }), succeed(1)] }
}) }

// Adversarial compile-time checks, pass 55: type-safety holes an adversarial read found (decision 237).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Fn, type Out } from "../src/shem/index.js"

const Self55 = Actor.define("self55", { methods: { run: { result: Schema.Number } } })
const G55 = Fn.define("g55", { argument: { s: Schema.String }, result: Schema.Number, yields: Schema.String })
const H55 = Fn.define("h55", { argument: { s: Schema.String }, result: Schema.Number, yields: Schema.Number })
const A55 = Actor.define("a55", { methods: { m: { argument: { s: Schema.String }, result: Schema.Number } } })
declare const aid55: Actor.Id<"a55", typeof A55>
declare const cfg55: Fn.Token<{ readonly k: number }>
const gUses55 = Child.one(Child.caller(G55, { uses: { cfg: cfg55 }, on: { start: ({ provided }) => { provided.cfg.k.toFixed(); return [] } } }))
const gOne55 = Child.one(G55)
const hOne55 = Child.one(H55)
const gLinked55 = Child.linked(G55)
const gModes55 = Child.modes({ a: G55 })
const mOne55 = Child.one(A55.methods.m)
const mModes55 = Child.modes({ x: A55.methods.m })
// children typed as a union of records (decision 201: read member by member)
declare const kidsUses55: { readonly g: typeof gUses55 } | { readonly h: typeof hOne55 }
declare const kidsLinked55: { readonly g: typeof gOne55 } | { readonly g: typeof gLinked55 }
declare const kidsModes55: { readonly g: typeof gOne55 } | { readonly g: typeof gModes55 }
declare const kidsMethod55: { readonly g: typeof mOne55 } | { readonly g: typeof mModes55 }
declare const kidsGH55: { readonly g: typeof gOne55 } | { readonly h: typeof hOne55 }

// 1. `UsedBy` reads children typed as a union of records through a homomorphic mapped type, which distributes,
//    then indexes it by `keyof S` (the keys every member shares): with disjoint keys that is never, so nothing
//    is used. The child g uses { cfg }, which the actor need not provide (provided.cfg is undefined), and a
//    `provides` for it is refused as an unknown key.
export const usedByUnion55 = (): void => {
  // @ts-expect-error g may be there, and uses { cfg }, which the actor does not provide
  Actor.implement(Self55)({ children: kidsUses55, methods: { run: ({ succeed }) => [succeed(1)] } })
}
export const usedByUnionProvided55 = () => Actor.implement(Self55)({
  children: kidsUses55,
  // rejects a correct program: provides exactly what g uses
  provides: () => ({ cfg: { k: 1 } }),
  methods: { run: ({ succeed }) => [succeed(1)] }
})

// 2. `request` routing (`SlotFor`) of children typed as a union of records: its homomorphic mapped type distributes,
//    so the key one member routes to counts though another member's g is linked, or a modes slot, which the
//    runtime's `find` skips: the request reaches no child, and `request` gives `{ trigger }` alone, not an output.
export const clientLinkedMember55 = () => Actor.implement(Self55)({
  children: kidsLinked55,
  startWith: { g: () => ({ s: "x" }) },
  methods: { run: ({ request, succeed }) => {
    // @ts-expect-error g may be linked: no child awaits the request, which is no output
    const o: Out = request(G55)({ s: "x" })
    return [o, succeed(1)]
  } }
})
export const clientModesMember55 = () => Actor.implement(Self55)({
  children: kidsMethod55,
  methods: { run: ({ request, succeed }) => {
    // @ts-expect-error g may be a modes slot: no child awaits the request, which is no output
    const o: Out = request(aid55).m({ s: "x" })
    return [o, succeed(1)]
  } }
})

// 3. The same for `call` and `enter` (`CallableChildren`, `ModeChildren`): a key callable (or a modes slot) in one
//    member is offered though another member's slot under it is linked, a modes slot (`sl.def` undefined at
//    runtime), or a `one`.
export const callLinkedMember55 = () => Actor.implement(Self55)({
  children: kidsLinked55,
  startWith: { g: () => ({ s: "x" }) },
  methods: { run: ({ call, succeed }) => [
    // @ts-expect-error g may be linked, opened with the actor: call does not start it
    call("g", { s: "x" }),
    succeed(1)] }
})
export const callEnterModesMember55 = () => Actor.implement(Self55)({
  children: kidsModes55,
  methods: { run: ({ call, enter, succeed }) => [
    // @ts-expect-error g may be a modes slot, which is entered, not called
    call("g", { s: "x" }),
    // @ts-expect-error g may be a one, which is called, not entered
    enter("g", "a", { s: "y" }),
    succeed(1)] }
})

// 4. Over-tight: the `yielded` table of children typed as a union of records is keyed by `keyof S` (the shared
//    keys), so a handler for a child one member holds is refused, where `done` (keyed by the distributive
//    `UnlinkedChildren`) takes it. At runtime an absent slot's handler is no mistake (decision 216).
export const yieldedUnion55 = () => Actor.implement(Self55)({
  children: kidsGH55,
  on: {
    done: { g: () => [], h: () => [] },
    // rejects a correct program: g and h may each be there and yield
    yielded: { g: (_: { readonly input: { readonly value: string } }) => [], h: (_: { readonly input: { readonly value: number } }) => [] }
  },
  methods: { run: ({ succeed }) => [succeed(1)] }
})

// 5. `request(F)` of a definition typed as a union routes to a slot whose request signature is that union
//    (`Child.caller(d1, …)`): `Same` compares the two unions whole. The slot holds one member at runtime, d2
//    may be the other (d1 is f55u, d2 g55u), and `request` then gives `{ trigger }` alone. Decision 236 closed
//    this for `request(id)` (`RefFromSlots`); the relay form (`Child.one(d1)`) is refused already.
const Fu55 = Fn.define("f55u", { argument: { s: Schema.String }, result: Schema.Number })
const Gu55 = Fn.define("g55u", { argument: { s: Schema.String }, result: Schema.Number })
declare const d1u55: Fn.Definition<Fn.SignatureOf<typeof Fu55> | Fn.SignatureOf<typeof Gu55>>
declare const d2u55: Fn.Definition<Fn.SignatureOf<typeof Fu55> | Fn.SignatureOf<typeof Gu55>>
export const clientUnionSlot55 = () => Actor.implement(Self55)({
  children: { u: Child.one(Child.caller(d1u55, {})) },
  methods: { run: ({ request, succeed }) => {
    // @ts-expect-error the slot may await f55u while d2 is g55u: the request may reach no child
    const o: Out = request(d2u55)({ s: "x" })
    return [o, succeed(1)]
  } }
})

// Adversarial compile-time checks, pass 55: type-safety holes an adversarial read found (decision 237).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Fn, type Out, Call } from "../src/shem/index.js"

const Self55 = Actor.define("self55", { methods: { run: { result: Schema.Number } } })
const G55 = Fn.define("g55", { argument: { s: Schema.String }, result: Schema.Number, yields: Schema.String })
const H55 = Fn.define("h55", { argument: { s: Schema.String }, result: Schema.Number, yields: Schema.Number })
const A55 = Actor.define("a55", { methods: { m: { argument: { s: Schema.String }, result: Schema.Number } } })
declare const aid55: Actor.Id<"a55", typeof A55>
declare const cfg55: Fn.Token<{ readonly k: number }>
const gUses55 = Call.one(Call.handled(G55, { uses: { cfg: cfg55 }, on: { start: ({ provided }) => { provided.cfg.k.toFixed(); return [] } } }))
const gOne55 = Call.one(G55)
const hOne55 = Call.one(H55)
const gLinked55 = Call.linked(G55)
// children typed as a union of records (decision 201: read member by member)
declare const kidsUses55: { readonly g: typeof gUses55 } | { readonly h: typeof hOne55 }
declare const kidsLinked55: { readonly g: typeof gOne55 } | { readonly g: typeof gLinked55 }
declare const kidsGH55: { readonly g: typeof gOne55 } | { readonly h: typeof hOne55 }

// 1. `UsedBy` reads children typed as a union of records through a homomorphic mapped type, which distributes,
//    then indexes it by `keyof S` (the keys every member shares): with disjoint keys that is never, so nothing
//    is used. The child g uses { cfg }, which the actor need not provide (provided.cfg is undefined), and a
//    `provides` for it is refused as an unknown key.
export const usedByUnion55 = (): void => {
  // @ts-expect-error g may be there, and uses { cfg }, which the actor does not provide
  Actor.implement(Self55)({ calls: kidsUses55, methods: { run: ({ succeed }) => [succeed(1)] } })
}
export const usedByUnionProvided55 = () => Actor.implement(Self55)({
  calls: kidsUses55,
  // rejects a correct program: provides exactly what g uses
  provides: () => ({ cfg: { k: 1 } }),
  methods: { run: ({ succeed }) => [succeed(1)] }
})

// 2. (gone with decision 373: `request` routing (`SlotFor`) of children typed as a union of records, where a key one
//    member routed to counted though another member's g was linked or a modes slot. A request now names its call,
//    which 3 checks, and modes are no slot under `calls`, so a call's key cannot be a modes slot.)

// 3. `request.<call>` (was `call`, `CallableChildren`): a key callable in one member is offered though another
//    member's slot under it is linked.
export const callLinkedMember55 = () => Actor.implement(Self55)({
  calls: kidsLinked55,
  startWith: { g: () => ({ s: "x" }) },
  methods: { run: ({ request, succeed }) => [
    // @ts-expect-error g may be linked, opened with the actor: call does not start it
    request.g({ s: "x" }),
    succeed(1)] }
})
// 4. Over-tight: the `yielded` table of children typed as a union of records is keyed by `keyof S` (the shared
//    keys), so a handler for a child one member holds is refused, where `done` (keyed by the distributive
//    `UnlinkedChildren`) takes it. At runtime an absent slot's handler is no mistake (decision 216).
export const yieldedUnion55 = () => Actor.implement(Self55)({
  calls: kidsGH55,
  on: {
    response: { g: () => [], h: () => [] },
    // rejects a correct program: g and h may each be there and yield
    emitted: { g: (_: { readonly element: string }) => [], h: (_: { readonly element: number }) => [] }
  },
  methods: { run: ({ succeed }) => [succeed(1)] }
})

// 5. `request(F)` of a definition typed as a union routes to a slot whose request signature is that union
//    (`Call.handled(d1, …)`): `Same` compares the two unions whole. The slot holds one member at runtime, d2
//    may be the other (d1 is f55u, d2 g55u), and `request` then gives `{ trigger }` alone. Decision 236 closed
//    this for `request(id)` (`RefFromSlots`); the relay form (`Call.one(d1)`) is refused already.
const Fu55 = Fn.define("f55u", { argument: { s: Schema.String }, result: Schema.Number })
const Gu55 = Fn.define("g55u", { argument: { s: Schema.String }, result: Schema.Number })
declare const d1u55: Fn.Definition<Fn.SignatureOf<typeof Fu55> | Fn.SignatureOf<typeof Gu55>>
declare const d2u55: Fn.Definition<Fn.SignatureOf<typeof Fu55> | Fn.SignatureOf<typeof Gu55>>
export const clientUnionSlot55 = () => Actor.implement(Self55)({
  calls: { u: Call.one(Call.handled(d1u55, {})) },
  methods: { run: ({ trigger, succeed }) => {
    // (a documented limit, decision 373: a trigger, as a request names its call; but the slot may declare f55u while
    // d2 is g55u, so d2 may be declared by no call, and the types cannot tell d1 and d2 apart: `trigger` takes a
    // definition whose type some call declares, so this compiles)
    const o: Out = trigger(d2u55)({ s: "x" })
    return [o, succeed(1)]
  } }
})

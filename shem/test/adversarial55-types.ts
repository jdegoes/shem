// Adversarial compile-time checks, pass 55: type-safety holes an adversarial read found (decision 237).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Fn, type Out, Call } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

const Self55 = Actor.define("self55", { methods: { run: { result: Schema.Number } } })
const G55 = Fn.define("g55", { argument: { s: Schema.String }, result: Schema.Number, emits: Schema.String })
const H55 = Fn.define("h55", { argument: { s: Schema.String }, result: Schema.Number, emits: Schema.Number })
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
//    Since decision 380 a trigger names its call (`trigger.u`), which sends the definition the slot holds, the one the
//    host registered; a trigger by definition, which could not tell d1 from d2, is gone. The foundation's
//    `request(F)(…).trigger()` counts F as declared only by a slot holding one definition for sure, and only when F's
//    own type is not a union, so it refuses d2 (and d1 too: their types are the same).
export const clientUnionSlot55 = () => Actor.implement(Self55)({
  calls: { u: Call.one(Call.handled(d1u55, {})) },
  methods: { run: ({ trigger, succeed }) => {
    const o: Out = trigger.u({ s: "x" })   // the slot's own definition: sound
    return [o, succeed(1)]
  } }
})
export const clientUnionSlotByDefinition55 = () => Actor.implement(Self55)({
  calls: { u: Call.one(Call.handled(d1u55, {})) },
  methods: { run: ({ trigger, succeed }) => [
    // @ts-expect-error a trigger names its call, not a definition: d2 may be declared by no call
    trigger(d2u55)({ s: "x" }),
    succeed(1)] }
})
export const coreUnionSlot55 = () => Core.callee(Self55.methods.run, {
  children: { u: Call.one(Call.handled(d1u55, {})) },
  decision: Schema.Number,
  decide: () => 1,
  outputs: ({ request }) => [
    // @ts-expect-error d2's type is a union: the slot holds one member at run time, which may not be d2
    request(d2u55)({ s: "x" }).trigger()
  ]
})
export const coreUnionSlotSame55 = () => Core.callee(Self55.methods.run, {
  children: { u: Call.one(Call.handled(d1u55, {})) },
  decision: Schema.Number,
  decide: () => 1,
  outputs: ({ request }) => [
    // @ts-expect-error d1's type is a union too, the same as d2's: the types cannot tell which the slot holds
    request(d1u55)({ s: "x" }).trigger()
  ]
})

// Adversarial compile-time checks, pass 57: type-safety holes an adversarial read found (decision 239).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

const Self57 = Actor.define("self57", { methods: { run: { result: Schema.Number }, h: { result: Schema.Number } } })
const G57 = Fn.define("g57", { argument: { s: Schema.String }, result: Schema.Number })
const H57 = Fn.define("h57", { argument: { n: Schema.Number }, result: Schema.Number })
const gOne57 = Child.one(G57)
const hOne57 = Child.one(H57)
// children typed as a union of records (decision 201: read member by member); h is in one member only
declare const kidsShared57: { readonly g: typeof gOne57; readonly h: typeof hOne57 } | { readonly g: typeof gOne57 }

// 1. `SharedNames` reads the children's names as `keyof S`, which for a union of records is the keys every member
//    shares: h, a child in one member, also names the method h handled by an invocation child, yet the program
//    compiles (a single record holding h is refused), and `Actor.implement` throws when it runs.
export const sharedNameOneMember57 = () =>
  // @ts-expect-error the child h, in one member, shares its name with the method h handled by an invocation child
  Actor.implement(Self57)({
    children: kidsShared57,
    methods: { run: ({ succeed }) => [succeed(1)], h: Child.callee(Self57.methods.h, {}) }
  })

// 2. `UsedBy` indexes `{ [K in keyof S]: … }[keyof S]`, a homomorphic mapped type, which keeps an optional slot's
//    `?`: the index then holds `undefined`, and the intersection of what the children use is never. So children
//    with any optional slot (the form decision 201 recommends for conditional children,
//    `{ ...(c ? { h } : {}) }`) use nothing: g uses { cfg }, the actor need not provide it (`provided.cfg` is
//    undefined when g runs), and a `provides` for it is refused as an unknown key.
declare const cfg57: Fn.Token<{ readonly k: number }>
const gUses57 = Child.one(Child.caller(G57, { uses: { cfg: cfg57 }, on: { start: ({ provided }) => { provided.cfg.k.toFixed(); return [] } } }))
export const usedByOptional57 = (c: boolean) =>
  // @ts-expect-error g uses { cfg }, which the actor does not provide
  Actor.implement(Self57)({
    children: { g: gUses57, ...(c ? { k: hOne57 } : {}) },
    methods: { run: ({ succeed }) => [succeed(1)], h: ({ succeed }) => [succeed(2)] }
  })
export const usedByOptionalProvided57 = (c: boolean) => Actor.implement(Self57)({
  children: { g: gUses57, ...(c ? { k: hOne57 } : {}) },
  // rejects a correct program: provides exactly what g uses
  provides: () => ({ cfg: { k: 1 } }),
  methods: { run: ({ succeed }) => [succeed(1)], h: ({ succeed }) => [succeed(2)] }
})

// 3. `Child.modes` maps its cases homomorphically, so a case the cases may hold (`{ a, ...(c ? { b } : {}) }`)
//    stays optional, its type `… | undefined`; `OneChild` then reads `undefined` as one of that case's members
//    (`[R | undefined]` is no `[R & undefined]`), so the slot is no one child and `enter` takes none of its modes:
//    entering a, which is always there, is refused.
export const enterOptionalCase57 = (c: boolean) => Actor.implement(Self57)({
  children: { m: Child.modes({ a: Schema.Number, ...(c ? { b: G57 } : {}) }) },
  methods: {
    run: ({ enter, succeed }) => [
      // rejects a correct program: a is a mode of m whatever c is
      enter("m", "a", 1),
      succeed(1)
    ],
    h: ({ succeed }) => [succeed(2)]
  }
})

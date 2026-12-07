// Adversarial compile-time checks, pass 53: type-safety holes an adversarial read found (decision 235).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

const Fa53 = Fn.define("fa53", { argument: { s: Schema.String }, result: Schema.Number })
const Fv53 = Fn.define("fv53", { result: Schema.Number })
const A53 = Actor.define("a53", { methods: {
  m: { argument: { s: Schema.String }, result: Schema.Number },
  v: { result: Schema.Number }
} })
const Self53 = Actor.define("self53", { methods: { run: { result: Schema.Number } } })

// 1. `call(child, …)` with a child key typed as a union of a function's child and a method's child: `AcrossArgs`
//    asks `true extends IsMethod<Sg>` of the whole union, and `IsMethod` of a union of a method and a function is
//    `false` (`[KindOf<Sg>] extends ["method"]`, KindOf giving "method" | "function"), so the call takes the
//    function form, with no actor id: the method's request names no actor (a runtime defect, "no actor for …").
//    No argument list fits both (a method needs an id, a function refuses one): it should be refused.
export const callMixedKey = (c: boolean) => Actor.implement(Self53)({
  children: { f: Child.one(Fa53), m: Child.one(A53.methods.m), fv: Child.one(Fv53), mv: Child.one(A53.methods.v) },
  methods: { run: ({ call, succeed }) => {
    const k: "f" | "m" = c ? "f" : "m"
    const kv: "fv" | "mv" = c ? "fv" : "mv"
    return [
      // @ts-expect-error the child may be m, a method's request, which names its actor
      call(k, { s: "x" }),
      // @ts-expect-error the child may be mv, a method's request, which names its actor
      call(kv),
      succeed(1)]
  } }
})

// 2. The same for `enter(child, mode, …)` with a mode typed as a union of a method's request case and a function's
//    request case or a Schema mode (`ModeSig`, owner "", reads as a function): `EnterArgs` sends it to the same
//    `AcrossArgs`, so the method case is entered with no actor id.
export const enterMixedMode = (c: boolean) => Actor.implement(Self53)({
  children: { md: Child.modes({ f: Fa53, m: A53.methods.m, s: Schema.Struct({ s: Schema.String }) }) },
  methods: { run: ({ enter, succeed }) => {
    const k: "f" | "m" = c ? "f" : "m"
    const ks: "s" | "m" = c ? "s" : "m"
    return [
      // @ts-expect-error the mode may be m, a method's request, which names its actor
      enter("md", k, { s: "x" }),
      // @ts-expect-error the mode may be m, a method's request, which names its actor
      enter("md", ks, { s: "x" }),
      succeed(1)]
  } }
})

// 3. Over-tight since decision 234: a helper generic over a whole signature hosting `Child.request(d, …)` (in
//    `Child.one` or `Child.many`; a `Child.modes` case is decision 205's documented limit) is refused by the
//    `provides` check. `RequestDef` is now a distributive conditional on `Sg`, which TypeScript does not reduce
//    for a generic `Sg`, so the child's `uses` (and with it `ProvidesKey`) stays undecided. Before decision 234 these built.
export const genericRequestOne = <Sg extends Fn.Signature>(d: Fn.Definition<Sg>) => Actor.implement(Self53)({
  children: { u: Child.one(Child.request(d, {})) },
  methods: { run: ({ succeed }) => [succeed(1)] }
})
export const genericRequestMany = <Sg extends Fn.Signature>(d: Fn.Definition<Sg>) => Actor.implement(Self53)({
  children: { u: Child.many(Child.request(d, {})) },
  methods: { run: ({ succeed }) => [succeed(1)] }
})

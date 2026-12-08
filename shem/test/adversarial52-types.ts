// Adversarial compile-time checks, pass 52: type-safety holes an adversarial read found (decision 234).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

const Fa52 = Fn.define("fa52", { argument: { s: Schema.String }, result: Schema.Number })
const Fb52 = Fn.define("fb52", { argument: { n: Schema.Number }, result: Schema.Number })
const Fv52 = Fn.define("fv52", { result: Schema.Number })
const Self52 = Actor.define("self52", { methods: { run: { result: Schema.Number } } })

// 1. `call(child, …)` with a child key typed as a union (a child chosen at runtime): `CallArgs` reads the union
//    of the children's signatures as one (`[Sg["argument"]] extends [void]`, not per member), so the call is one
//    function whose argument is the union of the children's arguments. An argument fitting one child is taken for
//    the other (fb52 called with { s }), and one that takes nothing lets the argument be left out for the other.
//    (Not decision 232's documented limit, which is TypeScript calling a union of functions with the fewest
//    arguments: here the one function takes either member's argument, a wrong one included.)
export const callUnionKey = (c: boolean) => Actor.implement(Self52)({
  children: { a: Child.one(Fa52), b: Child.one(Fb52), v: Child.one(Fv52) },
  methods: { run: ({ call, succeed }) => {
    const k: "a" | "b" = c ? "a" : "b"
    const kv: "a" | "v" = c ? "a" : "v"
    return [
      // @ts-expect-error the child may be b, whose fb52 takes { n }, not { s }
      call(k, { s: "x" }),
      // @ts-expect-error the child may be a, whose fa52 takes { s }
      call(kv),
      succeed(1)]
  } }
})

// 2. The same for `enter(child, mode, …)` with a mode typed as a union: `EnterArgs` reads the union of cases as
//    one (`ModeArgs<{ s } | { n }>`), so a mode's argument is taken for another mode, and one taking nothing lets
//    the argument be left out for a mode that takes one.
export const enterUnionMode = (c: boolean) => Actor.implement(Self52)({
  children: { m: Child.modes({ a: Schema.Struct({ s: Schema.String }), b: Schema.Struct({ n: Schema.Number }), v: Schema.Void }) },
  methods: { run: ({ enter, succeed }) => {
    const k: "a" | "b" = c ? "a" : "b"
    const kv: "a" | "v" = c ? "a" : "v"
    return [
      // @ts-expect-error the mode may be b, which takes { n }, not { s }
      enter("m", k, { s: "x" }),
      // @ts-expect-error the mode may be a, which takes { s }
      enter("m", kv),
      succeed(1)]
  } }
})

// 3. `Child.caller` of a definition typed as a union (`Fn<A | B>`, or `(c ? D1 : D2).methods.m`) keeps the union
//    signature in one node type (not per member, as `Child.one(F)`'s relay does through `RelayOf`), so the slot is
//    "one child" (`OneChild`) and `call`, `request(F)` and `startWith` read the union's argument as one: an argument
//    fitting one member is taken for the other, and a void member lets it be left out. A relay of the same
//    definition (`Child.one(Fu52)`) is refused by `call`.
const Fu52: Fn.Fn<Fn.SignatureOf<typeof Fa52> | Fn.SignatureOf<typeof Fb52>> = Fa52
const Fuv52: Fn.Fn<Fn.SignatureOf<typeof Fa52> | Fn.SignatureOf<typeof Fv52>> = Fa52
const requestU52 = Child.caller(Fu52, {})
const requestUv52 = Child.caller(Fuv52, {})
export const callUnionRequest = Actor.implement(Self52)({
  children: { u: Child.one(requestU52), uv: Child.one(requestUv52) },
  methods: { run: ({ call, request, succeed }) => [
    // @ts-expect-error the function may be fb52, which takes { n }, not { s }
    call("u", { s: "x" }),
    // @ts-expect-error the function may be fa52, which takes { s }
    call("uv"),
    succeed(1)] }
})
export const clientUnionRequest = (): void => { Actor.implement(Self52)({
  children: { u: Child.one(requestU52) },
  // (decision 235: a union request's argument is read across its members where it is called, and refused)
  // @ts-expect-error the function may be fb52, which takes { n }, not { s }
  methods: { run: ({ request, succeed }) => [request(Fu52)({ s: "x" }), succeed(1)] }
}) }
export const startUnionRequest = Actor.implement(Self52)({
  children: { u: Child.linked(requestU52) },
  // @ts-expect-error the function may be fb52, which takes { n }, not { s }
  startWith: { u: () => ({ s: "x" }) },
  methods: { run: ({ succeed }) => [succeed(1)] }
})

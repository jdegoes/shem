// Adversarial compile-time checks, pass 82: type-safety holes an adversarial read found, now regressions.
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that once
// compiled; each line marked "rejected a correct program" once failed to compile.
// (1 and 2: `Actor.tool` is one signature, its result read from the options' type; 3: a node's `provides` keys are
// chosen by key alone, `Lacking` in node.ts, and a value that fits it but not its child is refused where it is
// provided, `UsesOf`)
import { Layer, Schema } from "effect"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"

const Approver82 = Actor.define("approver82", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Boolean } } })
type Approver82Id = Actor.Id<"approver82", typeof Approver82>
type NotBound82<N extends string> = { readonly "Fn.toolkit's method tools are bound (Actor.tool(method, { to }))": N }

// 1. Decision 264's catch-all overload (`{ to?: ActorId; name?: N }`) also takes options that have no `to` at all,
//    or a `to` typed undefined beside a name that may be undefined: surely unbound tools, typed `boolean`, so
//    `Fn.toolkit`'s "bound" requirement is gone again (as pass 81's first finding, for `{ to: undefined }`).
export const forwardedNameOnly82 = (options: { readonly name?: string }) => {
  const { handlers } = Fn.toolkit(Actor.tool(Approver82.methods.approve, options))
  // @ts-expect-error options without `to` make an unbound tool: Fn.toolkit's requirement says so
  const h: Layer.Layer<Layer.Success<typeof handlers>, never, Exclude<Layer.Services<typeof handlers>, NotBound82<string>>> = handlers
  return h
}
export const undefinedToAndName82 = () => {
  const { handlers } = Fn.toolkit(Actor.tool(Approver82.methods.approve, { to: undefined, name: undefined }))
  // @ts-expect-error a `to` typed undefined is unbound, whatever the name: Fn.toolkit's requirement says so
  const h: Layer.Layer<Layer.Success<typeof handlers>, never, Exclude<Layer.Services<typeof handlers>, NotBound82<"approve">>> = handlers
  return h
}

// 2. The name-less overloads (`{ to }`, `{ to: undefined }`, `{ to: ActorId | undefined }`) do not say `name?: undefined`,
//    so options in a variable with an optional `name` (no excess-key check) resolve to them: the tool's name is typed
//    as the method's, though the runtime names it `options.name ?? method.name`. Likewise `{ name }` does not say
//    `to?: undefined`, so options whose `to` is optional are typed surely unbound (and lose the id's definition).
export const forwardedOptionalName82 = (options: { readonly to: Approver82Id; readonly name?: string }) => {
  // @ts-expect-error the tool is named `options.name` when given: its name may be any string
  const n: "approve" = Actor.tool(Approver82.methods.approve, options).name
  return n
}
export const forwardedOptionalTo82 = (options: { readonly name: "check"; readonly to?: Approver82Id }) => {
  const { handlers } = Fn.toolkit(Actor.tool(Approver82.methods.approve, options))
  // rejected a correct program: the tool is bound when `to` is given (decision 263 takes it, refused when built if not)
  const maybeBound: [Extract<Layer.Services<typeof handlers>, NotBound82<"check">>] extends [never] ? true : false = true
  return maybeBound
}

// 3. A node passes on what its own `uses` holds (`Lacking` in node.ts reads `U[K] extends N[K]`), but in a helper
//    generic in a token's value type that conditional does not reduce (`T extends T` on a type parameter), so the
//    node is told to provide what it already uses. The same node with a concrete token builds.
const F82 = Fn.define("f82", { argument: { n: Schema.Number }, result: Schema.Number })
const Go82 = Actor.define("go82", { methods: { go: { result: Schema.Number } } })
export const genericTokenPassedOn82 = <T>(token: Fn.Token<T>) => {
  const r = Call.handled(F82, { uses: { cfg: token }, on: { start: () => [] } })
  // rejected a correct program: the invocation uses { cfg }, which is all its child uses
  return Method.implement(Go82.methods.go)({ uses: { cfg: token }, calls: { m: Call.one(r) }, on: { start: ({ succeed }) => [succeed(1)] } })
}
export const genericTokenPassedOnMode82 = <T>(token: Fn.Token<T>) => {
  const r = Call.handled(F82, { uses: { cfg: token }, on: { start: () => [] } })
  // rejected a correct program: the mode uses { cfg }, which is all its child uses
  return Mode.make({ uses: { cfg: token }, calls: { m: Call.one(r) }, on: { start: () => [] } })
}

// (and the forms the one signature must keep)
// a helper generic over its options, as the overloads' catch-all took it: possibly bound, any name
export const genericOptions82 = <O extends { readonly to?: Approver82Id; readonly name?: string }>(options: O) => {
  const t: Fn.MethodTool<any, string, boolean> = Actor.tool(Approver82.methods.approve, options)
  return t
}
// an inline name stays a literal, so a name used twice is still a need no Layer provides
export const inlineNames82 = (id: Approver82Id) => {
  const { handlers } = Fn.toolkit(Actor.tool(Approver82.methods.approve, { to: id, name: "a1" }), Actor.tool(Approver82.methods.approve, { to: id, name: "a1" }))
  // @ts-expect-error the name "a1" is used twice
  const h: Layer.Layer<Layer.Success<typeof handlers>, never, Exclude<Layer.Services<typeof handlers>, { readonly "a tool name is used twice": "a1" }>> = handlers
  return h
}
export const misspelledBeside82 = (id: Approver82Id) =>
  // @ts-expect-error "nmae" is not an option (a misspelling of "name")
  Actor.tool(Approver82.methods.approve, { to: id, nmae: "check" })

// (3, the other side: a node whose own value does not fit what its child needs of the key it passes on)
declare const text82: Fn.Token<string>
declare const count82: Fn.Token<number>
declare const exact82: Fn.Token<"a">
const requiresCount82 = Call.handled(F82, { uses: { cfg: count82 }, on: { start: () => [] } })
const requiresExact82 = Call.handled(F82, { uses: { cfg: exact82 }, on: { start: () => [] } })
export const passedOnMismatch82 = () => {
  const go = Method.implement(Go82.methods.go)({ uses: { cfg: text82 }, calls: { m: Call.one(requiresCount82) }, on: { start: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the invocation passes cfg on to a child that needs a number: a string provided fits only it
  return Actor.implement(Go82)({ provides: () => ({ cfg: "x" }), methods: { go } })
}
export const passedOnNarrower82 = () => {
  const go = Method.implement(Go82.methods.go)({ uses: { cfg: text82 }, calls: { m: Call.one(requiresExact82) }, on: { start: ({ succeed }) => [succeed(1)] } })
  // (what fits both, "a", builds)
  Actor.implement(Go82)({ provides: () => ({ cfg: "a" as const }), methods: { go } })
  // @ts-expect-error the child needs "a": any string provided fits the invocation only
  return Actor.implement(Go82)({ provides: () => ({ cfg: "x" }), methods: { go } })
}
export const passedOnUnprovided82 = () => {
  const go = Method.implement(Go82.methods.go)({ uses: { cfg: count82 }, calls: { m: Call.one(requiresCount82) }, on: { start: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the invocation and its child use cfg, which the actor does not provide
  return Actor.implement(Go82)({ methods: { go } })
}

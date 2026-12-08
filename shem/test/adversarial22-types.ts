// Adversarial compile-time checks, pass 22: type-safety holes an adversarial
// read found (decision 204). Each `@ts-expect-error` names a wrong program
// that once compiled; each plain line marked "rejected" is a correct program
// the types once refused.
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

const G = Fn.define("g22", { argument: { n: Schema.Number }, result: Schema.Number })
const H = Fn.define("h22", { argument: { s: Schema.String }, result: Schema.String })
const C = Actor.define("c22", { methods: { go: { result: Schema.Number } } })

// 1. A mode whose case is typed as a union (`Child.modes({ a: c ? X : Y })`, as
//    `Norm` distributes) takes either member's argument in `enter`: `OneChild`
//    reads a `Modes` slot as a whole, not its cases (decision 203 read a `One`'s
//    and a `Many`'s child, not these).
export const modeCaseUnion = (num: boolean) => Actor.implement(C)({
  children: { m: Child.modes({ a: num ? Schema.Number : Schema.String }) },
  methods: { go: ({ enter, succeed }) => [
    // @ts-expect-error the mode a may hold a string
    enter("m", "a", 1),
    succeed(1)] }
})
export const modeCaseRequestUnion = (useG: boolean) => Actor.implement(C)({
  children: { m: Child.modes({ a: useG ? G : H }) },
  methods: { go: ({ enter, succeed }) => [
    // @ts-expect-error the mode a may be a request of h22, whose argument is { s: string }
    enter("m", "a", { n: 1 }),
    succeed(1)] }
})

// 2. `request(id)` with an id typed without its definition is routed by the
//    slots (`RefFromSlots`), which read a slot whose child is typed as a union
//    (`Child.one(c ? D.methods.go : D.methods.stop)`) as awaiting each member's
//    method, with either's argument: `call` refuses that slot (decision 203),
//    and `request(id)` with the definition gives `Unrouted`.
const DM = Actor.define("dm22", { methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number },
  stop: { argument: { s: Schema.String }, result: Schema.Number } } })
export const refFromUnionSlot = (useGo: boolean, id: Actor.Id<"dm22">) => Actor.implement(C)({
  children: { r: Child.one(useGo ? DM.methods.go : DM.methods.stop) },
  methods: { go: ({ request, succeed }) => [
    // @ts-expect-error the slot may await stop, not go (the request is then not an output), and go takes { n }
    request(id).go({ s: "x" }),
    succeed(1)] }
})

// 3. A helper generic in a mode's value type cannot enter it: `ModeArgs<T>`
//    waits on `[T] extends [never]`, whose branch `[]` refuses `[T]` (`CallArgs`,
//    whose branches all take the argument, decides; `call` in the same helper builds).
export const genericMode = <T>(s: Schema.Codec<T>, v: T) => Actor.implement(C)({
  children: { m: Child.modes({ a: s }) },
  // rejected: the mode a holds a T, and v is one
  methods: { go: ({ enter, succeed }) => [enter("m", "a", v), succeed(1)] }
})

// 4. A slot that may be linked (`c ? Child.linked(G) : Child.one(H)`): its `done`
//    handler (decision 203) reads the result of every member, the linked one's
//    included, though only an unlinked member ends with `Done`.
export const doneUnlinkedMember = (linked: boolean) => Actor.implement(C)({
  children: { g: linked ? Child.linked(G) : Child.one(H) },
  startWith: { g: () => ({ n: 1 }) },
  // rejected: only h22, the unlinked member, ends with Done, and its result is a string
  on: { done: { g: ({ input }) => { const r: string | undefined = input.ok ? input.result : undefined; return r === undefined ? [] : [] } } },
  methods: { go: ({ succeed }) => [succeed(1)] }
})

// Names in the machine layer (decision 373): modes, calls, requests and triggers are named by literal keys, and a name
// typed as a pattern or a union is refused unless what it may name all fit. These guard the hazards the old
// children-record tests of adversarial passes 110-112 guarded (modes beside calls under one record, entered or called by
// a pattern or a union key), which cannot be written since modes are a table of their own.
import { Schema } from "effect"
import { Actor, Call, Fn, Mode } from "../src/shem/index.js"
const F = Fn.define("pp.f", { argument: Schema.Number, result: Schema.Number })
const P = Actor.define("pp.p", { methods: { go: { argument: Schema.Boolean } } })
declare const pat: `a${string}`
// 1 enter by a pattern-typed name
export const e1 = () => Actor.implement(P)({ modes: { a1: Schema.Number, a2: Schema.String },
  // @ts-expect-error a mode is entered by its literal name, not a pattern that may name none
  methods: { go: ({ enter }) => [enter(pat, 1)] } })
// 2 enter by a union of names whose arguments differ, with an argument fitting only one
export const e2 = () => Actor.implement(P)({ modes: { n: Schema.Number, s: Schema.String },
  // @ts-expect-error entered by a union of names, the argument fits every one of them (1 is no string)
  methods: { go: ({ argument, enter }) => [enter(argument ? "n" : "s", 1)] } })
// 3 modes keyed by a pattern
declare const pm: Record<`m${string}`, typeof Schema.Number>
// @ts-expect-error modes keyed by a pattern hold modes no check can see (decision 313)
export const e3 = () => Actor.implement(P)({ modes: pm, methods: { go: () => [] } })
// 4 calls keyed by a pattern
declare const pc: Record<`c${string}`, ReturnType<typeof Call.one<typeof F>>>
// @ts-expect-error calls keyed by a pattern hold calls no check can see (decision 313)
export const e4 = () => Actor.implement(P)({ calls: pc, methods: { go: () => [] } })
// 5 request by a pattern-typed call name
declare const cn: `c${string}`
// @ts-expect-error a request names a call by its literal name
export const e5 = () => Actor.implement(P)({ calls: { c1: Call.one(F), c2: Call.one(F) }, methods: { go: ({ request }) => [request[cn]!(1)] } })
// 6 request by a union of call names whose arguments differ
const G = Fn.define("pp.g", { argument: Schema.String, result: Schema.Number })
// @ts-expect-error by a union of call names, the argument fits every one of them
export const e6 = () => Actor.implement(P)({ calls: { f: Call.one(F), g: Call.one(G) }, methods: { go: ({ argument, request }) => [request[argument ? "f" : "g"](1)] } })
// 7 trigger by a union of call names whose arguments differ
// @ts-expect-error a trigger, as a request: the argument fits every call the union may name
export const e7 = () => Actor.implement(P)({ calls: { f: Call.one(F), g: Call.one(G) }, methods: { go: ({ argument, trigger }) => [trigger[argument ? "f" : "g"](1)] } })
// 8 enter a Mode.make whose argument is a number with a string
// @ts-expect-error a mode's argument is its own
export const e8 = () => Actor.implement(P)({ modes: { m: Mode.make({ argument: Schema.Number, on: {} }) }, methods: { go: ({ enter }) => [enter("m", "x")] } })

// The `to` of a call to a method names that method's actor type: not an id typed by a pattern, another type's, or an
// untyped one (the hazard adversarial pass 14 guarded when requests were routed by id), for requests and triggers alike.
const AX = Actor.define("a14x.x", { methods: { get: { result: Schema.Number } } })
const AY = Actor.define("a14x.y", { methods: { get: { result: Schema.String } } })
const Q = Actor.define("q.p", { methods: { go: {} } })
declare const pid: Actor.Id<`a14x.${string}`>
declare const yid: Actor.Id<"a14x.y", typeof AY>
declare const sid: Actor.Id<string>
// @ts-expect-error an id typed by a pattern may name another actor type
export const q1 = () => Actor.implement(Q)({ calls: { get: Call.one(AX.methods.get) }, methods: { go: ({ request }) => [request.get(undefined, pid)] } })
// @ts-expect-error another actor type's id
export const q2 = () => Actor.implement(Q)({ calls: { get: Call.one(AX.methods.get) }, methods: { go: ({ request }) => [request.get(undefined, yid)] } })
// @ts-expect-error an untyped id
export const q3 = () => Actor.implement(Q)({ calls: { get: Call.one(AX.methods.get) }, methods: { go: ({ request }) => [request.get(undefined, sid)] } })
export const q4 = () => Actor.implement(Q)({ calls: { get: Call.one(AX.methods.get) }, methods: { go: ({ trigger }) => [
  // @ts-expect-error by pattern
  trigger.get(undefined, pid),
  // @ts-expect-error another type
  trigger.get(undefined, yid),
  // @ts-expect-error untyped
  trigger.get(undefined, sid)] } })
declare const br: Record<string & {}, typeof Schema.Number>
// @ts-expect-error modes keyed by `string & {}` hold modes no check can see (decision 313)
export const q5 = () => Actor.implement(Q)({ modes: br, methods: { go: () => [] } })

// A call that may be linked (calls typed as a union of records, `g` linked in one) is neither requested nor triggered:
// a linked call opens with me, and my end is its (the hazard adversarial pass 55 guarded for routed requests).
const R = Fn.define("r.g", { argument: { s: Schema.String }, result: Schema.Number })
declare const linkedOrNot: boolean
const kids = linkedOrNot ? { g: Call.linked(R) } : { g: Call.one(R) }
export const r1 = () => Actor.implement(Q)({ calls: kids, startWith: { g: () => ({ s: "x" }) },
  // @ts-expect-error g may be linked
  methods: { go: ({ request }) => [request.g({ s: "x" })] } })
export const r2 = () => Actor.implement(Q)({ calls: kids, startWith: { g: () => ({ s: "x" }) },
  // @ts-expect-error g may be linked
  methods: { go: ({ trigger }) => [trigger.g({ s: "x" })] } })
export const r3 = () => Actor.implement(Q)({ calls: { g: Call.linked(R) }, startWith: { g: () => ({ s: "x" }) },
  // @ts-expect-error a linked call is not requested
  methods: { go: ({ request }) => [request.g({ s: "x" })] } })

// A method of an actor whose name is typed by a pattern (`a14z.${string}`) names a family of actor types: an untyped
// id of another type in it (a14z.y) fitted `to`, and the request went to that type with this one's method, decoded as
// this one's result (the audit of decision 380; refused since decision 384). An id carrying the definition, or any id
// for a literal name, is taken.
const ZP = Actor.define("a14z.x" as `a14z.${string}`, { methods: { get: { result: Schema.Number } } })
const ZX = Actor.define("a14z.x", { methods: { get: { result: Schema.Number } } })
const ZY = Actor.define("a14z.y", { methods: { get: { result: Schema.String } } })
export const patternTo = (y: Actor.Id<"a14z.y">) => Actor.implement(Q)({ calls: { get: Call.one(ZP.methods.get) },
  // @ts-expect-error the actor name is a pattern and the id carries no definition: it may name another actor type
  methods: { go: ({ request }) => [request.get(undefined, y)] } })
export const patternToTrigger = (y: Actor.Id<"a14z.y">) => Actor.implement(Q)({ calls: { get: Call.one(ZP.methods.get) },
  // @ts-expect-error the same for a trigger
  methods: { go: ({ trigger }) => [trigger.get(undefined, y)] } })
export const patternToOtherDefinition = () => Actor.implement(Q)({ calls: { get: Call.one(ZP.methods.get) },
  // @ts-expect-error an id carrying another actor's definition, whose get answers a string
  methods: { go: ({ request }) => [request.get(undefined, Actor.idFor(ZY)())] } })
export const patternToOwnDefinition = (id: Actor.Id<`a14z.${string}`, typeof ZP>) => Actor.implement(Q)({ calls: { get: Call.one(ZP.methods.get) },
  methods: { go: ({ request }) => [request.get(undefined, id)] } })   // (the id carries ZP's definition: accepted)
export const literalTo = (x: Actor.Id<"a14z.x">) => Actor.implement(Q)({ calls: { get: Call.one(ZX.methods.get) },
  methods: { go: ({ request }) => [request.get(undefined, x)] } })   // (a literal name: accepted, untyped id too)

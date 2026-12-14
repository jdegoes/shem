/**
 * Property suite: what a node may do with each shape of slot. Generated TypeScript programs over Shem's API, in the
 * style of `types-requirements.ts`: the compiler is the type oracle, a run on `TestRuntime` (and `Actor.permissions`)
 * the run-time oracle. Pass 110 found the class: a function declared only in a linked slot, a modes case or one member
 * of a slot typed as a union could not be triggered (nor a method only an optional or linked slot declares, through an
 * id typed without its definition); since decision 380 a trigger names its call, as a request does, so it takes the calls
 * a request takes (a linked call, a mode, an optional call or a member of a call typed as a union is none). Passes 110–120 found holes in the per-key checks of pattern keys; decision 313
 * ends that class by refusing every key that is not a string literal. Four properties, each over declared shapes
 * (`shapes.ts`, decision 289: every shape, not random samples):
 *
 * - `requests`: where the target is declared at the actor (`Call.one`, `Call.many`, `Call.linked`, an optional call, a
 *   mode that is a call (its `modes` table), a member of a call typed as a union, a union slot
 *   `c ? one(T) : many(T)`, nowhere) × the target (a function, an actor's method) × the request (`request.<call>`,
 *   `trigger.<call>`, `request.<call>` and `trigger.<call>` to an id typed without its definition, `request.<call>`
 *   with a key, `enter` by the mode's name) × a `host` given or not the target's Layer.
 *   The oracle is the guide's rule, checked against the run time: `request.<call>` takes a call surely there and of
 *   one target (`one`, `many`, a union slot of one target), with a key only a `many`; since decision 380
 *   `trigger.<call>` takes the same calls (a trigger names its call as a request does, so what the types check and
 *   where the run time sends cannot disagree), a method's with its actor's id, typed or bare; `enter` takes a mode;
 *   `host` needs the target's Layer wherever a call or mode declares a function. Every accepted program is built and run on `TestRuntime` both ways the choice can go, and
 *   must run without a defect, its request reaching its target (or, triggered, sent); `Actor.permissions` must list
 *   the function wherever the rule says it is needed.
 * - `literal-only` (decision 313): every form of a calls (or modes) record's keys × every site a record is given at.
 *   The key forms: a literal, a union of literals, two literal records joined by `Object.assign`, `Partial` of a
 *   literal record, a computed constant key (all literal); `` `c${string}` ``, a number index, a number literal,
 *   `` `${number}` ``, `string`, `string & {}`, a literal record joined with a `` `c${string}` `` or a `string`
 *   record, `Readonly` and `Partial` of a pattern record (the second refused by TypeScript's own message: its slots
 *   may be undefined), and a union of a literal record with a pattern record (none literal); and (pass 121) a key
 *   `__proto__`, written as a key (an object literal takes it as the record's prototype: no entry) or computed (an
 *   entry; TypeScript types both alike), each refused by its own message. The sites: `Actor.implement`'s calls,
 *   `Method.implement`'s, `Call.handled`'s, `Mode.make`'s, `Core.caller`'s children, `Core.callee`'s, and a machine's
 *   `modes` table. The rule: tsc refuses exactly the forms that are not literal, with decision 313's message naming
 *   the key; it accepts every literal form, which builds (and, at an actor or a method's machine, runs on
 *   `TestRuntime`, its call made) without a defect.
 * - `provided` (pass 119): a call (or mode) that `uses` a value. The slot (`one`, `many`, a mode, a union slot
 *   `c ? one(R) : many(R)`) × what the node `provides` (nothing, the used value, a value of another type) × where the
 *   calls are given (`Actor.implement`, `Method.implement`) × the key it is used under (`cfg`, or, pass 121,
 *   `__proto__` written as a key, which an object literal takes as the record's prototype: refused by its own
 *   message, whatever is provided). The rule (the guide, Checked at compile time: "a `uses` that the call's
 *   ancestors do not provide"): without `provides`, or with a value of another type, tsc refuses it; with the used
 *   value it is accepted, and on `TestRuntime` the call, started, reads that value from its `provided`, without a
 *   defect.
 * - `responses` (pass 120): an `on.response` handler for a call or a mode. The slot (a mode written as a Schema, a
 *   mode node beside a Schema mode, a mode node, `one`, `many`) × where it is given (`Actor.implement`,
 *   `Method.implement`, `Call.handled`, `Mode.make`). The rule (decision 263: a mode written as a Schema only holds
 *   data and never ends, so a response for it is not offered, and refused when built): tsc refuses it; every other
 *   response is accepted, and builds (and, at an actor or a method's machine, runs on `TestRuntime`) without a
 *   defect.
 *
 * Environment: as `types-requirements.ts` (`SHEM_SOURCE`, `SHEM_PROPERTY_SCRATCH`, `SHEM_PROPERTY_DEBUG`).
 */
import { Effect } from "effect"
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Coverage, combinations, dimension, fastMode } from "./shapes.js"
import type { Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const here = dirname(fileURLToPath(import.meta.url))
const source = process.env.SHEM_SOURCE ?? resolve(here, "../../..")
const code = resolve(source, "..")
const tsc = join(source, "node_modules/.bin/tsc")
const shemUrl = pathToFileURL(resolve(here, "../../src/shem/index.js")).href
const coreUrl = pathToFileURL(resolve(here, "../../src/shem/core.js")).href
const effectUrl = import.meta.resolve("effect")
const debug = process.env.SHEM_PROPERTY_DEBUG !== undefined

let failures = 0
const ok = (name: string) => console.log(`ok - ${name}`)
const notOk = (name: string, detail: string) => { failures++; console.log(`not ok - ${name}\n  ${detail.split("\n").join("\n  ")}`) }

// ---------------------------------------------------------------- the dimensions

const declared = dimension("declared", ["one", "many", "linked", "optional", "modes case", "union member", "union slot", "nowhere"] as const)
const target = dimension("target", ["function", "method"] as const)
const request = dimension("request", ["request", "trigger", "request to a bare id", "trigger to a bare id", "request with a key", "enter", "host without its Layer"] as const)
type Declared = typeof declared.shapes[number]; type Target = typeof target.shapes[number]; type Request = typeof request.shapes[number]
// (literal-only, decision 313)
const litForm = dimension("keys", ["a literal", "a union of literals", "two literal records joined", "Partial of a literal record", "a computed constant",
  "`c${string}`", "a number index", "a number literal", "`${number}`", "string", "`string & {}`", "a literal joined with `c${string}`",
  "a literal joined with string", "Readonly of a pattern record", "Partial of a pattern record", "a union of a literal record and a pattern record",
  "`__proto__` written as a key", "`__proto__` computed"] as const)
const litSite = dimension("given at", ["Actor.implement", "Method.implement", "Call.handled", "Mode.make", "Core.caller", "Core.callee", "modes"] as const)
type LitForm = typeof litForm.shapes[number]; type LitSite = typeof litSite.shapes[number]
const LITERAL_FORMS: ReadonlyArray<LitForm> = ["a literal", "a union of literals", "two literal records joined", "Partial of a literal record", "a computed constant"]
// (provided, pass 119)
const providedSlot = dimension("slot", ["one", "many", "modes case", "union slot"] as const)
const providedProvides = dimension("provides", ["nothing", "the used value", "a value of another type"] as const)
const providedSite = dimension("given at", ["Actor.implement", "Method.implement"] as const)
// (pass 121: a `uses` key written `__proto__`, which an object literal takes as the record's prototype)
const providedKey = dimension("used under", ["cfg", "`__proto__` written as a key"] as const)
type ProvidedKey = typeof providedKey.shapes[number]
type ProvidedSlot = typeof providedSlot.shapes[number]
type ProvidedProvides = typeof providedProvides.shapes[number]; type ProvidedSite = typeof providedSite.shapes[number]
// (responses, pass 120)
const doneSlot = dimension("slot", ["a Schema mode", "a Schema mode beside a mode node", "a mode node", "one", "many"] as const)
const doneSite = dimension("given at", ["Actor.implement", "Method.implement", "Call.handled", "Mode.make"] as const)
type DoneSlot = typeof doneSlot.shapes[number]; type DoneSite = typeof doneSite.shapes[number]
/** Decision 313's refusal, as tsc words it: the missing property names the key; for a union of records, tsc may name
 *  the type. */
const NON_LITERAL = /(children: the key|calls: the call|Child\.modes: the case|modes: the (?:key|case|mode)) (.+?) is not a string literal|ChildrenKeys<|LiteralKeysOnly</
/** The refusal of a key `__proto__` (pass 121): an object literal takes it as the record's prototype, while TypeScript
 *  types it as an entry, so it is refused however it is spelled (TypeScript types both spellings alike). */
const PROTO_KEY = /(children: the key|calls: the call|Child\.modes: the case|modes: the (?:key|case|mode)) __proto__ names the record's prototype/
const PROTO_FORMS: ReadonlyArray<LitForm> = ["`__proto__` written as a key", "`__proto__` computed"]
/** The key decision 313's message names, by the form (undefined: any). */
const namedKey = (form: LitForm): string | undefined => ({
  "`c${string}`": "`c${string}`", "a number index": "`number`", "a number literal": "0", "`${number}`": "`${number}`", string: "`string`",
  "`string & {}`": "`string`", "a literal joined with `c${string}`": "`c${string}`", "a literal joined with string": "`string`",
  "Readonly of a pattern record": "`c${string}`", "a union of a literal record and a pattern record": "`c${string}`"
} as Partial<Record<LitForm, string>>)[form]

// ---------------------------------------------------------------- programs

interface Program { readonly key: string; readonly text: string; readonly show: string }
const preamble = [
  `import { Effect, Layer, Schema } from "effect"`,
  `import { Actor, Call, Fn, Method, Mode, ShemProvider, TestRuntime } from "shem-under-test"`,
  `import * as Core from "shem-under-test/core"`,
  `export { Actor, TestRuntime }`,
  `const F = Fn.define("f", { argument: Schema.Number, result: Schema.Number, emits: Schema.Number })`,
  `const G = Fn.define("g", { argument: Schema.Number, result: Schema.Number })`,
  `const K = Fn.define("k", { argument: Schema.String, result: Schema.String, emits: Schema.String })`,
  `const Q = Actor.define("q", { methods: { m: { argument: Schema.Number, result: Schema.Number }, m2: { argument: Schema.Number, result: Schema.Number } } })`,
  `const Self = Actor.define("self", { methods: { go: {} } })`,
  `const Yr = Actor.define("yr", { methods: { s: { argument: Schema.Number, receives: Schema.Number, result: Schema.Number } } })`,
  `const Zr = Actor.define("zr", { methods: { s: { argument: Schema.String, receives: Schema.String, result: Schema.String } } })`,
  `const yr = Actor.implement(Yr)({ methods: { s: Method.implement(Yr.methods.s)({ on: { received: (cx) => [cx.succeed(1)] } }) } })`,
  `const zr = Actor.implement(Zr)({ methods: { s: Method.implement(Zr.methods.s)({ on: { received: (cx) => [cx.succeed("z")] } }) } })`,
  `const gL = Fn.implement(G)((n) => Effect.succeed(n))`,
  `const fL = Fn.implement(F)((n) => Effect.succeed(n) as never)`,
  `const kL = Fn.implement(K)((x) => Effect.succeed(x) as never)`,
  // (the literal-only part's records: each key form, holding at run time the key "c1" ("0" for numbers))
  "const pat = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })",
  "const patS = <S,>(s: S): Record<string, S> => ({ c1: s })",
  "const patSE = <S,>(s: S): Record<string & {}, S> => ({ c1: s })",
  "const patN = <S,>(s: S): Record<number, S> => ({ 0: s })",
  "const patT = <S,>(s: S): Record<`${number}`, S> => ({ 0: s })",
  "const lits = <S,>(s: S): Record<\"c1\" | \"c2\", S> => ({ c1: s, c2: s })",
  "const partialPat = <S,>(s: S): Partial<Record<`c${string}`, S>> => ({ c1: s })",
  "const readonlyPat = <S,>(s: S): Readonly<Record<`c${string}`, S>> => ({ c1: s })",
  "const partialLit = <S,>(s: S): Partial<Record<\"c1\", S>> => ({ c1: s })",
  "const C1 = \"c1\"",
  `const either = <A, B>(a: A, b: B): A | B => [a, b][0]!`,
  "const cfgT: Fn.Token<{ readonly k: number }> = {}",
  "const providedSeen: Array<unknown> = []",
  "const usesR = Call.handled(G, { uses: { cfg: cfgT }, on: { start: ({ provided }) => { providedSeen.push(provided.cfg); return [] } } })",
  "const usesM = Mode.make({ uses: { cfg: cfgT }, on: { start: ({ provided }) => { providedSeen.push(provided.cfg); return [] } } })",
  `export { F, G, K, Self, yr, zr, providedSeen }`,
  `void [gL, fL, kL, pat, patS, patSE, patN, patT, lits, partialPat, partialLit, readonlyPat, C1, either, Core, usesR, usesM]`
]

/** A requests case: where the target is declared, what it is, the request. */
interface Req { readonly row: Row; readonly declared: Declared; readonly target: Target; readonly request: Request }
const T = (t: Target) => t === "function" ? "F" : "Q.methods.m"
const other = (t: Target) => t === "function" ? "G" : "Q.methods.m2"
/** The name a request goes by (`request.<name>`, `enter(<name>)`), and the calls and modes. */
const slotOf = (c: Req): { readonly calls: string; readonly modes: string; readonly key: string; readonly startWith: string } => {
  const t = T(c.target), o = other(c.target)
  const start = c.target === "function" ? "() => 1" : "() => ({ to: Actor.idFor(Q)(), argument: 1 })"
  switch (c.declared) {
    case "one": return { calls: `{ s: Call.one(${t}), g: Call.one(G) }`, modes: "", key: "s", startWith: "" }
    case "many": return { calls: `{ s: Call.many(${t}), g: Call.one(G) }`, modes: "", key: "s", startWith: "" }
    case "linked": return { calls: `{ s: Call.linked(${t}), g: Call.one(G) }`, modes: "", key: "s", startWith: `startWith: { s: ${start} }, ` }
    case "optional": return { calls: `{ ...(c ? { s: Call.one(${t}) } : {}), g: Call.one(G) }`, modes: "", key: "s", startWith: "" }
    // (a mode that is a call: the node's `modes` table, entered by the mode's name)
    case "modes case": return { calls: `{ g: Call.one(G) }`, modes: `modes: { x: ${t} }, `, key: "x", startWith: "" }
    case "union member": return { calls: `{ s: Call.one(c ? ${t} : ${o}), g: Call.one(G) }`, modes: "", key: "s", startWith: "" }
    case "union slot": return { calls: `{ s: c ? Call.one(${t}) : Call.many(${t}), g: Call.one(G) }`, modes: "", key: "s", startWith: "" }
    case "nowhere": return { calls: `{ g: Call.one(G) }`, modes: "", key: "zz", startWith: "" }
  }
}
/** A call `request` starts: one call surely there and of one target (a union slot of one target is one call). */
const callable = (d: Declared) => ["one", "many", "union slot"].includes(d)
/** The guide's rule: whether tsc should accept the case (undefined: no such program, a bare id of a function). */
const reqRule = (c: Req): boolean | undefined => {
  switch (c.request) {
    case "request": return callable(c.declared)
    // (decision 380: a trigger names its call as a request does, the same calls, so the actor's requirements are known
    // and the run time sends what the call holds)
    case "trigger": return callable(c.declared)
    case "request to a bare id": return c.target === "function" ? undefined : callable(c.declared)
    // (through an id typed without its definition: the call names the method, the id only its actor)
    case "trigger to a bare id": return c.target === "function" ? undefined : callable(c.declared)
    // (a key names one of a `Call.many`'s calls)
    case "request with a key": return c.declared === "many"
    case "enter": return c.declared === "modes case"
    case "host without its Layer": return c.target === "method" || c.declared === "nowhere"
  }
}
const reqProgram = (c: Req, i: number): Program => {
  const s = slotOf(c)
  const id = c.target === "method" ? ", Actor.idFor(Q)()" : ""
  const op = {
    "request": `cx.request.${s.key}(1${id})`,
    "trigger": `cx.trigger.${s.key}(1${id})`,
    "request to a bare id": `cx.request.${s.key}(1, bare)`,
    "trigger to a bare id": `cx.trigger.${s.key}(1, bare)`,
    "request with a key": `cx.request.${s.key}(1${id}, { key: "k1" })`,
    "enter": `cx.enter("${s.key}", 1${id})`,
    "host without its Layer": ""
  }[c.request]
  const key = `r${i}`
  const lines = [
    `export const ${key} = (c: boolean) => {`,
    `  const bare = Actor.idFor(Q)() as Actor.Id<"q">`,
    `  void bare`,
    `  const calls: Array<string> = []`,
    `  const self = Actor.implement(Self)({ calls: ${s.calls}, ${s.modes}${s.startWith}on: { start: (cx) => [${op}] }, methods: { go: () => [] } })`,
    `  const q = Actor.implement(Q)({ methods: { m: (cx) => { calls.push("m"); return [cx.succeed(1)] }, m2: (cx) => [cx.succeed(2)] } })`,
    c.request === "host without its Layer"
      ? `  const check = () => { const l: Layer.Layer<Actor.AvailableOf<typeof Self>, never, ShemProvider.ShemProvider> = ShemProvider.host(self).pipe(Layer.provide(Layer.mergeAll(gL, kL))); return l }`
      : `  const check = () => {}`,
    `  return { self, q, calls, check }`,
    `}`
  ]
  return { key, text: lines.join("\n"), show: `requests: declared ${c.declared}, ${c.target}, ${c.request}` }
}

/** A literal-only case (decision 313): a key form at a site. */
interface LitCase { readonly row: Row; readonly form: LitForm; readonly site: LitSite }
const litProgram = (c: LitCase, i: number): Program => {
  const cases = c.site === "modes"
  const slot = cases ? "Schema.Number" : "Call.one(G)"
  const children = {
    "a literal": `{ c1: ${slot} }`,
    "a union of literals": `lits(${slot})`,
    "two literal records joined": `Object.assign({ c1: ${slot} }, { c2: ${slot} })`,
    "Partial of a literal record": `partialLit(${slot})`,
    "a computed constant": `{ [C1]: ${slot} }`,
    "`c${string}`": `pat(${slot})`,
    "a number index": `patN(${slot})`,
    "a number literal": `{ 0: ${slot} }`,
    "`${number}`": `patT(${slot})`,
    string: `patS(${slot})`,
    "`string & {}`": `patSE(${slot})`,
    "a literal joined with `c${string}`": `Object.assign({ k: ${slot} }, pat(${slot}))`,
    "a literal joined with string": `Object.assign({ k: ${slot} }, patS(${slot}))`,
    "Readonly of a pattern record": `readonlyPat(${slot})`,
    "Partial of a pattern record": `partialPat(${slot})`,
    "a union of a literal record and a pattern record": `either({ c1: ${slot} }, pat(${slot}))`,
    "`__proto__` written as a key": `{ __proto__: ${slot}, c1: ${slot} }`,
    "`__proto__` computed": `{ ["__proto__"]: ${slot}, c1: ${slot} }`
  }[c.form]
  // (the literal call requested by its name where it is surely there; the actor's `go` succeeds)
  // (only in a literal record: a refused record's handlers are not checked, and an error there would hide the refusal)
  const sure = c.form !== "Partial of a literal record" && LITERAL_FORMS.includes(c.form)
  const call = sure && !cases ? `cx.request.c1(1), ` : ""
  const node = {
    "Actor.implement": `Actor.implement(Self)({ calls: ${children}, methods: { go: (cx) => [${call}cx.succeed()] } })`,
    // (an invocation ends when its call does: ending it at once would remove the call before it is made)
    "Method.implement": `Actor.implement(Self)({ methods: { go: Method.implement(Self.methods.go)({ calls: ${children}, on: ${call === "" ? "{ start: (cx) => [cx.succeed()] }" : "{ start: (cx) => [cx.request.c1(1)], response: { c1: (cx) => [cx.succeed()] } }"} }) } })`,
    "Call.handled": `Call.handled(F, { calls: ${children} })`,
    "Mode.make": `Mode.make({ calls: ${children} })`,
    "Core.caller": `Core.caller(F, { children: ${children} })`,
    "Core.callee": `Core.callee(Self.methods.go, { children: ${children} })`,
    "modes": `Actor.implement(Self)({ modes: ${children}, methods: { go: (cx) => [cx.succeed()] } })`
  }[c.site]
  const name = `l${i}`
  const lines = [`export const ${name} = () => {`, `  const self = ${node}`, `  return { self }`, `}`]
  return { key: name, text: lines.join("\n"), show: `literal-only: ${cases ? "modes" : "calls"} keyed by ${c.form}, at ${c.site}` }
}

/** A provided case (pass 119): a call (or mode) that uses a value, under a key form, and what its node provides. */
interface ProvidedCase { readonly row: Row; readonly slot: ProvidedSlot; readonly provides: ProvidedProvides; readonly site: ProvidedSite; readonly key: ProvidedKey }
const providedProgram = (c: ProvidedCase, i: number): Program => {
  // (the `__proto__` calls inline, so their refusal is the program's)
  const [r, m, k] = c.key === "cfg" ? ["usesR", "usesM", "cfg"]
    : ["Call.handled(G, { uses: { __proto__: cfgT }, on: { start: ({ provided }) => { providedSeen.push(provided.__proto__); return [] } } })",
      "Mode.make({ uses: { __proto__: cfgT }, on: { start: ({ provided }) => { providedSeen.push(provided.__proto__); return [] } } })", "__proto__"]
  const record = c.slot === "modes case" ? `modes: { a: ${m} }`
    : `calls: { c1: ${{ one: `Call.one(${r})`, many: `Call.many(${r})`, "union slot": `either(Call.one(${r}), Call.many(${r}))` }[c.slot]} }`
  const start = c.slot === "modes case" ? `enter("a")` : `request.c1(1)`
  const provides = { nothing: "", "the used value": `, provides: () => ({ ${k}: { k: 1 } })`, "a value of another type": `, provides: () => ({ ${k}: { k: "1" } })` }[c.provides]
  const node = c.site === "Actor.implement"
    ? `Actor.implement(Self)({ ${record}${provides}, methods: { go: (cx) => [cx.${start}, cx.succeed()] } })`
    : `Actor.implement(Self)({ methods: { go: Method.implement(Self.methods.go)({ ${record}${provides}, on: { start: (cx) => [cx.${start}] } }) } })`
  const name = `u${i}`
  const lines = [`export const ${name} = () => {`, `  const self = ${node}`, `  return { self }`, `}`]
  return { key: name, text: lines.join("\n"), show: `provided: a call using a value under ${c.key}, in a ${c.slot} slot, provides ${c.provides}, at ${c.site}` }
}

/** A responses case (pass 120): a `response` handler for a call or a mode. */
interface DoneCase { readonly row: Row; readonly slot: DoneSlot; readonly site: DoneSite }
const doneProgram = (c: DoneCase, i: number): Program => {
  // (the record, and the name the response handler is for: a mode's own, or the call's)
  const [record, name_] = {
    "a Schema mode": ["modes: { a: Schema.Number, b: Schema.String }", "a"],
    "a Schema mode beside a mode node": ["modes: { a: Schema.Number, b: Mode.make({}) }", "b"],
    "a mode node": ["modes: { b: Mode.make({}) }", "b"],
    one: ["calls: { c1: Call.one(G) }", "c1"], many: ["calls: { c1: Call.many(G) }", "c1"]
  }[c.slot]
  const done = `response: { ${name_}: () => [] }`
  const node = {
    "Actor.implement": `Actor.implement(Self)({ ${record}, methods: { go: (cx) => [cx.succeed()] }, on: { ${done} } })`,
    "Method.implement": `Actor.implement(Self)({ methods: { go: Method.implement(Self.methods.go)({ ${record}, on: { start: (cx) => [cx.succeed()], ${done} } }) } })`,
    "Call.handled": `Call.handled(G, { ${record}, on: { ${done} } })`,
    "Mode.make": `Mode.make({ ${record}, on: { ${done} } })`
  }[c.site]
  const name = `d${i}`
  const lines = [`export const ${name} = () => {`, `  const self = ${node}`, `  return { self }`, `}`]
  return { key: name, text: lines.join("\n"), show: `responses: a response handler for ${c.slot}, at ${c.site}` }
}

// ---------------------------------------------------------------- compiling (as types-requirements.ts)

const scratch = () => process.env.SHEM_PROPERTY_SCRATCH
  ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), tempDir(join(process.env.SHEM_PROPERTY_SCRATCH, "types-slots-")))
  : tempDir(join(tmpdir(), "shem-types-slots-"))
/** Compile the programs in one file: each program's errors, by its line (from its first). */
const compile = (dir: string, programs: ReadonlyArray<Program>): Promise<{ readonly errors: ReadonlyArray<ReadonlyArray<{ readonly line: number; readonly text: string }>>; readonly modules: Record<string, any> }> => {
  const lines = [...preamble]
  const at: Array<readonly [number, number]> = []
  for (const p of programs) {
    lines.push(`// ${p.show}`)
    const from = lines.length + 1
    lines.push(...p.text.split("\n"))
    at.push([from, lines.length])
  }
  const shemSrc = join(source, "src/shem")
  const effect = join(source, "node_modules/effect/dist")
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, noEmit: true,
      types: ["node"], typeRoots: [join(source, "node_modules/@types")],
      paths: {
        "shem-under-test": [join(shemSrc, "index.ts")], "shem-under-test/core": [join(shemSrc, "core.ts")], "shem/internal/*": [join(shemSrc, "internal/*.ts")],
        effect: [join(effect, "index.d.ts")], "effect/*": [join(effect, "*/index.d.ts"), join(effect, "*.d.ts")]
      }
    },
    files: ["programs.ts"]
  }, null, 2))
  writeFileSync(join(dir, "programs.ts"), lines.join("\n") + "\n")
  writeFileSync(join(dir, "programs.run.ts"), lines.join("\n").replace(`"shem-under-test"`, JSON.stringify(shemUrl)).replace(`"shem-under-test/core"`, JSON.stringify(coreUrl)).replace(`from "effect"`, `from ${JSON.stringify(effectUrl)}`) + "\n")
  return new Promise((done, failed) => {
    const child = spawn(tsc, ["-p", ".", "--pretty", "false"], { cwd: dir })
    let out = ""
    child.stdout.on("data", (d) => { out += d })
    child.stderr.on("data", (d) => { out += d })
    child.on("error", failed)
    child.on("close", async (status) => {
      const errors = at.map(() => [] as Array<{ line: number; text: string }>)
      const stray: Array<string> = []
      // (with its indented continuation lines: decision 313's refusal names the key there)
      for (const m of out.matchAll(/^([^\n(]+)\((\d+),\d+\): error (TS\d+: [^\n]*(?:\n [^\n]*)*)/gm)) {
        const line = Number(m[2])
        const i = m[1]!.endsWith("programs.ts") ? at.findIndex(([a, b]) => line >= a && line <= b) : -1
        if (i < 0) stray.push(m[0]); else errors[i]!.push({ line: line - at[i]![0] + 1, text: m[3]! })
      }
      if (stray.length > 0 || (status !== 0 && errors.every((e) => e.length === 0))) return failed(new Error(`the type oracle's file has errors outside its programs (in ${dir}):\n${(stray.length > 0 ? stray : [out.slice(0, 2000)]).slice(0, 10).join("\n")}`))
      done({ errors, modules: await import(pathToFileURL(join(dir, "programs.run.ts")).href) })
    })
  })
}

// ---------------------------------------------------------------- the run-time oracle

/** Build and run a requests case both ways `c` can go: a defect, or whether its request reached its target. */
const runReq = (mod: Record<string, any>, key: string, c: Req): { readonly defect?: string; readonly reached: boolean; readonly permits: boolean } => {
  let reached = false, permits = false
  for (const choice of [true, false]) {
    let built: any
    try { built = mod[key](choice) } catch (e) { return { defect: `the build threw: ${String(e).slice(0, 200)}`, reached, permits } }
    if (mod.Actor.permissions(built.self).functions.includes("f")) permits = true
    const rt = new mod.TestRuntime().register(built.self).register(built.q)
    let fCalls = 0
    rt.provide(mod.F, (n: number) => { fCalls++; return { ok: true, result: n } })
    rt.provide(mod.G, (n: number) => ({ ok: true, result: n })).provide(mod.K, (s: string) => ({ ok: true, result: s }))
    try { rt.invoke({ actor: "self", key: "arg:" }, mod.Self.methods.go, undefined); rt.run() } catch (e) { return { defect: `the run threw: ${String(e).slice(0, 200)}`, reached, permits } }
    if (rt.defects.length > 0) return { defect: rt.defects.join("; ").slice(0, 300), reached, permits }
    // (a linked child, or the one the case started, may have reached the target before the request: counted beyond it)
    const before = c.declared === "linked" ? 1 : 0
    if ((c.target === "function" ? fCalls : built.calls.length) > before) reached = true
  }
  return { reached, permits }
}
/** Build a case, and run its `go` where it is an actor (`calls`: how many times `g` must be called): a defect. */
const runBuilt = (mod: Record<string, any>, key: string, site: string, calls?: number): string | undefined => {
  let built: any
  try { built = mod[key]() } catch (e) { return `the build threw: ${String(e).slice(0, 200)}` }
  if (site !== "Actor.implement" && site !== "Method.implement" && site !== "modes") return undefined
  let gCalls = 0
  const rt = new mod.TestRuntime().register(built.self).register(mod.yr).register(mod.zr).provide(mod.G, (n: number) => { gCalls++; return { ok: true, result: n } })
  try { rt.invoke({ actor: "self", key: "arg:" }, mod.Self.methods.go, undefined); rt.run() } catch (e) { return `the run threw: ${String(e).slice(0, 200)}` }
  if (rt.defects.length > 0) return rt.defects.join("; ").slice(0, 300)
  return calls !== undefined && gCalls !== calls ? `g was called ${gCalls} times, not ${calls}` : undefined
}

/** Build a provided case and run its `go`: a defect, or what the child read from its `provided`. */
const runProvided = (mod: Record<string, any>, key: string): { readonly defect?: string; readonly seen: ReadonlyArray<unknown> } => {
  mod.providedSeen.length = 0
  let built: any
  try { built = mod[key]() } catch (e) { return { defect: `the build threw: ${String(e).slice(0, 200)}`, seen: [] } }
  const rt = new mod.TestRuntime().register(built.self).provide(mod.G, (n: number) => ({ ok: true, result: n }))
  try { rt.invoke({ actor: "self", key: "arg:" }, mod.Self.methods.go, undefined); rt.run() } catch (e) { return { defect: `the run threw: ${String(e).slice(0, 200)}`, seen: [] } }
  return rt.defects.length > 0 ? { defect: rt.defects.join("; ").slice(0, 300), seen: [] } : { seen: [...mod.providedSeen] }
}

// ---------------------------------------------------------------- the suite

const program = Effect.gen(function* () {
  const started = Date.now()
  const dir = scratch()
  const reqCoverage = new Coverage("types-slots/requests", [declared, target, request])
  const reqs: Array<Req> = []
  for (const row of combinations([declared, target, request], 1000)) {
    // (an id typed without its definition names an actor: a row pairing it with a function is made of the method)
    const rq = row["request"] as Request
    const t: Target = rq === "request to a bare id" || rq === "trigger to a bare id" ? "method" : row["target"] as Target
    const c: Req = { row: { ...row, target: t }, declared: row["declared"] as Declared, target: t, request: rq }
    reqs.push(c); reqCoverage.saw(c.row)
  }
  const litDims = [litForm, litSite]
  const litCoverage = new Coverage("types-slots/literal-only", litDims)
  const lits: Array<LitCase> = []
  // (every combination: 126 rows)
  for (const row of combinations(litDims, 200)) {
    lits.push({ row, form: row["keys"] as LitForm, site: row["given at"] as LitSite })
    litCoverage.saw(row)
  }
  const providedDims = [providedSlot, providedProvides, providedSite, providedKey]
  const providedCoverage = new Coverage("types-slots/provided", providedDims)
  const providedCases: Array<ProvidedCase> = []
  // (every combination: 48 rows)
  for (const row of combinations(providedDims, 200)) {
    providedCases.push({ row, slot: row["slot"] as ProvidedSlot, provides: row["provides"] as ProvidedProvides, site: row["given at"] as ProvidedSite, key: row["used under"] as ProvidedKey })
    providedCoverage.saw(row)
  }
  const doneDims = [doneSlot, doneSite]
  const doneCoverage = new Coverage("types-slots/responses", doneDims)
  const dones: Array<DoneCase> = []
  // (every combination: 20 rows)
  for (const row of combinations(doneDims, 200)) {
    dones.push({ row, slot: row["slot"] as DoneSlot, site: row["given at"] as DoneSite })
    doneCoverage.saw(row)
  }
  const programs = [...reqs.map(reqProgram), ...lits.map(litProgram), ...providedCases.map(providedProgram), ...dones.map(doneProgram)]
  const compiled = yield* Effect.promise(() => compile(dir, programs))
  // (the requests' module exports the definitions too, for the runs)
  const mod = compiled.modules
  const groups = new Map<string, Array<string>>()
  const add = (g: string, line: string) => groups.set(g, [...(groups.get(g) ?? []), line])
  const tally = { agree: 0, hole: 0, "over-refusal": 0, "run time": 0 }
  reqs.forEach((c, i) => {
    const errors = compiled.errors[i]!
    const accepted = errors.length === 0
    const rule = reqRule(c)!
    const p = programs[i]!
    if (debug) console.error(`# ${p.show}: tsc ${accepted ? "accepted" : errors[0]!.text}; rule ${rule}`)
    if (accepted !== rule) { tally[accepted ? "hole" : "over-refusal"]++; add(`${accepted ? "hole" : "over-refusal"}: ${c.request}`, `${p.show}; tsc: ${accepted ? "accepted" : errors[0]!.text.slice(0, 300)}`); return }
    tally.agree++
    // (the run-time oracle: what tsc and the rule accept runs without a defect, its request reaching its target; and
    // a function declared anywhere is a requirement, as the host's types say)
    const run = runReq(mod, p.key, c)
    if (c.request === "host without its Layer") {
      if (run.permits !== !rule) { tally["run time"]++; add("the run time's permissions are not the types' requirements", `${p.show}; Actor.permissions ${run.permits ? "lists" : "does not list"} f`) }
      return
    }
    if (!accepted || c.request === "enter") return
    if (run.defect !== undefined) { tally["run time"]++; add(`accepted, but the run time refuses it: ${c.request}`, `${p.show}: ${run.defect}`); return }
    const awaited = c.request === "request" || c.request === "request to a bare id" || c.request === "request with a key"
    if (awaited && !run.reached && c.declared !== "optional" && c.declared !== "union member") { tally["run time"]++; add(`accepted, but the request reached nothing: ${c.request}`, p.show) }
  })
  lits.forEach((c, j) => {
    const i = reqs.length + j
    const errors = compiled.errors[i]!
    const p = programs[i]!
    const accepted = errors.length === 0
    const literal = LITERAL_FORMS.includes(c.form)
    if (debug) console.error(`# ${p.show}: tsc ${accepted ? "accepted" : errors[0]!.text}`)
    if (PROTO_FORMS.includes(c.form)) {
      // (pass 121: refused by its own message; written as a key, the record would hold no such child at run time)
      if (errors.some((e) => PROTO_KEY.test(e.text))) { tally.agree++; return }
      tally[accepted ? "hole" : "over-refusal"]++
      add(accepted ? "hole: a key __proto__ accepted" : "refused, but not by the __proto__ message", `${p.show}; tsc: ${accepted ? "accepted" : errors.map((e) => e.text).join(" | ").slice(0, 300)}`)
      return
    }
    if (!literal) {
      // (decision 313's message, naming the key where tsc words the property)
      const want = namedKey(c.form)
      // (`Partial` of a pattern record is refused before: its slots may be undefined, which no index signature of slots
      // takes, so TypeScript's own message is the refusal)
      const refused = c.form === "Partial of a pattern record" ? !accepted
        : errors.some((e) => { const m = NON_LITERAL.exec(e.text); return m !== null && (m[2] === undefined || want === undefined || e.text.includes(` ${want} is not a string literal`)) })
      if (refused) { tally.agree++; return }
      tally[accepted ? "hole" : "over-refusal"]++
      add(accepted ? "hole: a key that is not a string literal accepted" : "refused, but not by decision 313's message naming the key", `${p.show}; tsc: ${accepted ? "accepted" : errors.map((e) => e.text).join(" | ").slice(0, 300)}`)
      return
    }
    if (!accepted) { tally["over-refusal"]++; add("over-refusal: literal keys", `${p.show}; tsc: ${errors[0]!.text.slice(0, 300)}`); return }
    // (the run-time oracle: built, and at an actor or an invocation run, its literal child called once)
    const calls = c.site === "modes" || c.form === "Partial of a literal record" ? 0 : 1
    const defect = runBuilt(mod, p.key, c.site, calls)
    if (defect !== undefined) { tally["run time"]++; add("accepted, but the run time refuses it: literal keys", `${p.show}: ${defect}`); return }
    tally.agree++
  })
  providedCases.forEach((c, j) => {
    const i = reqs.length + lits.length + j
    const errors = compiled.errors[i]!
    const p = programs[i]!
    const accepted = errors.length === 0
    if (debug) console.error(`# ${p.show}: tsc ${accepted ? "accepted" : errors[0]!.text}`)
    // (pass 121: a `uses` key `__proto__` is refused by its own message, whatever is provided: the child would use
    // nothing, and read its `provided`'s prototype)
    if (c.key !== "cfg") {
      if (errors.some((e) => e.text.includes("uses: the key __proto__ names the record's prototype"))) { tally.agree++; return }
      tally[accepted ? "hole" : "over-refusal"]++
      add(accepted ? "hole: a uses key __proto__ accepted" : "refused, but not by the __proto__ message", `${p.show}; tsc: ${accepted ? "accepted" : errors.map((e) => e.text).join(" | ").slice(0, 300)}`)
      return
    }
    // (a `uses` the child's ancestors do not provide, or provide at another type, is refused: the guide)
    if (c.provides !== "the used value") {
      // (the program differs from the accepted one, with the used value, only there: any refusal is for it)
      if (!accepted) { tally.agree++; return }
      tally.hole++
      add(`hole: a used value ${c.provides === "nothing" ? "not provided" : "provided at another type"} accepted`, `${p.show}; tsc: accepted`)
      return
    }
    if (!accepted) { tally["over-refusal"]++; add("over-refusal: provided", `${p.show}; tsc: ${errors[0]!.text.slice(0, 300)}`); return }
    // (the run-time oracle: the child started and read the value provided, every time a handler ran)
    const run = runProvided(mod, p.key)
    if (run.defect !== undefined) { tally["run time"]++; add("accepted, but the run time refuses it: provided", `${p.show}: ${run.defect}`); return }
    if (run.seen.length === 0 || run.seen.some((v) => JSON.stringify(v) !== JSON.stringify({ k: 1 }))) { tally["run time"]++; add("accepted, but the child did not read the value provided", `${p.show}: read ${JSON.stringify(run.seen.slice(0, 3))}`); return }
    tally.agree++
  })
  dones.forEach((c, j) => {
    const i = reqs.length + lits.length + providedCases.length + j
    const errors = compiled.errors[i]!
    const p = programs[i]!
    const accepted = errors.length === 0
    if (debug) console.error(`# ${p.show}: tsc ${accepted ? "accepted" : errors[0]!.text}`)
    // (decision 263: no response for a mode written as a Schema, which only holds data and never ends; the program
    // differs from an accepted one, another slot's, only there)
    if (c.slot === "a Schema mode") {
      if (!accepted) { tally.agree++; return }
      tally.hole++
      add("hole: a response handler offered for a Schema mode", `${p.show}; tsc: accepted; the run time: ${runBuilt(mod, p.key, c.site) ?? "built and ran"}`)
      return
    }
    if (!accepted) { tally["over-refusal"]++; add("over-refusal: responses", `${p.show}; tsc: ${errors[0]!.text.slice(0, 300)}`); return }
    const defect = runBuilt(mod, p.key, c.site)
    if (defect !== undefined) { tally["run time"]++; add("accepted, but the run time refuses it: responses", `${p.show}: ${defect}`); return }
    tally.agree++
  })
  console.log(`# types-slots: ${programs.length} programs (${reqs.length} requests, ${lits.length} literal-only, ${providedCases.length} provided, ${dones.length} responses); ${tally.agree} agree, ${tally.hole} holes, ${tally["over-refusal"]} over-refusals, ${tally["run time"]} where the run time disagrees`)
  const name = "types-slots: each slot shape takes exactly the requests and triggers the run time takes, calls and modes keyed by string literals only, no call whose used value is not provided, and no response for a mode that never ends"
  if (groups.size === 0) ok(name)
  else notOk(name, [...groups].map(([g, ls]) => `${g} (${ls.length})\n  e.g. ${(debug ? ls : ls.slice(0, 1)).join("\n  e.g. ")}`).join("\n"))
  if (!reqCoverage.report()) failures++
  if (!litCoverage.report()) failures++
  if (!providedCoverage.report()) failures++
  if (!doneCoverage.report()) failures++
  console.log(`# summary: ${programs.length} programs, ${Date.now() - started} ms (in ${dir})`)
})

Effect.runPromise(program).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })

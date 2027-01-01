/**
 * Property suite: a type's modes (ticket 511). Each case is an implementation whose modes the row describes; what
 * `GET /<actor>?modes` serves for it (`modesBody`, the body every router answers) must be the row's description,
 * worked out from the row alone: every mode once, in the order JavaScript gives the `modes` record's keys (integer
 * keys first, ascending, then the rest as written), each with its kind, what a call calls, where its end moves as the
 * machine's `next` declares it, and its own modes, at every depth. The body also survives JSON text unchanged.
 *
 * Shapes (decision 289): every combination of the dimensions (the product): how many modes the actor has (none, one,
 * many: one of each kind); the row's kind (data, a function's call, a method's call, a handled call, a machine); the
 * depth of nesting under a machine or a handled call (0 to 2); the `next` its first ending mode has (none, a mode's
 * name, a record by the result's `_tag`); and the modes' names (plain, integer keys written in descending order, other
 * scripts and punctuation). `npm test` runs it fast (each shape once).
 */
import { Effect, Schema } from "effect"
import { Actor, Call, Fn, Mode } from "../../src/shem/index.js"
import { modesBody, type ModeShape } from "../../src/shem/internal/statics.js"
import type { Failure } from "./common.js"
import { fail, finish, markFailed, show } from "./common.js"
import { combinations, Coverage, dimension, type Row } from "./shapes.js"
import { shapePass } from "./shapes.js"

const KINDS = ["data", "function", "method", "handled", "machine"] as const
type Kind = typeof KINDS[number]
const count = dimension("count", ["none", "one", "many"] as const)
const kind = dimension("kind", KINDS)
const depth = dimension("depth", ["0", "1", "2"] as const)
const next = dimension("next", ["none", "name", "tagged"] as const)
const names = dimension("names", ["plain", "integer", "unicode"] as const)
const dims = [count, kind, depth, next, names]

// ---------------------------------------------------------------- what a mode calls

const Charged = Schema.Union([Schema.TaggedStruct("Paid", {}), Schema.TaggedStruct("Declined", { reason: Schema.String })])
const Quote = Fn.define("quote", { argument: { item: Schema.String }, result: Charged })
const Other = Actor.define("other", { methods: { charge: { argument: { amount: Schema.Number }, result: Charged } } })

/** A mode as the row describes it: its name, kind, `next` (set on its machine's table) and own modes. */
interface Spec { readonly name: string; readonly kind: Kind; readonly next?: string | Readonly<Record<string, string>>; readonly modes: ReadonlyArray<Spec> }

/** The names of a level's modes, `n` of them, in the order they are written. */
const namesOf = (style: string, n: number, level: number): ReadonlyArray<string> => Array.from({ length: n }, (_, i) =>
  style === "plain" ? `m${level}_${i}` : style === "integer" ? String(10 * (level + 1) - i) : ["é", "名前", "a b", "x/y", "\u{1F600}"][i]! + (level === 0 ? "" : `${level}`))

/** A level of modes: its kinds, named, the first ending one's `next` as the row says, and, under each machine or handled
 *  call, a level of its own to the row's depth (data and a machine, whose own level goes one deeper). */
const levelOf = (kinds: ReadonlyArray<Kind>, row: Row, left: number, level: number): ReadonlyArray<Spec> => {
  const ns = namesOf(row["names"]!, kinds.length, level)
  const ending = kinds.findIndex((k) => k !== "data")
  return kinds.map((k, i) => {
    const inner = (k === "machine" || k === "handled") && left > 0 ? levelOf(["data", "machine"], row, left - 1, level + 1) : []
    const rule = i !== ending || row["next"] === "none" ? undefined
      : row["next"] === "name" ? ns[0]! : { Paid: ns[0]!, Declined: ns[ns.length - 1]! }
    return { name: ns[i]!, kind: k, ...(rule === undefined ? {} : { next: rule }), modes: inner }
  })
}
const specOf = (row: Row): ReadonlyArray<Spec> => {
  const k = row["kind"] as Kind
  const kinds: ReadonlyArray<Kind> = row["count"] === "none" ? [] : row["count"] === "one" ? [k] : [k, ...KINDS.filter((x) => x !== k)]
  return levelOf(kinds, row, Number(row["depth"]), 0)
}

// ---------------------------------------------------------------- the implementation a row describes

/** A level's `modes` record and `next` table, as an implementation writes them. */
const written = (level: ReadonlyArray<Spec>): { readonly modes: Record<string, unknown>; readonly next?: Record<string, unknown> } => {
  const modes: Record<string, unknown> = {}
  const table: Record<string, unknown> = {}
  for (const s of level) {
    const inner = written(s.modes)
    const own = s.modes.length === 0 ? {} : { modes: inner.modes, ...(inner.next === undefined ? {} : { next: inner.next }) }
    modes[s.name] = s.kind === "data" ? Schema.Number
      : s.kind === "function" ? Quote
      : s.kind === "method" ? Other.methods.charge
      : s.kind === "handled" ? Call.handled(Quote, own as never)
      : Mode.make({ result: Charged, ...own } as never)
    if (s.next !== undefined) table[s.name] = s.next
  }
  return { modes, ...(Object.keys(table).length === 0 ? {} : { next: table }) }
}
const Probe = Actor.define("probe", { methods: { poke: {} } })
const implementationOf = (level: ReadonlyArray<Spec>) => {
  const w = written(level)
  return Actor.implement(Probe)({ ...(level.length === 0 ? {} : { modes: w.modes }), ...(w.next === undefined ? {} : { next: w.next }), methods: { poke: () => [] } } as never)
}

// ---------------------------------------------------------------- the body the row says

/** Whether a key is an array index, which JavaScript lists first, ascending. */
const isIndex = (k: string) => /^(0|[1-9]\d*)$/.test(k) && Number(k) < 2 ** 32 - 1
const ordered = (level: ReadonlyArray<Spec>): ReadonlyArray<Spec> =>
  [...level.filter((s) => isIndex(s.name)).sort((a, b) => Number(a.name) - Number(b.name)), ...level.filter((s) => !isIndex(s.name))]
const expected = (level: ReadonlyArray<Spec>): ReadonlyArray<ModeShape> => ordered(level).map((s) => ({
  name: s.name,
  kind: s.kind === "data" ? "data" : s.kind === "machine" ? "machine" : "call",
  ...(s.kind === "function" || s.kind === "handled" ? { target: { kind: "function", name: "quote" } } : s.kind === "method" ? { target: { kind: "method", actor: "other", method: "charge" } } : {}),
  ...(s.next === undefined ? {} : { next: s.next }),
  modes: expected(s.modes)
}))

/** What is wrong with a body against the row's modes: the actor, and at every place the same keys and values. */
const agree = (want: ReadonlyArray<ModeShape>, body: unknown): Failure | undefined => {
  const b = body as { actor?: unknown; modes?: unknown }
  if (b.actor !== "probe") return fail(`the body names ${show(b.actor)}`)
  const go = (w: unknown, g: unknown, at: string): string | undefined => {
    if (typeof w !== "object" || w === null || typeof g !== "object" || g === null) return Object.is(w, g) ? undefined : `${at}: ${show(g)}, not ${show(w)}`
    if (Array.isArray(w) !== Array.isArray(g)) return `${at}: an array on one side only`
    const kw = Object.keys(w), kg = Object.keys(g)
    if (JSON.stringify(Array.isArray(w) ? kw : [...kw].sort()) !== JSON.stringify(Array.isArray(g) ? kg : [...kg].sort())) return `${at}: keys ${JSON.stringify(kg)}, not ${JSON.stringify(kw)}`
    for (const k of kw) { const why = go((w as Record<string, unknown>)[k], (g as Record<string, unknown>)[k], `${at}.${k}`); if (why !== undefined) return why }
    return undefined
  }
  const why = go(want, b.modes, "modes")
  return why === undefined ? undefined : fail(why)
}

interface Case { readonly row: Row; readonly spec: ReadonlyArray<Spec> }
const check = (c: Case): Failure | undefined => {
  let impl: ReturnType<typeof implementationOf>
  try { impl = implementationOf(c.spec) } catch (e) { return fail(`the implementation was refused: ${(e as Error).message.split("\n")[0]}`) }
  const body = modesBody(impl as never)
  if (JSON.stringify(JSON.parse(JSON.stringify(body))) !== JSON.stringify(body)) return fail("the body does not survive JSON text")
  return agree(expected(c.spec), body)
}

// ---------------------------------------------------------------- the suite

/** The comparison's own planted mistakes: each must be refused, or the suite proves nothing. */
const mutantsCaught = (): Failure | undefined => {
  const spec = specOf({ count: "many", kind: "machine", depth: "2", next: "tagged", names: "integer" })
  const want = expected(spec)
  const body = modesBody(implementationOf(spec) as never)
  const twins: ReadonlyArray<readonly [string, unknown]> = [
    ["a mode dropped", { ...body, modes: body.modes.slice(1) }],
    ["the order reversed", { ...body, modes: [...body.modes].reverse() }],
    ["a kind changed", { ...body, modes: body.modes.map((m, i) => i === 1 ? { ...m, kind: "data" } : m) }],
    ["a next dropped", { ...body, modes: body.modes.map(({ next: _, ...m }) => m) }],
    ["a nested level dropped", { ...body, modes: body.modes.map((m) => ({ ...m, modes: [] })) }]
  ]
  if (agree(want, body) !== undefined) return fail(`the comparison refuses the body itself: ${agree(want, body)!.reason}`)
  for (const [how, twin] of twins) if (agree(want, twin) === undefined) return fail(`a body with ${how} agrees with the row`)
  return undefined
}

finish(Effect.gen(function* () {
  const coverage = new Coverage("modes: a type's modes as the route serves them", dims)
  yield* shapePass("the mode route serves each implementation's modes as its row describes them: every mode once, in JavaScript's key order, with its kind, target, next and own modes at every depth", coverage,
    combinations(dims, 500), (row): Case => ({ row, spec: specOf(row) }), check, (c) => `${JSON.stringify(c.row)}\n    modes: ${show(c.spec)}`)
  coverage.report()
  const caught = mutantsCaught()
  console.log(caught === undefined ? "ok - the comparison refuses a body with a mode dropped, the order reversed, a kind changed, a next dropped or a nested level dropped" : `not ok - the comparison's mutants: ${caught.reason}`)
  if (caught !== undefined) markFailed()
}) as Effect.Effect<void>)

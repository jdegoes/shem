/**
 * Property suite: a type's static graph (ticket 512). Each case is an implementation whose requests the row describes;
 * what `GET /<actor>?permissions` serves for it (`permissionsBody`, the body every router answers) must be the row's
 * description, worked out from the row alone: each function, called actor type, created actor type and core capability
 * the implementation requests, wherever the request sits, each once, sorted. The body also survives JSON text unchanged.
 *
 * Shapes (decision 289): every combination of the dimensions (the product, 864 rows): how many functions, called types and created types it requests
 * (none, one, many: three of each); whether it sleeps (the core capability `shem.sleep`); where the requests sit (the
 * actor's own `calls`, a method machine's `calls`, a mode's `calls`, the `calls` of a mode inside a mode); whether each
 * is requested once or twice (from a second slot beside the first); and the order they are written in (ascending or
 * descending names). `npm test` runs it fast (each shape once).
 */
import { Effect, Schema } from "effect"
import { Actor, Call, Fn, Method, Mode, Timer } from "../../src/shem/index.js"
import { permissionsBody, type PermissionsBody } from "../../src/shem/internal/statics.js"
import type { Failure } from "./common.js"
import { fail, finish, markFailed, show } from "./common.js"
import { combinations, Coverage, dimension, type Row } from "./shapes.js"
import { shapePass } from "./shapes.js"

const functions = dimension("functions", ["none", "one", "many"] as const)
const calls = dimension("calls", ["none", "one", "many"] as const)
const creates = dimension("creates", ["none", "one", "many"] as const)
const core = dimension("core", ["none", "sleep"] as const)
const place = dimension("place", ["actor", "method", "mode", "deep"] as const)
const repeats = dimension("repeats", ["once", "twice"] as const)
const order = dimension("order", ["ascending", "descending"] as const)
const dims = [functions, calls, creates, core, place, repeats, order]

// ---------------------------------------------------------------- what may be requested

const NAMES = ["b2", "a1", "c3"] as const
const Fns = Object.fromEntries(NAMES.map((n) => [n, Fn.define(`f_${n}`, { argument: { x: Schema.Number }, result: Schema.Number })]))
const Called = Object.fromEntries(NAMES.map((n) => [n, Actor.define(`called_${n}`, { methods: { go: { result: Schema.Number } } })]))
const Made = Object.fromEntries(NAMES.map((n) => [n, Actor.define(`made_${n}`, { make: { id: Schema.String }, methods: {} })]))

const many = (v: string) => v === "none" ? [] : v === "one" ? [NAMES[0]] : [...NAMES]
interface Spec { readonly functions: ReadonlyArray<string>; readonly calls: ReadonlyArray<string>; readonly creates: ReadonlyArray<string>; readonly sleep: boolean; readonly place: string; readonly twice: boolean; readonly descending: boolean }
const specOf = (row: Row): Spec => ({
  functions: many(row["functions"]!), calls: many(row["calls"]!), creates: many(row["creates"]!), sleep: row["core"] === "sleep",
  place: row["place"]!, twice: row["repeats"] === "twice", descending: row["order"] === "descending"
})

// ---------------------------------------------------------------- the implementation a row describes

/** The `calls` record the row's requests make, in its order, each once or twice (a second key beside the first). */
const callsOf = (s: Spec): Record<string, unknown> => {
  const sorted = (xs: ReadonlyArray<string>) => [...xs].sort((a, b) => s.descending ? b.localeCompare(a) : a.localeCompare(b))
  const out: Record<string, unknown> = {}
  const add = (key: string, request: unknown) => { out[key] = Call.one(request as never); if (s.twice) out[`${key}_again`] = Call.one(request as never) }
  for (const n of sorted(s.functions)) add(`fn_${n}`, Fns[n])
  for (const n of sorted(s.calls)) add(`call_${n}`, Called[n]!.methods.go)
  for (const n of sorted(s.creates)) add(`make_${n}`, Actor.create(Made[n]!))
  if (s.sleep) add("nap", Timer.Sleep)
  return out
}
const Probe = Actor.define("probe", { methods: { poke: {} } })
const implementationOf = (s: Spec) => {
  const requests = callsOf(s)
  const none = Object.keys(requests).length === 0
  const poke = s.place === "method" && !none
    ? Method.implement(Probe.methods.poke)({ calls: requests as never, on: { start: ({ succeed }: any) => [succeed()] } } as never)
    : () => []
  const modes = none || (s.place !== "mode" && s.place !== "deep") ? undefined
    : s.place === "mode" ? { busy: Mode.make({ calls: requests } as never), idle: Schema.Number }
    : { outer: Mode.make({ modes: { inner: Mode.make({ calls: requests } as never), rest: Schema.Number } } as never), idle: Schema.Number }
  return Actor.implement(Probe)({
    ...(s.place === "actor" && !none ? { calls: requests } : {}),
    ...(modes === undefined ? {} : { modes }),
    methods: { poke }
  } as never)
}

// ---------------------------------------------------------------- the body the row says

const expected = (s: Spec): PermissionsBody => ({
  actor: "probe",
  functions: s.functions.map((n) => `f_${n}`).sort(),
  calls: s.calls.map((n) => `called_${n}`).sort(),
  creates: s.creates.map((n) => `made_${n}`).sort(),
  core: s.sleep ? ["shem.sleep"] : []
})
const KEYS = ["actor", "functions", "calls", "creates", "core"]
/** What is wrong with a body against the row's graph: exactly its keys, and each the row's, in order. */
const agree = (want: PermissionsBody, body: unknown): Failure | undefined => {
  const b = body as Record<string, unknown>
  const keys = Object.keys(b ?? {}).sort()
  if (JSON.stringify(keys) !== JSON.stringify([...KEYS].sort())) return fail(`keys ${show(keys)}`)
  for (const k of KEYS) if (JSON.stringify(b[k]) !== JSON.stringify((want as unknown as Record<string, unknown>)[k])) return fail(`${k}: ${show(b[k])}, not ${show((want as unknown as Record<string, unknown>)[k])}`)
  return undefined
}

interface Case { readonly row: Row; readonly spec: Spec }
const check = (c: Case): Failure | undefined => {
  let impl: ReturnType<typeof implementationOf>
  try { impl = implementationOf(c.spec) } catch (e) { return fail(`the implementation was refused: ${(e as Error).message.split("\n")[0]}`) }
  const body = permissionsBody(impl as never)
  if (JSON.stringify(JSON.parse(JSON.stringify(body))) !== JSON.stringify(body)) return fail("the body does not survive JSON text")
  return agree(expected(c.spec), body)
}

// ---------------------------------------------------------------- the suite

/** The comparison's own planted mistakes: each must be refused, or the suite proves nothing. */
const mutantsCaught = (): Failure | undefined => {
  const spec = specOf({ functions: "many", calls: "many", creates: "many", core: "sleep", place: "deep", repeats: "twice", order: "descending" })
  const want = expected(spec)
  const body = permissionsBody(implementationOf(spec) as never)
  const twins: ReadonlyArray<readonly [string, unknown]> = [
    ["a function dropped", { ...body, functions: body.functions.slice(1) }],
    ["a called type listed twice", { ...body, calls: [...body.calls, body.calls[0]] }],
    ["the creations unsorted", { ...body, creates: [...body.creates].reverse() }],
    ["the core capability dropped", { ...body, core: [] }],
    ["a creation filed as a call", { ...body, calls: [...body.calls, ...body.creates].sort(), creates: [] }]
  ]
  if (agree(want, body) !== undefined) return fail(`the comparison refuses the body itself: ${agree(want, body)!.reason}`)
  for (const [how, twin] of twins) if (agree(want, twin) === undefined) return fail(`a body with ${how} agrees with the row`)
  return undefined
}

finish(Effect.gen(function* () {
  const coverage = new Coverage("permissions: a type's static graph as the route serves it", dims)
  yield* shapePass("the graph route serves each implementation's requests as its row describes them: each function, called type, created type and core capability once, sorted, wherever it is requested", coverage,
    combinations(dims, 900), (row): Case => ({ row, spec: specOf(row) }), check, (c) => `${JSON.stringify(c.row)}\n    spec: ${show(c.spec)}`)
  coverage.report()
  const caught = mutantsCaught()
  console.log(caught === undefined ? "ok - the comparison refuses a body with a function dropped, a called type twice, the creations unsorted, the core capability dropped or a creation filed as a call" : `not ok - the comparison's mutants: ${caught.reason}`)
  if (caught !== undefined) markFailed()
}) as Effect.Effect<void>)

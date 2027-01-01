/**
 * Property suite: a harness's spend as `inspect` reads it (ticket 513). Each case is a harness's snapshot as stored,
 * which the row describes: its `maxSteps`, the prompts it is serving and how far each has got, and what else it holds.
 * What `spendOf(maxSteps)` reads from it (the `spend` every provider's `GET /<harness>/<key>` carries, through
 * `inspectedOf`) must be the row's description, worked out from the row alone: unit `steps`, limit `maxSteps`, and one
 * entry per prompt invocation the snapshot serves, by its handle, with the steps its state counts (a state that counts none
 * yet, 0). It also survives JSON text unchanged.
 *
 * Shapes (decision 289): every combination of the dimensions (the product, 216 rows): the limit (1, the default 16, or
 * 100); how many prompts run (none, one, three); where each has got (no steps counted yet, one step, at the limit);
 * whether the harness also serves other methods' invocations (none, or a steer and a cancel), which are not prompts;
 * whether prompt states are stored that no invocation serves (none, or one), which are not running; and how the
 * invocations' keys read (plain, or keys an object's own prototype has: `__proto__`, `constructor`). `npm test` runs it
 * fast (each shape once).
 */
import { Effect } from "effect"
import { spendOf } from "../../src/shem/Harness.js"
import type { InspectedSpend } from "../../src/shem/internal/inspect.js"
import type { Failure } from "./common.js"
import { fail, finish, markFailed, show } from "./common.js"
import { combinations, Coverage, dimension, type Row } from "./shapes.js"
import { shapePass } from "./shapes.js"

const limit = dimension("limit", ["1", "16", "100"] as const)
const prompts = dimension("prompts", ["none", "one", "three"] as const)
const progress = dimension("progress", ["uncounted", "one", "at-limit"] as const)
const others = dimension("others", ["none", "steer-cancel"] as const)
const strays = dimension("strays", ["none", "one"] as const)
const keys = dimension("keys", ["plain", "prototype"] as const)
const dims = [limit, prompts, progress, others, strays, keys]

// ---------------------------------------------------------------- the snapshot a row describes

type Incoming = Record<string, { readonly path: ReadonlyArray<string> }>
interface Snapshot { readonly node: { readonly state: unknown; readonly children: Record<string, Record<string, { readonly state: unknown }>> }; readonly incoming: Incoming }
interface Case { readonly row: Row; readonly max: number; readonly snapshot: Snapshot; readonly want: InspectedSpend }

const caseOf = (row: Row): Case => {
  const max = Number(row["limit"])
  const n = row["prompts"] === "none" ? 0 : row["prompts"] === "one" ? 1 : 3
  const proto = row["keys"] === "prototype"
  const keyOf = (i: number) => proto ? ["__proto__", "constructor", "toString"][i]! : `k${i}`
  const handleOf = (i: number) => proto ? ["hasOwnProperty", "__proto__", "valueOf"][i]! : `h${i}`
  const steps = (): number | undefined => row["progress"] === "uncounted" ? undefined : row["progress"] === "one" ? 1 : max
  const incoming: Incoming = Object.create(null)
  const prompt: Record<string, { readonly state: unknown }> = Object.create(null)
  const want: Array<{ handle: string; steps: number }> = []
  for (let i = 0; i < n; i++) {
    const s = steps()
    Object.defineProperty(incoming, handleOf(i), { value: { path: ["prompt", keyOf(i)] }, enumerable: true })
    Object.defineProperty(prompt, keyOf(i), { value: { state: s === undefined ? { phase: "context", transcript: [] } : { steps: s, transcript: [] } }, enumerable: true })
    want.push({ handle: handleOf(i), steps: s ?? 0 })
  }
  if (row["others"] === "steer-cancel") {
    Object.defineProperty(incoming, "hs", { value: { path: ["steer", "s0"] }, enumerable: true })
    Object.defineProperty(incoming, "hc", { value: { path: ["cancel", "c0"] }, enumerable: true })
  }
  // (a stored prompt state no invocation serves: not running, so not listed)
  if (row["strays"] === "one") Object.defineProperty(prompt, "stray", { value: { state: { steps: max } }, enumerable: true })
  const children: Record<string, Record<string, { readonly state: unknown }>> = n === 0 && row["strays"] === "none" ? {} : { prompt }
  if (row["others"] === "steer-cancel") { children["steer"] = { s0: { state: { steps: 7 } } }; children["cancel"] = { c0: { state: null } } }
  return { row, max, snapshot: { node: { state: { prompts: n }, children }, incoming }, want: { unit: "steps", limit: max, prompts: want } }
}

/** What is wrong with a spend against the row's: exactly its keys, its unit and limit, and its prompts as a set. */
const agree = (want: InspectedSpend, got: unknown): Failure | undefined => {
  const g = got as Record<string, unknown>
  if (JSON.stringify(Object.keys(g ?? {}).sort()) !== JSON.stringify(["limit", "prompts", "unit"])) return fail(`keys ${show(Object.keys(g ?? {}))}`)
  if (g["unit"] !== want.unit) return fail(`unit ${show(g["unit"])}`)
  if (g["limit"] !== want.limit) return fail(`limit ${show(g["limit"])}, not ${want.limit}`)
  const sorted = (ps: unknown) => JSON.stringify([...(ps as ReadonlyArray<{ handle: string; steps: number }>)].map((p) => ({ handle: p.handle, steps: p.steps })).sort((a, b) => a.handle.localeCompare(b.handle)))
  if (!Array.isArray(g["prompts"])) return fail(`prompts ${show(g["prompts"])}`)
  if (sorted(g["prompts"]) !== sorted(want.prompts)) return fail(`prompts ${show(g["prompts"])}, not ${show(want.prompts)}`)
  return undefined
}

const check = (c: Case): Failure | undefined => {
  const got = spendOf(c.max)(c.snapshot.node as never, c.snapshot.incoming)
  if (JSON.stringify(JSON.parse(JSON.stringify(got))) !== JSON.stringify(got)) return fail("the spend does not survive JSON text")
  return agree(c.want, got)
}

// ---------------------------------------------------------------- the suite

/** The comparison's own planted mistakes: each must be refused, or the suite proves nothing. */
const mutantsCaught = (): Failure | undefined => {
  const c = caseOf({ limit: "16", prompts: "three", progress: "one", others: "steer-cancel", strays: "one", keys: "plain" })
  const got = spendOf(c.max)(c.snapshot.node as never, c.snapshot.incoming)
  const twins: ReadonlyArray<readonly [string, unknown]> = [
    ["a prompt dropped", { ...got, prompts: got.prompts.slice(1) }],
    ["the stray listed", { ...got, prompts: [...got.prompts, { handle: "stray", steps: 16 }] }],
    ["a steer listed", { ...got, prompts: [...got.prompts, { handle: "hs", steps: 7 }] }],
    ["a step too many", { ...got, prompts: got.prompts.map((p, i) => i === 0 ? { ...p, steps: p.steps + 1 } : p) }],
    ["the limit as the default", { ...got, limit: 100 }],
    ["a key added", { ...got, budget: 0 }]
  ]
  if (agree(c.want, got) !== undefined) return fail(`the comparison refuses the spend itself: ${agree(c.want, got)!.reason}`)
  for (const [how, twin] of twins) if (agree(c.want, twin) === undefined) return fail(`a spend with ${how} agrees with the row`)
  return undefined
}

finish(Effect.gen(function* () {
  const coverage = new Coverage("spend: a harness's running prompts' steps against its limit, as inspect reads them", dims)
  yield* shapePass("inspect reads each harness snapshot's spend as its row describes it: one entry per prompt it serves, by handle, with its counted steps (none yet: 0), against its maxSteps; no other method's invocation and no unserved prompt state", coverage,
    combinations(dims, 300), caseOf, check, (c) => `${JSON.stringify(c.row)}\n    want: ${show(c.want)}`)
  coverage.report()
  const caught = mutantsCaught()
  console.log(caught === undefined ? "ok - the comparison refuses a spend with a prompt dropped, an unserved or other method's state listed, a step too many, another limit or a key added" : `not ok - the comparison's mutants: ${caught.reason}`)
  if (caught !== undefined) markFailed()
}) as Effect.Effect<void>)

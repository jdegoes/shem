/**
 * Shapes: representative generation for the property suites (decision 289).
 *
 * A generator declares, for each dimension of its cases, the distinct shapes
 * (equivalence classes: for a string, empty, short, long and the special
 * spellings). It covers every shape, and their combinations up to a bounded
 * depth (all of them for a small product, every pair for a large one), and
 * uses randomness only to pick a representative within a shape. A suite
 * records which shapes it generated, prints the coverage per shape, and
 * fails when a declared shape was never generated: a dimension whose shapes
 * are listed but not produced is a hole the random generators of passes
 * 103 to 105 kept leaving (a key "01", a dangling link, a write-only file).
 *
 *     const kinds = dimension("target", ["file", "empty file", "dangling link"] as const)
 *     const faults = dimension("fault", ["none", "refused name"] as const)
 *     const coverage = new Coverage("rollback", [kinds, faults])
 *     for (const row of combinations([kinds, faults])) { coverage.saw(row); ... }
 *     coverage.report()   // `ok - coverage: ...` or `not ok - ...` (the suite fails)
 */
import { Effect } from "effect"
import type { Failure } from "./common.js"
import { markFailed, show } from "./common.js"
import { take, verdict } from "./shards.js"
import type { Row } from "./shapes-core.js"

import { Coverage as CoreCoverage } from "./shapes-core.js"
import type { Dimension } from "./shapes-core.js"
export type { Dimension, Row } from "./shapes-core.js"
export { combinations, diagonal, dimension, fastMode, pairwise, pick, product, rng, seedOf } from "./shapes-core.js"
export { primary, shard, sharded, take, verdict } from "./shards.js"
/** `Coverage` (shapes-core.ts), failing the suite through Shem's own counter (common.ts's `markFailed`). */
export class Coverage extends CoreCoverage {
  constructor(suite: string, dims: ReadonlyArray<Dimension>) { super(suite, dims, markFailed) }
}

/**
 * The shape pass a retrofitted suite runs beside its random property: `check` on the case each row stands for (its
 * representatives picked by `toCase`, given the row and its index in `rows`), every row seen by `coverage`. Prints
 * `ok - <name>` or `not ok - <name>` with the first failing cases (a failure of a known cause, bucketed, is marked TODO
 * and does not fail the file, as `property` marks it). Each case is the next of the file's whole list (shards.ts):
 * every shard makes every case, in order, and runs (and sees in `coverage`) only its own; a shard keeps its verdicts
 * for the runner. `toCase` must draw from a stream of the row's own (from the seed and the index), never one shared
 * across rows: else a shard's cases would not be the whole run's.
 */
export const shapePass = <A, R>(name: string, coverage: Coverage, rows: ReadonlyArray<Row>, toCase: (row: Row, index: number) => A,
  check: (a: A) => Failure | undefined | Effect.Effect<Failure | undefined, never, R>, display: (a: A) => string = show): Effect.Effect<void, never, R> =>
  Effect.gen(function* () {
    const unknown: Array<string> = [], known = new Map<string, Array<string>>()
    for (const [i, row] of rows.entries()) {
      const a = toCase(row, i)
      const { mine, planted } = take(`${name}\u0000${JSON.stringify(row)}\u0000${caseText(a)}`)
      if (!mine) continue
      coverage.saw(row)
      const r = check(a)
      const f = planted !== undefined ? { reason: planted } : Effect.isEffect(r) ? yield* r : r
      if (f === undefined) continue
      const line = `${display(a)}\n    why: ${f.reason}`
      if (f.bucket === undefined) unknown.push(line); else known.set(f.bucket, [...(known.get(f.bucket) ?? []), line])
    }
    if (verdict({ kind: "pass", name, style: "shapes", total: rows.length, failures: unknown })) markFailed()
    else if (unknown.length > 0) markFailed()   // (a shard's own failing case fails the shard too)
    for (const [b, ls] of known) verdict({ kind: "pass", name, style: "shapes", total: rows.length, failures: ls, known: { bucket: b } })
  })
/** A case as text, for the hash of the whole list: its JSON (functions and cycles left out). */
const caseText = (a: unknown): string => {
  const seen = new WeakSet<object>()
  try { return JSON.stringify(a, (_k, v) => typeof v === "function" ? undefined : typeof v === "object" && v !== null ? (seen.has(v) ? "[cycle]" : (seen.add(v), v)) : typeof v === "bigint" ? `${v}n` : v) ?? "undefined" }
  catch { return show(a) }
}

/**
 * The shapes helpers without dependencies (decision 289): dimensions, their combinations (every combination up to a
 * bound, else every pair), the seeded representative picker, and `Coverage`, which fails a suite whose declared shape
 * was never generated. `shapes.ts` re-exports them with Shem's own failure counter and adds `shapePass`; the
 * providers' suites (shem-cluster, shem-cloudflare, shem-golem) import this file from the package
 * (`shem/test-properties/shapes`), so there is one copy (pass 109: the pasted copies had drifted).
 */
declare const process: { exitCode?: number | string | undefined }
import { verdict } from "./shards.js"
export { merge, primary, shard, sharded, take, verdict } from "./shards.js"
export type { CoverageVerdict, PassVerdict, ShardRecord, Verdict } from "./shards.js"

/** A dimension: its name, and its shapes. */
export interface Dimension<S extends string = string> { readonly name: string; readonly shapes: ReadonlyArray<S> }
export const dimension = <const S extends string>(name: string, shapes: ReadonlyArray<S>): Dimension<S> => {
  if (shapes.length === 0) throw new Error(`the dimension ${name} declares no shape`)
  if (new Set(shapes).size !== shapes.length) throw new Error(`the dimension ${name} declares a shape twice`)
  return { name, shapes }
}
/** A row: one shape per dimension, by the dimension's name. */
export type Row = Readonly<Record<string, string>>

/** A seeded PRNG (mulberry32): the representative within a shape, never which shapes are covered. */
export const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
/** One of these representatives of a shape. */
export const pick = <X>(r: () => number, xs: ReadonlyArray<X>): X => xs[Math.floor(r() * xs.length)]!
/** A seed from a string (`SHEM_PROPERTY_SEED`), so a run is repeatable. */
export const seedOf = (s: string): number => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0 }

/** Every combination of the dimensions' shapes (the full product). */
export const product = (dims: ReadonlyArray<Dimension>): Array<Row> =>
  dims.reduce<Array<Row>>((rows, d) => rows.flatMap((r) => d.shapes.map((s) => ({ ...r, [d.name]: s }))), [{}])

/**
 * Rows covering every pair of shapes of every two dimensions (greedy: each row takes, dimension by dimension, the
 * shape covering the most pairs not covered yet; ties broken by the seeded `r`). Every single shape is covered too.
 */
export const pairwise = (dims: ReadonlyArray<Dimension>, r: () => number = rng(1)): Array<Row> => {
  if (fastMode()) return diagonal(dims)
  if (dims.length < 2) return product(dims)
  const key = (a: string, sa: string, b: string, sb: string) => `${a}=${sa}\u0000${b}=${sb}`
  const open = new Set<string>()
  for (let i = 0; i < dims.length; i++) for (let j = i + 1; j < dims.length; j++)
    for (const sa of dims[i]!.shapes) for (const sb of dims[j]!.shapes) open.add(key(dims[i]!.name, sa, dims[j]!.name, sb))
  const rows: Array<Row> = []
  while (open.size > 0) {
    const row: Record<string, string> = {}
    // (the first dimension's shape is the one in the most open pairs: the row then always covers one)
    for (let i = 0; i < dims.length; i++) {
      const d = dims[i]!
      let best: Array<string> = [], bestScore = -1
      for (const s of d.shapes) {
        let score = 0
        for (let j = 0; j < dims.length; j++) {
          if (j === i) continue
          const e = dims[j]!
          const chosen = row[e.name]
          const shapes = chosen !== undefined ? [chosen] : e.shapes
          for (const t of shapes) if (open.has(i < j ? key(d.name, s, e.name, t) : key(e.name, t, d.name, s))) score += chosen !== undefined ? 4 : 1
        }
        if (score > bestScore) { best = [s]; bestScore = score } else if (score === bestScore) best.push(s)
      }
      row[d.name] = pick(r, best)
    }
    let covered = 0
    for (let i = 0; i < dims.length; i++) for (let j = i + 1; j < dims.length; j++)
      if (open.delete(key(dims[i]!.name, row[dims[i]!.name]!, dims[j]!.name, row[dims[j]!.name]!))) covered++
    if (covered === 0) throw new Error("pairwise: a row covered no pair (a bug in the generator)")
    rows.push(row)
  }
  return rows
}
/** Whether the fast variant was asked for (`SHEM_PROPERTY_FAST=1`: `npm test` runs it): each shape once, not every pair. */
export const fastMode = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.["SHEM_PROPERTY_FAST"] === "1"
/** The combinations to run: all of them when the product is at most `limit` rows, else every pair; in the fast variant
 *  (`fastMode`), every shape once (`diagonal`), which still generates each declared shape. */
export const combinations = (dims: ReadonlyArray<Dimension>, limit = 400, r?: () => number): Array<Row> => {
  if (fastMode()) return diagonal(dims)
  const size = dims.reduce((n, d) => n * d.shapes.length, 1)
  return size <= limit ? product(dims) : pairwise(dims, r)
}

/** Rows covering every shape of every dimension once (depth 1: row i takes each dimension's shape i, wrapping), for a
 *  retrofit where a check is costly; `combinations` covers pairs. */
export const diagonal = (dims: ReadonlyArray<Dimension>): Array<Row> => {
  const n = Math.max(...dims.map((d) => d.shapes.length))
  return Array.from({ length: n }, (_, i) => Object.fromEntries(dims.map((d, j) => [d.name, d.shapes[(i + j) % d.shapes.length]!])))
}

/** Which shapes a suite generated, per dimension; `report` fails the suite for any declared shape never seen. */
export class Coverage {
  private readonly seen = new Map<string, Map<string, number>>()
  constructor(readonly suite: string, readonly dims: ReadonlyArray<Dimension>, private readonly onMissing: () => void = () => { process.exitCode = 1 }) {
    for (const d of dims) this.seen.set(d.name, new Map(d.shapes.map((s) => [s, 0])))
  }
  /** Shape `shape` of dimension `dim` was generated (once more). */
  see(dim: string, shape: string): void {
    const m = this.seen.get(dim)
    if (!m) throw new Error(`${this.suite}: no dimension ${dim}`)
    if (!m.has(shape)) throw new Error(`${this.suite}: ${JSON.stringify(shape)} is no declared shape of ${dim} (declare it: an undeclared shape is never required)`)
    m.set(shape, m.get(shape)! + 1)
  }
  /** Every shape of a row (dimensions it does not name are left alone). */
  saw(row: Row): void { for (const [d, s] of Object.entries(row)) if (this.seen.has(d)) this.see(d, s) }
  /** The shapes never generated, as `dimension: shape`. */
  missing(): Array<string> {
    const out: Array<string> = []
    for (const [d, m] of this.seen) for (const [s, n] of m) if (n === 0) out.push(`${d}: ${s}`)
    return out
  }
  /** Prints the coverage per shape, and `ok` or `not ok` (failing the suite) for every declared shape seen. A shard
   *  (shards.ts) prints neither: it keeps what it saw, and the runner judges the shards' union. */
  report(): boolean { return this.judged(true) }
  /** As `report`, for a coverage not required: its line says how many shapes were not seen, and fails nothing. */
  reportOptional(label: string): void { this.judged(false, label) }
  private judged(required: boolean, optional?: string): boolean {
    const seen = Object.fromEntries([...this.seen].map(([d, m]) => [d, Object.fromEntries(m)]))
    const failed = verdict({ kind: "coverage", suite: this.suite, dims: this.dims.map((d) => ({ name: d.name, shapes: d.shapes })), seen, required, ...(optional !== undefined ? { optional } : {}) })
    if (failed) this.onMissing()
    return !failed
  }
}

/**
 * Shards: one property file run as `n` processes, each a share of its cases, merged by the runner
 * (test/run-file.mjs) into what the file run whole would say.
 *
 * Every shard generates the file's whole list of cases, in order: each case is drawn from a random stream of its own
 * (from the seed and the case's index, never from the cases before it), so a shard's cases are the whole run's. Shard
 * `k` of `n` (`SHEM_SHARD=k/n`) runs case `i` when `i % n == k` (`take`). A shard never prints a verdict of its own,
 * neither a pass's nor a coverage's: it keeps each (`verdict`), and at exit writes a record (`SHEM_SHARD_RECORD`):
 * the seed, `k/n`, the number of cases and a hash of the whole list, the indices it ran, and its verdicts (each pass's
 * failures and known-bug results, each coverage's shapes seen, fired faults among them). The runner merges the records
 * (`merge`): it fails unless every shard's record is there, the counts and hashes agree, the indices run partition
 * `0..N-1` (with `N` the whole run's count, the manifest's `cases`), and the union of shapes seen covers every
 * declared shape a coverage requires; then it prints the merged verdicts as the whole run prints them.
 *
 * Run whole (no `SHEM_SHARD`, or `0/1`), a file prints its verdicts as it goes, and with `SHEM_SHARD_RECORD` writes the
 * same record (all its indices), so a whole run and a sharded one can be compared: the same hash, the same coverage.
 *
 *   SHEM_SHARD=<k>/<n>         run the cases i with i % n == k, and print no verdict (the runner merges them)
 *   SHEM_SHARD_RECORD=<file>   write the record there at exit
 *   SHEM_SHARD_PLANT=<i>       case i fails, named (with the shard that ran it): to show the runner fails a bad case
 */
// (no imports: shapes-core.ts imports this file, and it runs in a Worker and in a Golem component too; Node's `fs`
// is taken when the record is written, only where there is one)
declare const console: { log: (s: string) => void }

/** A pass over cases: its failures, or a known cause's (`known`, marked TODO: it does not fail the file). `style`:
 *  `shapes` (shapes.ts's `shapePass`: `(every declared shape: N cases)`, a known cause's line only once it fails) or
 *  `plain` (a known cause's line always, saying it was not met). */
export interface PassVerdict {
  readonly kind: "pass"
  readonly name: string
  readonly style: "shapes" | "plain"
  readonly total: number
  readonly failures: ReadonlyArray<string>
  readonly known?: { readonly bucket: string; readonly note?: string }
}
/** A coverage: the shapes of each dimension seen; `required` (every declared shape must be seen, else the file fails),
 *  or not (`optional`: its line says how many were not seen). */
export interface CoverageVerdict {
  readonly kind: "coverage"
  readonly suite: string
  readonly dims: ReadonlyArray<{ readonly name: string; readonly shapes: ReadonlyArray<string> }>
  readonly seen: Readonly<Record<string, Readonly<Record<string, number>>>>
  readonly required: boolean
  readonly optional?: string
}
export type Verdict = PassVerdict | CoverageVerdict
export interface ShardRecord {
  readonly seed: string
  readonly shard: string
  readonly count: number
  readonly hash: string
  readonly ran: ReadonlyArray<number>
  readonly verdicts: ReadonlyArray<Verdict>
}

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}
/** This process's shard: `SHEM_SHARD=k/n`, or the whole run (`0/1`). */
export const shard = ((): { readonly k: number; readonly n: number } => {
  const s = env["SHEM_SHARD"]
  if (s === undefined || s === "") return { k: 0, n: 1 }
  const m = /^(\d+)\/(\d+)$/.exec(s)
  if (m === null || Number(m[2]) < 1 || Number(m[1]) >= Number(m[2])) throw new Error(`SHEM_SHARD=${s} is not <k>/<n> with 0 <= k < n`)
  return { k: Number(m[1]), n: Number(m[2]) }
})()
/** Whether this process is one shard of several (it prints no verdict). */
export const sharded = shard.n > 1
/** Whether this process is the first shard, or the whole run: what is done once per file is done here. */
export const primary = shard.k === 0
const plant = env["SHEM_SHARD_PLANT"] === undefined || env["SHEM_SHARD_PLANT"] === "" ? -1 : Number(env["SHEM_SHARD_PLANT"])

const keys: Array<string> = []
const ran: Array<number> = []
const verdicts: Array<Verdict> = []

/** The next case of the file's whole list (every shard calls it for every case, in order, with the case as text):
 *  its index, whether this shard runs it, and, for the planted case (`SHEM_SHARD_PLANT`), the failure to report. */
export const take = (key: string): { readonly index: number; readonly mine: boolean; readonly planted: string | undefined } => {
  const index = keys.length
  keys.push(key)
  const mine = index % shard.n === shard.k
  if (mine) ran.push(index)
  return { index, mine, planted: mine && index === plant ? `a planted bad case (SHEM_SHARD_PLANT=${plant}): case ${index}, run by shard ${shard.k}/${shard.n}` : undefined }
}

const firstFew = (fs: ReadonlyArray<string>) => `the first ${Math.min(3, fs.length)}:\n  ${fs.slice(0, 3).join("\n  ").split("\n").join("\n  ")}`
const missingOf = (c: CoverageVerdict) => c.dims.flatMap((d) => d.shapes.filter((s) => (c.seen[d.name]?.[s] ?? 0) === 0).map((s) => `${d.name}: ${s}`))
/** A verdict's lines, as the whole run prints them; `failed`: whether it fails the file. */
export const format = (v: Verdict): { readonly text: string; readonly failed: boolean } => {
  if (v.kind === "coverage") {
    const lines = v.dims.map((d) => `# coverage ${v.suite} / ${d.name}: ${d.shapes.map((s) => `${JSON.stringify(s)} ${v.seen[d.name]?.[s] ?? 0}`).join(", ")}`)
    const missing = missingOf(v)
    if (!v.required) return { text: [...lines, `ok - ${v.optional ?? v.suite}: ${missing.length} shape(s) not seen`].join("\n"), failed: false }
    if (missing.length === 0) return { text: [...lines, `ok - coverage: ${v.suite} generated every declared shape (${v.dims.map((d) => `${d.name} ${d.shapes.length}`).join(", ")})`].join("\n"), failed: false }
    return { text: [...lines, `not ok - coverage: ${v.suite} never generated ${missing.length} declared shape(s)\n  ${missing.join("\n  ")}`].join("\n"), failed: true }
  }
  const fs = v.failures
  if (v.known !== undefined) {
    if (v.style === "shapes") return { text: fs.length === 0 ? "" : `not ok - ${v.name} (every declared shape) [${v.known.bucket}] # TODO known\n  ${fs.length} case(s); the first: ${fs[0]}`, failed: false }
    return { text: fs.length === 0 ? `ok - ${v.name} [${v.known.bucket}] # TODO known, not met in these runs (once fixed, remove the mark)`
      : `not ok - ${v.name} [${v.known.bucket}] # TODO known: ${v.known.note ?? v.known.bucket}\n  ${fs.length} of ${v.total} cases fail; ${firstFew(fs)}`, failed: false }
  }
  if (fs.length === 0) return { text: v.style === "shapes" ? `ok - ${v.name} (every declared shape: ${v.total} cases)` : `ok - ${v.name}`, failed: false }
  return { text: `not ok - ${v.name}${v.style === "shapes" ? " (every declared shape)" : ""}\n  ${fs.length} of ${v.total} cases fail; ${firstFew(fs)}`, failed: true }
}
/** A verdict: printed now (the whole run), or kept for the runner to merge (a shard prints only a comment). Returns
 *  whether it fails the file (a shard's verdicts never do: the merge judges them). */
export const verdict = (v: Verdict): boolean => {
  verdicts.push(v)
  const { text, failed } = format(v)
  if (!sharded) { if (text !== "") console.log(text); return failed }
  console.log(`# shard ${shard.k}/${shard.n} keeps for the merge: ${v.kind === "pass" ? `${v.name}${v.known ? ` [${v.known.bucket}]` : ""}: ${v.failures.length} of its cases fail` : `coverage ${v.suite}`}`)
  return false
}

/** The hash of a list of cases (each as its text). */
export const hashOf = (list: ReadonlyArray<string>): string => {
  // (cyrb53: two 32-bit lanes over the list's text, as 14 hex digits)
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (const item of list) for (let i = 0; i <= item.length; i++) {
    const c = i < item.length ? item.charCodeAt(i) : 10
    h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return ((2097151 & h2) * 4294967296 + (h1 >>> 0)).toString(16).padStart(14, "0")
}
const record = (): ShardRecord => ({ seed: env["SHEM_PROPERTY_SEED"] ?? "shem", shard: `${shard.k}/${shard.n}`, count: keys.length, hash: hashOf(keys), ran, verdicts })
const recordFile = env["SHEM_SHARD_RECORD"]
if (recordFile !== undefined && recordFile !== "") {
  const p = (globalThis as { process?: { on?: (e: string, f: () => void) => void; getBuiltinModule?: (m: string) => unknown } }).process
  const fs = p?.getBuiltinModule?.("node:fs") as { writeFileSync: (f: string, t: string) => void } | undefined
  if (fs !== undefined) p?.on?.("exit", () => { fs.writeFileSync(recordFile, JSON.stringify(record())) })
}

/**
 * The records of a file's `n` shards (`undefined` for a shard that wrote none) merged: the lines the whole run would
 * print, and the problems (each fails the file, naming the shard or the cases). `cases`: the whole run's count, if known.
 */
export const merge = (records: ReadonlyArray<ShardRecord | undefined>, cases?: number): { readonly lines: ReadonlyArray<string>; readonly problems: ReadonlyArray<string> } => {
  const n = records.length
  const problems: Array<string> = []
  records.forEach((r, k) => { if (r === undefined) problems.push(`shard ${k}/${n} wrote no record (it did not run, or died before its end)`) })
  const got = records.filter((r): r is ShardRecord => r !== undefined)
  if (got.length === 0) return { lines: [], problems }
  const first = got[0]!
  for (const r of got) {
    if (r.shard !== `${records.indexOf(r)}/${n}`) problems.push(`a record says it is shard ${r.shard}, run as shard ${records.indexOf(r)}/${n}`)
    if (r.seed !== first.seed) problems.push(`shard ${r.shard} ran seed ${JSON.stringify(r.seed)}, shard ${first.shard} ${JSON.stringify(first.seed)}`)
    if (r.count !== first.count || r.hash !== first.hash) problems.push(`shard ${r.shard} generated ${r.count} cases (hash ${r.hash}), shard ${first.shard} ${first.count} (hash ${first.hash}): the shards' case lists differ`)
  }
  if (cases !== undefined && first.count !== cases) problems.push(`the shards generated ${first.count} cases, the whole run ${cases} (the manifest's \`cases\`)`)
  // (the indices run: each of 0..N-1 exactly once)
  const runs = new Array<number>(first.count).fill(0)
  const stray: Array<string> = []
  for (const r of got) for (const i of r.ran) { if (i >= 0 && i < first.count) runs[i]!++; else stray.push(`${i} (shard ${r.shard})`) }
  const never = runs.flatMap((c, i) => c === 0 ? [i] : []), twice = runs.flatMap((c, i) => c > 1 ? [i] : [])
  const some = (xs: ReadonlyArray<number | string>) => `${xs.slice(0, 10).join(", ")}${xs.length > 10 ? `, ... (${xs.length})` : ""}`
  if (never.length > 0) problems.push(`case(s) ${some(never)} of 0..${first.count - 1} were run by no shard`)
  if (twice.length > 0) problems.push(`case(s) ${some(twice)} were run by more than one shard`)
  if (stray.length > 0) problems.push(`case(s) ${some(stray)} are outside 0..${first.count - 1}`)
  // (the verdicts, in the order they first came: a pass's failures joined, a coverage's shapes seen summed)
  const merged = new Map<string, Verdict>()
  const idOf = (v: Verdict) => v.kind === "pass" ? `pass\u0000${v.name}\u0000${v.known?.bucket ?? ""}` : `coverage\u0000${v.suite}\u0000${v.optional ?? ""}`
  for (const r of got) for (const v of r.verdicts) {
    const id = idOf(v), m = merged.get(id)
    if (m === undefined) { merged.set(id, v); continue }
    if (m.kind === "pass" && v.kind === "pass") merged.set(id, { ...m, total: Math.max(m.total, v.total), failures: [...m.failures, ...v.failures] })
    else if (m.kind === "coverage" && v.kind === "coverage") {
      const seen: Record<string, Record<string, number>> = {}
      for (const d of m.dims) seen[d.name] = Object.fromEntries(d.shapes.map((s) => [s, (m.seen[d.name]?.[s] ?? 0) + (v.seen[d.name]?.[s] ?? 0)]))
      merged.set(id, { ...m, seen })
    }
  }
  const lines: Array<string> = []
  for (const v of merged.values()) {
    const { text, failed } = format(v)
    if (text !== "") lines.push(text)
    if (failed) problems.push(v.kind === "pass" ? `${v.name}: ${v.failures.length} of ${v.total} cases fail` : `coverage ${v.suite}: ${missingOf(v).length} declared shape(s) seen by no shard`)
  }
  return { lines, problems }
}

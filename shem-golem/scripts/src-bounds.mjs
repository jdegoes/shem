// The provider's bounds as src/shem-golem.ts has them, read from its source (decision 705), so a check's copy never
// drifts from the code: a `const` whose value is a number or an expression of other such constants (`EPHEMERAL_WAIT -
// EPHEMERAL_MARGIN`), in src/shem-golem.ts, core's internal/bounds.ts or src/watch-pace.ts (`export const`).
//   import { bound, boundsOf } from "./src-bounds.mjs"
import { readFileSync } from "node:fs"

const read = (u) => readFileSync(new URL(u, import.meta.url), "utf8")
// (and src/watch-pace.ts, the watchers' pace, whose `IN_RUN_CAP` the mid-call bound and `WORKER_BEAT` are made of: last,
// so a caller's mutated provider text stays first)
const SOURCES = () => [read("../src/shem-golem.ts"), read("../../shem/src/shem/internal/bounds.ts"), read("../src/watch-pace.ts")]
/** `name`'s value in `sources` (src/shem-golem.ts's text first; given to read a mutated text), or undefined. */
export const boundsOf = (sources) => {
  const memo = new Map()
  const exprOf = (name) => {
    for (const src of sources) {
      const m = new RegExp(`^(?:export )?const (?:[A-Za-z_][A-Za-z0-9_]* = [^,\\n]+, )*${name} = ([A-Z0-9_ +*/()-]+?)\\s*(?:,|$)`, "m").exec(src)
      if (m !== null) return m[1]
    }
    return undefined
  }
  const value = (name, seen = new Set()) => {
    if (memo.has(name)) return memo.get(name)
    if (seen.has(name)) throw new Error(`${name} is defined in terms of itself`)
    const e = exprOf(name)
    if (e === undefined) return undefined
    const text = e.replace(/\b[A-Z][A-Z0-9_]*\b/g, (n) => { const v = value(n, new Set([...seen, name])); if (v === undefined) throw new Error(`${name}: ${n} not found`); return String(v) })
    if (!/^[0-9_ +*/()-]+$/.test(text)) throw new Error(`${name}: not a number expression: ${e}`)
    const v = Function(`"use strict"; return (${text.replaceAll("_", "")})`)()
    memo.set(name, v)
    return v
  }
  return value
}
/** `name`'s value in the provider's source, as it is now; throws if it is not found. */
export const bound = (name) => {
  const v = boundsOf(SOURCES())(name)
  if (v === undefined) throw new Error(`${name} not found in src/shem-golem.ts or core's bounds.ts`)
  return v
}
export const sources = SOURCES

// What a function call's input slot keeps (src/input-trim.ts), checked by a model, no server: a starter pushes
// elements, and the worker reads in order (`read({ from })`, `from` the count it has had), in every interleaving of up
// to 8 pushes and 8 reads. The reads must give every element once, in order, none lost or repeated, and the kept
// elements must never be more than those pushed and not yet acknowledged (before the last read's `from`): the state's
// size is bounded by what the worker has not yet said it has, not by the call's length. Mutant `trim-unread` (one
// element dropped before it is read) loses it; mutant `keep-everything` (none dropped) keeps them all: the bound fails.
//   node scripts/input-trim-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "input-trim.ts")
const N = 8
/** Every interleaving of `N` pushes and `N` reads (a read after each push and between): what is wrong, if anything. */
const explore = (trim) => {
  let explored = 0, wrong
  // (`acked`: the last read's `from`, what the worker has said it has; what it read since is not acknowledged yet)
  const step = (s, pushed, reads, got, acked = 0) => {
    if (wrong !== undefined) return
    // (the bound: kept never more than pushed and not acknowledged)
    if (s.elements.length > pushed - acked) { wrong = `kept ${s.elements.length} with ${pushed - acked} unacknowledged (${pushed} pushed, ${acked} acknowledged)`; return }
    if (pushed === N && reads === N) {
      explored++
      // (and a last read once all is pushed, as the worker reads until its call ends)
      got = [...got, ...trim.readFrom(s, got.length).elements]
      if (got.join(",") !== Array.from({ length: N }, (_, i) => `e${i}`).join(",")) wrong = `read ${got.join(",")}`
      return
    }
    if (pushed < N) step({ ...s, elements: [...s.elements, `e${pushed}`] }, pushed + 1, reads, got, acked)
    if (reads < N) { const r = trim.readFrom(s, got.length); step(r.kept, pushed, reads + 1, [...got, ...r.elements], got.length) }
  }
  step({ elements: [] }, 0, 0, [])
  return { wrong, explored }
}
const run = async (path) => explore(await import(path))
let failed = false
const r = await run(file)
if (r.wrong === undefined && r.explored > 0) console.log(`ok - input-trim: every element read once, in order, the kept bounded by the unacknowledged (${r.explored} interleavings)`)
else { failed = true; console.log(`not ok - input-trim: ${r.wrong ?? "nothing explored"}`) }
if (process.argv.includes("--mutants")) {
  const dir = mkdtempSync(join(tmpdir(), "input-trim-check-"))
  try {
    const source = readFileSync(file, "utf8")
    const mutants = { "trim-unread": (s) => s.replace("Math.max(0, from - base)", "Math.max(0, from + 1 - base)"), "keep-everything": (s) => s.replace("const kept = k === 0 ? s : { ...s, elements: s.elements.slice(k), base: base + k }\n  return { kept, elements: kept.elements }", "const kept = s\n  return { kept, elements: s.elements.slice(from - base) }") }
    for (const [name, f] of Object.entries(mutants)) {
      const mutated = f(source)
      if (mutated === source) { failed = true; console.log(`not ok - input-trim mutant ${name}: it does not apply`); continue }
      const p = join(dir, `${name}.ts`)
      writeFileSync(p, mutated)
      const m = await run(p)
      if (m.wrong !== undefined) console.log(`ok - input-trim mutant ${name} caught: ${m.wrong}`)
      else { failed = true; console.log(`not ok - input-trim mutant ${name}: not caught`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(failed ? 1 : 0)

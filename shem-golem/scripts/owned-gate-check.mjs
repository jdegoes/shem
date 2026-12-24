// The ordering behind every helper's closing gate (src/owned-gate.ts), checked by a model, no server: an owner's fibers
// make owned calls to a helper (each begins, is queued at the helper, then returns and ends), and the owner releases
// the helper once it may (`mayRelease`: none of its calls under way), its release then queued. Golem runs a helper's
// invocations in the order it queued them, so the gate is right when, in every interleaving, the release is queued
// after every owned call: no call reaches the helper once its gate has fired (an input slot's `inRelease`, an inbox's
// `close` or `letGo`, a record's `leave`). Explored exhaustively for up to 3 fibers of 1 call, 2 of 2, the release
// asked for at every point. Mutant `release-in-flight` (`mayRelease` always true, the in-flight condition dropped):
// some interleaving queues a call after the release.
//   node scripts/owned-gate-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "owned-gate.ts")
// (an input slot's pool inbox, decision 591: the gate is keyed by the agent a release goes to)
const A = 'ShemInbox("pool-3-0")'

/** Every interleaving of `fibers` fibers of `calls` calls each and one release: the first bad queue found, or
 *  undefined, and how many interleavings were explored. */
const explore = (gate, fibers, calls) => {
  let explored = 0, bad
  // (a fiber's call: 0 not begun, 1 begun, 2 queued, 3 ended; the release: 0 not asked, 1 asked (waiting), 2 queued)
  const step = (st) => {
    if (bad !== undefined) return
    const moves = []
    st.fibers.forEach((f, i) => {
      if (f.done === calls) return
      if (f.phase === 0 && st.release === 0) moves.push(() => ({ ...st, inFlight: gate.begun(st.inFlight, A), fibers: set(st.fibers, i, { ...f, phase: 1 }) }))
      if (f.phase === 1) moves.push(() => ({ ...st, queue: [...st.queue, `call ${i}.${f.done}`], fibers: set(st.fibers, i, { ...f, phase: 2 }) }))
      if (f.phase === 2) moves.push(() => ({ ...st, inFlight: gate.ended(st.inFlight, A), fibers: set(st.fibers, i, { done: f.done + 1, phase: 0 }) }))
    })
    if (st.release === 0) moves.push(() => ({ ...st, release: 1 }))
    if (st.release === 1 && gate.mayRelease(st.inFlight, A)) moves.push(() => ({ ...st, release: 2, queue: [...st.queue, "release"] }))
    if (moves.length === 0) {
      explored++
      const r = st.queue.indexOf("release")
      if (r >= 0 && r < st.queue.length - 1) bad = st.queue.join(", ")
      return
    }
    for (const m of moves) step(m())
  }
  step({ inFlight: new Map(), fibers: Array.from({ length: fibers }, () => ({ done: 0, phase: 0 })), release: 0, queue: [] })
  return { bad, explored }
}
const set = (xs, i, x) => xs.map((y, j) => (j === i ? x : y))

const run = async (path) => {
  const gate = await import(path)
  const out = []
  let total = 0
  // (three fibers of two calls each, 98,268,408 interleavings, take 40 s and found nothing more: left out)
  for (const [fibers, calls] of [[1, 1], [1, 2], [2, 1], [2, 2], [3, 1]]) {
    const { bad, explored } = explore(gate, fibers, calls)
    total += explored
    if (bad !== undefined) out.push(`${fibers} fiber(s) of ${calls} call(s): a call queued after the release: ${bad}`)
    if (explored === 0) out.push(`${fibers} fiber(s) of ${calls} call(s): nothing explored`)
  }
  return { out, total }
}
let failed = false
const { out, total } = await run(file)
if (out.length === 0) console.log(`ok - owned-gate: the release is queued after every owned call (${total} interleavings)`)
else { failed = true; console.log(`not ok - owned-gate: ${out.join("; ")}`) }
if (process.argv.includes("--mutants")) {
  const dir = mkdtempSync(join(tmpdir(), "owned-gate-check-"))
  try {
    const source = readFileSync(file, "utf8")
    const mutants = { "release-in-flight": (s) => s.replace("(m.get(agent) ?? 0) === 0", "true") }
    for (const [name, f] of Object.entries(mutants)) {
      const mutated = f(source)
      if (mutated === source) { failed = true; console.log(`not ok - owned-gate mutant ${name}: it does not apply`); continue }
      const p = join(dir, `${name}.ts`)
      writeFileSync(p, mutated)
      const r = await run(p)
      if (r.out.length > 0) console.log(`ok - owned-gate mutant ${name} caught: ${r.out[0]}`)
      else { failed = true; console.log(`not ok - owned-gate mutant ${name}: not caught`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(failed ? 1 : 0)

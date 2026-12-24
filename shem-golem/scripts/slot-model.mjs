// A pool inbox's slot rules (src/pool-slot.ts, decision 591), checked by a model, no server: two calls through one
// slot, the second a retry with the first's handle (an idempotent handle is kept, decision 592), so only the
// generation tells them apart. Each call claims the slot when it is free (at its generation, as the pool inbox's
// `claim` does); its reader says `read` then `close`, its writer `push` then `letGo`, and each holder says one late word
// after its last (`read`, `push`: a redelivered trigger, a word in flight), every word addressed to the call's
// (incarnation, generation, handle) and taken by the slot as `viaSlot` takes it. Explored over every interleaving,
// the second call claiming whenever the slot is free. In every one:
// - S1: a word is delivered only to the call it was addressed to (never to the slot's later call);
// - S2: a slot is freed only once its call's reader's `close` and its writer's `letGo` are both in;
// - S3: every word refused is named once (ShemLog `inbox-stale`, decision 604), with its reason.
// Mutants (`--mutants`, each an edit of src/pool-slot.ts, each caught only by the property it names):
// `gen-unchecked` (S1: a word's generation not compared), `release-no-bump` (S1: a slot freed at the same generation),
// `free-on-first-word` (S2: freed on the reader's `close` alone) and `stale-silent` (S3: a refused word not named).
//   node scripts/slot-model.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "pool-slot.ts")
const INC = "i0", HANDLE = "h"
// (each holder's words, in its order; the last a late one, after its last word)
const READER = ["read", "close", "read"], WRITER = ["push", "letGo", "push"]

/** Every interleaving of two calls through one slot: the first violation found of each property (S1, S2, S3), by
 *  property, and how many complete runs were explored. A run that breaks one goes no further. */
const explore = (slots) => {
  let explored = 0
  const bad = new Map()
  const step = (st) => {
    const moves = []
    st.calls.forEach((c, k) => {
      // (a call claims when the slot is free: the second only after the first has claimed)
      if (c.at === undefined) {
        if (st.slot.call === undefined && (k === 0 || st.calls[0].at !== undefined)) moves.push(() => {
          const at = { inc: INC, gen: st.slot.gen, handle: HANDLE }
          return { ...st, trail: [...st.trail, `${k}:claim@${at.gen}`], occupant: k, slot: { gen: st.slot.gen, call: { handle: HANDLE, writer: "open" } }, calls: set(st.calls, k, { ...c, at }) }
        })
        return
      }
      if (c.r < READER.length) moves.push(() => said(st, k, READER[c.r], { ...c, r: c.r + 1 }))
      if (c.w < WRITER.length) moves.push(() => said(st, k, WRITER[c.w], { ...c, w: c.w + 1 }))
    })
    if (moves.length === 0) { explored++; return }
    for (const m of moves) {
      const next = m()
      if (next.bad !== undefined) { const p = next.bad.slice(0, 2); if (!bad.has(p)) bad.set(p, next.bad); continue }
      step(next)
    }
  }
  // (a word of call k's, taken by the slot as `viaSlot` takes it)
  const said = (st, k, what, c) => {
    const trail = [...st.trail, `${k}:${what}`]
    const w = slots.word(INC, st.slot, c.at)
    const refused = w.held === undefined
    if (refused && w.named.length !== 1) return { bad: `S3: ${k}'s ${what} refused, named ${w.named.length} times (${trail.join(" ")})` }
    if (!refused && w.named.length !== 0) return { bad: `S3: ${k}'s ${what} delivered and named (${trail.join(" ")})` }
    if (refused) return { ...st, trail, calls: set(st.calls, k, c) }
    if (st.occupant !== k) return { bad: `S1: ${k}'s ${what} delivered to call ${st.occupant} (${trail.join(" ")})` }
    const call = what === "close" ? { ...w.held.call, readerFreed: true } : what === "letGo" ? { ...w.held.call, writer: "released" } : w.held.call
    const words = { ...st.words, [k]: [...(st.words[k] ?? []), what] }
    const freed = slots.mayFree(call)
    if (freed && !(words[k].includes("close") && words[k].includes("letGo"))) return { bad: `S2: ${k}'s slot freed on ${words[k].join(", ")} (${trail.join(" ")})` }
    const slot = slots.settled(w.held, call, freed)
    return { ...st, trail, words, slot, occupant: slot.call === undefined ? undefined : st.occupant, calls: set(st.calls, k, c) }
  }
  step({ slot: { gen: 0 }, occupant: undefined, words: {}, trail: [], calls: [{ r: 0, w: 0 }, { r: 0, w: 0 }] })
  return { bad, explored }
}
const set = (xs, i, x) => xs.map((y, j) => (j === i ? x : y))

/** The model over the slot rules at `path`: the violations by property, how many runs, or why it could not run. */
const run = async (path) => {
  try { return explore(await import(path)) } catch (e) { return { error: String(e?.stack ?? e).slice(0, 400) } }
}
let failed = false
const out = await run(file)
const control = out.error === undefined && out.explored > 0 && out.bad.size === 0
if (control) console.log(`ok - slot-model: two calls of one handle through one slot, every word to its own call, freed by both holders, every refusal named (${out.explored} interleavings)`)
else { failed = true; console.log(`not ok - slot-model: ${out.error ?? (out.explored === 0 ? "HARNESS ERROR, nothing explored" : [...out.bad.values()].join("; "))}`) }
if (process.argv.includes("--mutants")) {
  // (each mutant names the property it breaks and is caught only by that one's violation; the unmutated model is the
  // control: if it fails or explores nothing, no verdict counts. A model that throws or explores nothing is a harness
  // error. Self-test: stale-silent judged by S2, which it leaves kept, must be reported not caught)
  const dir = mkdtempSync(join(tmpdir(), "slot-model-"))
  try {
    const source = readFileSync(file, "utf8")
    const STALE_SILENT = (s) => s.replace("{ named: [reason] }", "{ named: [] }")
    const mutants = {
      "gen-unchecked": ["S1", (s) => s.replace("slot.gen !== at.gen || ", "")],
      "release-no-bump": ["S1", (s) => s.replace("freed ? { gen: slot.gen + 1 }", "freed ? { gen: slot.gen }")],
      "free-on-first-word": ["S2", (s) => s.replace(`c.writer === "released" && `, "")],
      "stale-silent": ["S3", STALE_SILENT],
      "self-test-wrong-property": ["S2", STALE_SILENT],
    }
    if (!control) console.log("not ok - slot-model mutants: HARNESS ERROR, the control did not pass; no verdict counts")
    else for (const [name, [property, f]] of Object.entries(mutants)) {
      const mutated = f(source)
      if (mutated === source) { failed = true; console.log(`not ok - slot-model mutant ${name}: it does not apply`); continue }
      const p = join(dir, `${name}.ts`)
      writeFileSync(p, mutated)
      const r = await run(p)
      if (r.error !== undefined || r.explored === undefined || (r.explored === 0 && r.bad.size === 0)) { failed = true; console.log(`not ok - slot-model mutant ${name}: HARNESS ERROR, ${r.error ?? "nothing explored"}`); continue }
      const own = r.bad.get(property)
      if (name.startsWith("self-test-")) {
        if (own === undefined) console.log(`ok - slot-model self-test ${name}: ${property} kept (broken: ${[...r.bad.keys()].join(", ") || "none"}), reported not caught, as it must be`)
        else { failed = true; console.log(`not ok - slot-model self-test ${name}: counted caught by ${property}: ${own}`) }
        continue
      }
      if (own !== undefined) console.log(`ok - slot-model mutant ${name} caught by ${property}: ${own}`)
      else { failed = true; console.log(`not ok - slot-model mutant ${name}: not caught by ${property}${r.bad.size > 0 ? ` (broke only ${[...r.bad.keys()].join(", ")})` : ""}`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(failed ? 1 : 0)

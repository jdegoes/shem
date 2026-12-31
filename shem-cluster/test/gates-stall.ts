/**
 * A liveness failure says the storage stall the run logged inside its probe's window (`gates.ts`, `withStall`, ticket
 * 324): a gate missed at no saturation, in a run whose own log says the shard lock storage is unhealthy or a
 * `LockTimeoutError` inside the window, fails with "; storage stalled: <that line>, at <its time>", so the known-fail
 * list can name that way under ticket 105 by its words while a miss with no stall still holds.
 *
 * - GS1: through `report`, on a stand-in probe missing its gate at no saturation: a stall line written to this
 *   process's stderr before the window adds nothing, one written inside it adds the clause with that line; the
 *   control, no stall in the window, says the plain miss.
 *
 * Mutant (`gates-stall-mutants.mjs`): `clause-always`, the first stall ever seen said, inside the window or not: GS1
 * says "a stall before the window".
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { Effect, Exit } from "effect"
import { Gated, report, type Probe } from "./gates.js"

const name = "GS1 a liveness miss says a storage stall its run logged inside its window, and not one before it (ticket 324)"
const MISS = "liveness: missed at ρ 0.31, h 51.2 ms, C 19.5 commits/s, Q 2147 ms, E 2221 ms a commit"
/** A probe that missed its gate at no saturation, its window from `began`. */
const standIn = (began: number) => ({
  summary: () => "GS1's stand-in probe", sparse: () => false, saturated: () => false, why: () => MISS,
  worst: () => 2221, iteration: () => 3866, state: () => MISS.slice("liveness: missed at ".length), began: () => began,
  own: () => "its own holds: none"
}) as unknown as Probe
/** `report`'s liveness line for a run cut off at its gate on `gauge`, its output kept from the runner's count. */
const livenessLine = (gauge: Probe) => {
  const said: Array<string> = []
  const log = console.log
  console.log = (...a: Array<unknown>) => { said.push(a.map(String).join(" ")) }
  try { report("GS1's stand-in", [], Exit.fail(new Gated(1000)), gauge) } finally { console.log = log }
  return said.join("\n").split("\n").find((l) => l.includes(": liveness")) ?? ""
}
const wait = (ms: number) => new Promise((go) => setTimeout(go, ms))

const wrong: Array<string> = []
const STALL_LINE = "[GS1] ERROR (#0): Shard lock storage is unhealthy (GS1's stand-in, written by the check)"
process.stderr.write(`${STALL_LINE} before the window\n`)
await wait(5)
const before = livenessLine(standIn(performance.now()))
if (before.includes("storage stalled:")) wrong.push(`a stall before the window was said: ${before}`)
if (!before.includes(MISS)) wrong.push(`the plain miss was not said: ${before}`)
const began = performance.now()
await wait(5)
process.stderr.write(`${STALL_LINE} inside the window\n`)
const inside = livenessLine(standIn(began))
if (!inside.includes(`${MISS}; storage stalled: ${STALL_LINE} inside the window, at `)) wrong.push(`a stall inside the window was not said: ${inside}`)
if (!/ms into the window\)/.test(inside)) wrong.push(`the stall's place in the window was not said: ${inside}`)
// (and as the cluster says it: through Effect's logger, as Sharding logs "Shard lock storage is unhealthy")
const logged = performance.now()
await wait(5)
await Effect.runPromise(Effect.logError("Shard lock storage is unhealthy (GS1's stand-in, through Effect's logger)"))
const viaLogger = livenessLine(standIn(logged))
if (!viaLogger.includes("; storage stalled: ") || !viaLogger.includes("GS1's stand-in, through Effect's logger")) wrong.push(`a stall logged through Effect's logger inside the window was not said: ${viaLogger}`)
if (wrong.length === 0) console.log(`ok - ${name}`)
else { console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`); process.exitCode = 1 }

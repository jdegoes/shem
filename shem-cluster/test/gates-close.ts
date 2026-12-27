/**
 * The gates' cut-off (`within`, `gates.ts`) over a step that cannot be interrupted: a runner's scope closing, which no
 * interrupt cuts short. The step ran as the gate's child, and a fiber waits for its children to end, so the gate never
 * returned and the test never reached its report: ticket31 ran 37 minutes past its gate, killed by hand (ticket 170).
 *
 * - GC1: a step uninterruptible for ever, gated 200 ms: the gate fails with `Gated`; and the gate itself interrupted
 *   while such a step runs, the interrupt ends. The control: a step that ends in time gives its value through the
 *   gate.
 *   Its one bound, `RETURNED_WITHIN`, only fails the check: a gate that never returns (none would fail it otherwise).
 *   Derived: the gate polls every 50 ms; 10 s is two hundred times that, for a loaded machine.
 *
 * Mutant (`gates-close-mutants.mjs`): `step-as-child`, the step forked as the gate's child again: GC1 says "did not
 * return".
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { Effect, Exit, Fiber } from "effect"
import { Gated, within } from "./gates.js"

const RETURNED_WITHIN = 10_000
const name = "GC1 a step that cannot be interrupted is cut off at its gate, and the gate interrupted ends: the test reaches its report (ticket 170)"
const timer = setTimeout(() => {
  console.log(`not ok - ${name}\n  a gate over an uninterruptible step did not return within ${RETURNED_WITHIN} ms`)
  process.exit(1)
}, RETURNED_WITHIN)

const body = Effect.gen(function* () {
  const wrong: Array<string> = []
  // (the control: a step that ends in time)
  const value = yield* Effect.exit(within(Effect.as(Effect.sleep(10), "v"), () => 5_000))
  if (!Exit.isSuccess(value) || value.value !== "v") wrong.push(`the control: a step that ends gave ${String(value)}, not "v"`)
  // (cut off at its gate)
  const cut = yield* Effect.exit(within(Effect.uninterruptible(Effect.never), () => 200))
  if (!(Exit.isFailure(cut) && String(cut.cause).includes(new Gated(200).message.split(",")[0]!))) wrong.push(`the gate over an uninterruptible step ended ${String(cut).slice(0, 120)}, not Gated`)
  // (the gate interrupted while the step runs)
  const gate = yield* Effect.forkDetach(within(Effect.uninterruptible(Effect.never), () => 60_000))
  yield* Effect.sleep(100)
  const interrupted = yield* Effect.exit(Fiber.interrupt(gate))
  if (!Exit.isSuccess(interrupted)) wrong.push(`interrupting the gate ended ${String(interrupted).slice(0, 120)}`)
  return wrong
})

const wrong = await Effect.runPromise(body)
clearTimeout(timer)
if (wrong.length === 0) console.log(`ok - ${name}`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`)
process.exit(wrong.length === 0 ? 0 : 1)

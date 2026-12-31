// The owner of a `shem dev` for test/integration/fixture-leak.test.ts (ticket 402): skipped unless
// `$SHEM_CONSOLE_LEAK_CASE` names a case. It starts a throwaway `shem dev` (and, in `console`, a `shem console --web`
// over it), writes what the fixture recorded of them and this worker's PID to `$SHEM_CONSOLE_LEAK_RECORD`, then ends
// as the case says: `fail` (a failed test), or `hang` and `console` (it waits, for the test to kill this worker or
// signal the runner).
import { writeFileSync } from "node:fs"
import { describe, it } from "vitest"
import { startWebConsole } from "../fixture/console.ts"
import { startDev, withDev } from "../fixture/shem-dev.ts"

const CASE = process.env.SHEM_CONSOLE_LEAK_CASE
const record = (recorded: object) =>
  writeFileSync(process.env.SHEM_CONSOLE_LEAK_RECORD!, JSON.stringify({ worker: process.pid, ...recorded }))

describe.runIf(CASE !== undefined)("an owner of a shem dev", () => {
  it(`ends: ${CASE}`, async () => {
    const seed = { counters: 1, carts: 0 }
    if (CASE === "fail") return withDev({ seed }, async (dev) => { record(dev.recorded()); throw new Error("the planted failure") })
    const dev = await startDev({ seed })
    if (CASE === "console") {
      const web = await startWebConsole(dev)
      record({ ...dev.recorded(), web: web.recorded() })
    } else record(dev.recorded())
    await new Promise(() => {})
  }, 600_000)
})

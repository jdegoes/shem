// The planted failure of the "golem actor detail" tier (tickets 335 and 202): skipped unless `$SHEM_CONSOLE_PLANT`
// names this tier, when it fails; or `$SHEM_CONSOLE_PLANT_HANG` names it, when it starts a child that sleeps (its PID
// written to `$SHEM_CONSOLE_PLANT_PIDS`) and waits. An ordinary run skips it.
import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"
import { describe, it } from "vitest"

const TIER = "golem actor detail"
describe.runIf(process.env.SHEM_CONSOLE_PLANT === TIER || process.env.SHEM_CONSOLE_PLANT_HANG === TIER)(`the ${TIER} tier's planted failure`, () => {
  it("fails, or hangs", async () => {
    if (process.env.SHEM_CONSOLE_PLANT_HANG === TIER) {
      const child = spawn("sleep", ["300"], { stdio: "ignore" })
      appendFileSync(process.env.SHEM_CONSOLE_PLANT_PIDS!, `${process.pid} ${child.pid}\n`)
      await new Promise(() => {})
    }
    throw new Error(`the ${TIER} tier's planted failure`)
  }, 600_000)
})

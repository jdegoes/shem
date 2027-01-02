// The planted failure of the parity tier (ticket 335): skipped unless `$SHEM_CONSOLE_PLANT` names this tier, when it
// fails; or `$SHEM_CONSOLE_PLANT_HANG` names it, when it starts a child that sleeps (its PID written to
// `$SHEM_CONSOLE_PLANT_PIDS`) and waits, so a test can stop the run mid-tier. test/integration/test-run.test.ts plants
// each tier in turn; an ordinary run skips it.
import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"
import { describe, it } from "vitest"
import { scaled } from "./web/bounds.ts"

const TIER = "parity"
describe.runIf(process.env.SHEM_CONSOLE_PLANT === TIER || process.env.SHEM_CONSOLE_PLANT_HANG === TIER)(`the ${TIER} tier's planted failure`, () => {
  it("fails, or hangs", async () => {
    if (process.env.SHEM_CONSOLE_PLANT_HANG === TIER) {
      const child = spawn("sleep", ["300"], { stdio: "ignore" })
      appendFileSync(process.env.SHEM_CONSOLE_PLANT_PIDS!, `${process.pid} ${child.pid}\n`)
      await new Promise(() => {})
    }
    throw new Error(`the ${TIER} tier's planted failure`)
  }, scaled(600_000))
})

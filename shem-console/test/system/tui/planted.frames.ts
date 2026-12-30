// The planted failure of the tui tier (ticket 335): skipped unless `$SHEM_CONSOLE_PLANT` names this tier, when it
// fails; or `$SHEM_CONSOLE_PLANT_HANG` names it, when it starts a child that sleeps (its PID written to
// `$SHEM_CONSOLE_PLANT_PIDS`) and waits. test/integration/test-run.test.ts plants each tier in turn.
import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"
import { test } from "bun:test"

const planted = process.env.SHEM_CONSOLE_PLANT === "tui", hang = process.env.SHEM_CONSOLE_PLANT_HANG === "tui"
test.skipIf(!planted && !hang)("the tui tier's planted failure", async () => {
  if (hang) {
    const child = spawn("sleep", ["300"], { stdio: "ignore" })
    appendFileSync(process.env.SHEM_CONSOLE_PLANT_PIDS!, `${process.pid} ${child.pid}\n`)
    await new Promise(() => {})
  }
  throw new Error("the tui tier's planted failure")
}, 600_000)

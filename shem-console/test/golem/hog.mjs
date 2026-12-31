// The memory guard's planted load (test/golem/run.mjs --planted-guard, test/integration/golem-guard.test.ts): a child
// that holds about 256 MiB, touched so it is resident, and its parent, which waits. Neither ends on its own; the
// guard must stop both. Each writes its PID to $SHEM_CONSOLE_PLANT_PIDS so the test can check they are gone.
import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"

if (process.argv[2] === "child") {
  const held = Buffer.alloc(256 * 1024 * 1024, 1)
  appendFileSync(process.env.SHEM_CONSOLE_PLANT_PIDS, `${process.pid}\n`)
  setInterval(() => held[0]++, 1000)
} else {
  appendFileSync(process.env.SHEM_CONSOLE_PLANT_PIDS, `${process.pid}\n`)
  spawn(process.execPath, [import.meta.filename, "child"], { stdio: "inherit" })
  setInterval(() => {}, 1000)
}

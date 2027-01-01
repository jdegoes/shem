// A stand-in for a server that does not stop on SIGTERM (ticket 445): a `shem dev` whose shutdown outlasts the
// fixture's grace under load. Run by test/integration/fixture.test.ts through the fixture's `spawnTethered`. It and a
// child of its own ignore SIGTERM, so only `stopTree`'s SIGKILL ends them. It prints the child's PID once both
// ignore SIGTERM.
import { spawn } from "node:child_process"

process.on("SIGTERM", () => {})
const child = spawn(process.execPath, ["-e", `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("child ready")`], { stdio: ["ignore", "pipe", "inherit"] })
child.stdout.on("data", (b) => { if (String(b).includes("child ready")) console.log(`ready ${child.pid}`) })
setInterval(() => {}, 1000)

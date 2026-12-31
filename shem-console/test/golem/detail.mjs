// Ticket 202: `npm run properties`' "golem actor detail" tier. It runs test/golem/actor-detail.test.ts inside
// code/shem-golem's harness (`node ../shem-golem/scripts/golem-server.mjs --deploy -- node ../shem-console/test/golem/
// vitest.mjs <file>`), a throwaway Golem server of the harness's own, with SHEM_GOLEM_KEEP_LOG set. Afterwards the
// server's log is gzipped into /private/tmp/shem-console-golem/<time>-<pid>-server.log.gz (said on stdout) and the
// copy deleted; it exits with the harness's code, read from the child's own exit.
import { spawn } from "node:child_process"
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import { createGzip } from "node:zlib"

const PACKAGE = join(import.meta.dirname, "..", "..")
const KEPT = "/private/tmp/shem-console-golem"
mkdirSync(KEPT, { recursive: true })
const log = join(KEPT, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-server.log`)
const child = spawn(process.execPath, [
  join(PACKAGE, "..", "shem-golem", "scripts", "golem-server.mjs"), "--deploy", "--",
  "node", "../shem-console/test/golem/vitest.mjs", "test/golem/actor-detail.test.ts", ...process.argv.slice(2)
], { cwd: PACKAGE, stdio: "inherit", env: { ...process.env, SHEM_GOLEM_KEEP_LOG: log } })
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s))
child.on("exit", async (code, signal) => {
  if (existsSync(log)) {
    await pipeline(createReadStream(log), createGzip(), createWriteStream(`${log}.gz`))
    rmSync(log)
    console.log(`[golem actor detail] server log kept: ${log}.gz`)
  } else console.log("[golem actor detail] no server log to keep (the server never started)")
  console.log(`[golem actor detail] harness exited ${code ?? signal}`)
  process.exit(code ?? 1)
})

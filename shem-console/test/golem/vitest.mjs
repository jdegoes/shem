// `npm run golem`'s command inside code/shem-golem's harness (ticket 198): test/golem/run.mjs runs
// `node ../shem-golem/scripts/golem-server.mjs --deploy -- node ../shem-console/test/golem/vitest.mjs`, so a
// throwaway Golem server of the harness's own (its ports, its data directory, its teardown) is started and shem-golem's
// app deployed on it; this runs the console's golem project against it (SHEM_GOLEM_HTTP), in this package, and exits
// with vitest's code. The harness runs its command in shem-golem's folder: this moves back here.
import { spawn } from "node:child_process"
import { join } from "node:path"

const PACKAGE = join(import.meta.dirname, "..", "..")
if (!process.env.SHEM_GOLEM_HTTP) {
  console.error("not ok - golem tier: SHEM_GOLEM_HTTP is not set (run under code/shem-golem's scripts/golem-server.mjs)")
  process.exit(1)
}
const child = spawn(join(PACKAGE, "node_modules", ".bin", "vitest"), ["run", "--project", "golem", ...process.argv.slice(2)], { cwd: PACKAGE, stdio: "inherit" })
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s))
child.on("exit", (code, signal) => process.exit(code ?? (signal === null ? 1 : 1)))

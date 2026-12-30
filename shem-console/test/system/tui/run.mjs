// The TUI system tier's runner: each frames file under `bun test`, by path (OpenTUI's FFI; decision 916), one at a
// time, with its exit code checked.
// `node test/system/tui/run.mjs [--timing]`: the walks, or with --timing the timing files (npm run properties).
import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const timing = process.argv.includes("--timing")
const bun = process.env.SHEM_CONSOLE_BUN ?? "bun"
const files = readdirSync(here).filter((f) => f.endsWith(".frames.ts") && f.includes("-timing") === timing).sort()
if (files.length === 0) { console.error("no frames files"); process.exit(1) }
let failed = 0
for (const f of files) {
  const r = spawnSync(bun, ["test", "--timeout", "120000", join(here, f)], { stdio: "inherit", cwd: join(here, "..", "..", "..") })
  const code = r.error !== undefined ? `did not start (${r.error.message})` : r.status
  console.log(`[tui] ${f}: ${code === 0 ? "passed" : `FAILED (${code})`}`)
  if (code !== 0) failed++
}
process.exit(failed === 0 ? 0 : 1)

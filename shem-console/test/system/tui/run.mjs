// The TUI system tier's runner: each frames file under `bun test`, by path (OpenTUI's FFI; decision 916), one at a
// time, with its exit code checked.
// `node test/system/tui/run.mjs [--timing] [--only <file>]`: the walks, with --timing the timing files (npm run
// properties), with --only one file (test/run.mjs --planted). Imported, it only exports `framesFiles`.
import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))

/** The frames files the runner runs: every `*.frames.ts` here; the timing ones (`-timing`) with --timing, only. */
export const framesFiles = (timing) => readdirSync(here).filter((f) => f.endsWith(".frames.ts") && f.includes("-timing") === timing).sort()

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const timing = process.argv.includes("--timing")
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : undefined
  const bun = process.env.SHEM_CONSOLE_BUN ?? "bun"
  // (OpenTUI's FFI and Bun.Terminal need Bun 1.3.14 or later: say so, rather than fail inside a frames file)
  const NEED = [1, 3, 14]
  const version = spawnSync(bun, ["--version"], { encoding: "utf8" })
  const got = version.error === undefined && version.status === 0 ? version.stdout.trim() : null
  const parts = (got ?? "").split(/[.-]/).slice(0, 3).map(Number)
  const cmp = parts.map((p, i) => p - NEED[i]).find((d) => d !== 0) ?? 0
  if (got === null || parts.length < 3 || parts.some(Number.isNaN) || cmp < 0) {
    console.error(`[tui] the frames need Bun ${NEED.join(".")} or later (${bun}: ${got === null ? `not found${version.error === undefined ? "" : `, ${version.error.message}`}` : got}); install it from https://bun.sh, or name one in $SHEM_CONSOLE_BUN`)
    process.exit(1)
  }
  const files = only === undefined ? framesFiles(timing) : [only]
  if (files.length === 0) { console.error("no frames files"); process.exit(1) }
  let failed = 0
  for (const f of files) {
    // (the preload: no fetch in the frames' process keeps its connection alive, ticket 508)
    const r = spawnSync(bun, ["test", "--timeout", "120000", "--preload", join(here, "..", "..", "fixture", "no-keep-alive.ts"), join(here, f)], { stdio: "inherit", cwd: join(here, "..", "..", "..") })
    const code = r.error !== undefined ? `did not start (${r.error.message})` : r.status
    console.log(`[tui] ${f}: ${code === 0 ? "passed" : `FAILED (${code})`}`)
    if (code !== 0) failed++
  }
  process.exit(failed === 0 ? 0 : 1)
}

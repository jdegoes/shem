// Ticket 518: the Workers runtime (workerd) a test's Miniflare starts keeps its temporary files in a folder of the
// test's own (test/miniflare-temp.mjs), deleted when the test's process exits, not in the runner's TMPDIR. workerd's
// SQLite makes its temporary files (`etilqs_<random>`) in TMPDIR and unlinks each as it opens it; a runtime killed in
// between (`dispose()` kills workerd) left one there, and the runner failed adversarial85.mjs for it.
// - MT-1: the TMPDIR workerd runs with (read from its environment, `ps eww`) is inside a folder the test's temp.mjs
//   made under this process's TMPDIR, not that TMPDIR itself; and that folder is gone once this process has exited
//   (checked by a child process that does the same and exits).
// Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { Miniflare } from "./miniflare-temp.mjs"

/** The TMPDIR of this process's workerd child, from its environment as `ps eww` shows it. */
const workerdTmpdir = () => {
  const kids = execFileSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" }).trim().split("\n").filter(Boolean)
  for (const pid of kids) {
    const line = execFileSync("ps", ["eww", "-o", "command=", "-p", pid], { encoding: "utf8" })
    if (!/workerd/.test(line)) continue
    return / TMPDIR=(\S+)/.exec(line)?.[1] ?? "(none)"
  }
  return undefined
}

if (process.argv[2] === "--child") {
  const mf = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-08-01" })
  await (await mf.dispatchFetch("http://x/")).text()
  console.log(JSON.stringify({ workerd: workerdTmpdir(), mine: tmpdir() }))
  await mf.dispose()
  process.exit(0)
}

let failed = false
try {
  const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--child"], { encoding: "utf8" })
  const { workerd, mine } = JSON.parse(out.trim().split("\n").at(-1))
  const base = mine.replace(/\/+$/, "")
  if (workerd === undefined) throw new Error("no workerd child found")
  if (!workerd.startsWith(`${base}/shem-cf-mf-rt-`)) throw new Error(`workerd ran with TMPDIR ${workerd}, not a folder of the test's own under ${base}`)
  if (existsSync(workerd)) throw new Error(`workerd's TMPDIR ${workerd} is still there after its test's process exited`)
  console.log("ok - MT-1 workerd keeps its temporary files in a folder of the test's own, deleted at its exit")
} catch (e) {
  failed = true
  console.log(`not ok - MT-1 workerd keeps its temporary files in a folder of the test's own, deleted at its exit\n  ${String(e?.message ?? e)}`)
}
process.exit(failed ? 1 : 0)

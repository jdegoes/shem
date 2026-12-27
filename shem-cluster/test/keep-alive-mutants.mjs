// The mutant of ticket 117's keep-alive guard on a runner's HTTP port, applied to a private copy of the built provider
// (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `port-unguarded`: the runner's port without `guardKeepAlive`, Node destroying a connection at its idle timer with
//   a request unread (KAC1: "not an answer").
// The guard's own mutants (closing at once, never closing) are core's (`../shem/test/keep-alive-mutants.mjs`). A control
// runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit
// applies once. Run after `npm run build`: node test/keep-alive-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { KAC1: { test: "dist/test/keep-alive.js", check: "KAC1", style: "tap" } }
const mutants = [
  { name: "port-unguarded", target: "KAC1", file: SRC, edits: [["    guardKeepAlive(server);\n", "\n"]], expect: "not an answer" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - keep-alive mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - keep-alive mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-keep-alive-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "port-unguarded": ["KAC1 a runner's HTTP port answers a request sent on a keep-alive connection as its idle timer runs, after a stall past it"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster keep-alive", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))

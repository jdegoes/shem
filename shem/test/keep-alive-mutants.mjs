// The mutants of ticket 117's keep-alive guard (`internal/keep-alive.ts`), each judged by test/keep-alive.ts (built,
// dist/test/keep-alive.js) in its own words:
// - serve-unguarded: `shem serve`'s server without the guard, Node destroying a connection at its idle timer
//   (KA1: "heard failed ECONNRESET");
// - destroy-at-once: the guard closes the connection as its timer runs, not a turn later, before what came is read
//   (KA1: "heard failed ECONNRESET");
// - never-closed: the guard keeps every connection, idle or not (KA2: "was still open").
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: a mutant of the plain server KA0 builds, which KA1 does not load, must leave
// KA1 passing and be reported not caught.
// Run after `npm run build`: node test/keep-alive-mutants.mjs [--check] [log dir]. Exits 1 when one is not caught or
// does not apply, 2 when the control fails.
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const serve = "dist/src/shem/cli/serve.js"
const guard = "dist/src/shem/internal/keep-alive.js"
const test = "dist/test/keep-alive.js"
const targets = {
  KA1: { test, check: "KA1", style: "tap" },
  KA2: { test, check: "KA2", style: "tap" }
}
const mutants = [
  { name: "serve-unguarded", target: "KA1", file: serve, edits: [["    guardKeepAlive(server);\n", "\n"]], expect: "heard failed ECONNRESET" },
  { name: "destroy-at-once", target: "KA1", file: guard, edits: [["        setImmediate(() => { if (socket.bytesRead === read)\n            socket.destroy(); });", "        if (socket.bytesRead === read)\n            socket.destroy();"]], expect: "heard failed ECONNRESET" },
  { name: "never-closed", target: "KA2", file: guard, edits: [["            socket.destroy(); });", "            void socket; });"]], expect: "was still open" },
  { name: "self-test-plain-server", target: "KA1", file: test, edits: [["req.on(\"end\", () => res.end(\"ok\"))", "req.on(\"end\", () => res.end(\"no\"))"]], expect: "heard failed ECONNRESET", selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - keep-alive mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - keep-alive mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `keep-alive-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "destroy-at-once": ["KA1 shem serve's server answers a request sent on a keep-alive connection as its idle timer runs, after a stall past it"],
  "never-closed": ["KA2 shem serve's server still closes an idle keep-alive connection, at its timeout and a turn, not before"],
  "serve-unguarded": ["KA1 shem serve's server answers a request sent on a keep-alive connection as its idle timer runs, after a stall past it"]
}
process.exit(runBatch({ exact: EXACT, title: "keep-alive", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))

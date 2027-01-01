// The mutants of ticket 464's checks (test/worker-start.ts), applied in a private copy of the package
// (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `unref-at-start`: the worker unreferenced from its start, as ticket 443 made it: one that dies as it loads closes
//   its port, the loop can drain before its exit is told, and the child exits 13 on its unsettled await (WS-1, "without
//   the open's failure naming the worker"; a race, 9 runs of 30 on the console's bundle, so WS-1 runs each mode 10
//   times);
// - `exit-unheard`: a worker's exit fails nothing pending: the open of one that cannot start never settles (WS-1);
// - `error-swallowed`: the worker's error is dropped: the open fails with no word of why (WS-1);
// - `worker-from-file`: in the TypeScript source WS-2 bundles, the worker started from a file beside the code, as
//   ticket 443 started it: the bundle has none, and the host never starts (WS-2);
// - `names-unshimmed`: the worker's source with no `__name` of its own: a bundle keeping names wraps them in a helper
//   defined outside the function, and its worker fails to start (WS-2, keepNames).
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/worker-start-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const WS1 = "WS-1 a store whose worker cannot start fails its open at once with an error naming the worker, and its process ends on its own"
const WS2 = "WS-2 a Cluster host bundled with esbuild into one file, alone in its folder, opens its store and answers its calls"
const JS = "dist/src/shem-cluster.js"
const targets = { ws1: { test: "dist/test/worker-start.js", check: "WS-1", style: "tap" }, ws2: { test: "dist/test/worker-start.js", check: "WS-2", style: "tap" } }
const mutants = [
  { name: "unref-at-start", target: "ws1", file: JS, edits: [["    let ready = false;\n", "    worker.unref();\n    let ready = false;\n"]], expect: "without the open's failure naming the worker" },
  { name: "exit-unheard", target: "ws1", file: JS, edits: [["open = false; for (const p of pending.splice(0))\n        p.resolve(", "open = false; for (const p of pending.slice(0, 0))\n        p.resolve("]], expect: "without the open's failure naming the worker" },
  { name: "error-swallowed", target: "ws1", file: JS, edits: [["    worker.on(\"error\", (e) => { gone = new Error(", "    worker.on(\"error\", (e) => { void new Error("]], expect: "without the open's failure naming the worker" },
  { name: "worker-from-file", target: "ws2", file: "src/shem-cluster.ts",
    edits: [["new Worker(leaseTesting()?.workerSource?.(source) ?? source, { eval: true,", "new Worker(leaseTesting()?.workerSource?.(source) ?? new URL(\"./sqlite-worker.js\", import.meta.url), { eval: leaseTesting()?.workerSource !== undefined,"]],
    expect: "before it was ready" },
  { name: "names-unshimmed", target: "ws2", file: "src/shem-cluster.ts",
    edits: [["const source = `var __name = (f) => f; (${String(sqliteWorker)})()`", "const source = `(${String(sqliteWorker)})()`"]],
    expect: "keepNames: the bundled host exited" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-worker-start-mutants-${process.pid}`)
const EXACT = { "unref-at-start": [WS1], "exit-unheard": [WS1], "error-swallowed": [WS1], "worker-from-file": [WS2], "names-unshimmed": [WS2] }
process.exit(runBatch({ exact: EXACT, title: "cluster worker-start", root, logDir, folders: ["dist", "test", "src", "node_modules/shem", "node_modules/esbuild", "node_modules/@esbuild"], targets, mutants, timeout: 400_000 }))

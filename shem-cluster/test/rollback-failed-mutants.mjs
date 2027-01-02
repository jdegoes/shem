// The mutants of ticket 488's first part (test/rollback-failed.ts), applied to the built source (dist/src) in a private
// copy of the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `rollback-swallowed`: a `ROLLBACK` that fails is swallowed, the connection used on as it was, as before ticket 488
//   (RF-1, RF-2, RF-3: a later write answered ok but not in the file);
// - `conn-reused-after-failed-rollback`: the connection whose `ROLLBACK` failed is kept, not replaced by a fresh one,
//   its transaction still open (RF-1, RF-2, RF-3, in the same words);
// - `discard-heard-as-gone`: the discarded connection's end is told as the connection gone, which stops a runner
//   (ticket 478) though a fresh connection is in its place (RF-1, RF-2, RF-3).
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/rollback-failed-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const RF1 = "RF-1 a transaction's commit"
const RF2 = "RF-2 a write made outside a transaction"
const RF3 = "RF-3 a Store write"
const JS = "dist/src/shem-cluster.js"
const targets = { rf: { test: "dist/test/rollback-failed.js", check: "RF-1", style: "tap" } }
const mutants = [
  {
    name: "rollback-swallowed", target: "rf", file: JS,
    edits: [["    catch (e) {\n        rollbackFailed(db, e);\n    }\n};\n", "    catch (e) {\n    }\n};\n"]],
    expect: "answered ok but is not in the file"
  },
  {
    name: "conn-reused-after-failed-rollback", target: "rf", file: JS,
    edits: [
      ["                await old.discard(why);\n", "                await Promise.resolve();\n"],
      ["                        const c = await workerConn(path, BUSY_TIMEOUT);\n                        filePragmas(c);\n                        cur = c;\n",
        "                        const c = old;\n                        cur = c;\n"]
    ],
    expect: "answered ok but is not in the file"
  },
  {
    name: "discard-heard-as-gone", target: "rf", file: JS,
    edits: [["        if (discarded.has(c) || c !== cur || goneWhy !== undefined)\n", "        if (goneWhy !== undefined)\n"]],
    expect: "heard as gone"
  }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-rollback-failed-mutants-${process.pid}`)
const EXACT = { "rollback-swallowed": [RF1, RF2, RF3], "conn-reused-after-failed-rollback": [RF1, RF2, RF3], "discard-heard-as-gone": [RF1, RF2, RF3] }
process.exit(runBatch({ exact: EXACT, title: "cluster rollback-failed", root, logDir, folders: ["dist", "test", "src", "node_modules/shem"], targets, mutants, timeout: 400_000 }))

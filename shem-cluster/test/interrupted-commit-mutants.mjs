// The mutants of ticket 554 (test/interrupted-commit.ts), applied to the built source (dist/src) in a private copy of
// the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `rollback-in-continuation`: a write made alone rolls its failed `COMMIT` back, and lets its turn go, in the fiber's
//   continuation, as before ticket 554, which its interrupted caller never runs (IC-1: a later statement answered ok
//   but not in the file);
// - `rollback-in-promise`: the rollback made in the commit promise's failure handler, not as the failure is answered:
//   work waiting for the connection is made first, inside the transaction the failure left open (IC-1, the same words).
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/interrupted-commit-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const IC1 = "IC-1 a write made alone, its caller interrupted while its COMMIT is in flight and the COMMIT failed"
const JS = "dist/src/shem-cluster.js"
const ALONE = `                    const committed = db.later("COMMIT", () => { rollbackOrDiscard(db); }).then(() => { turn.released(); return undefined; }, (e) => { turn.released(); return { e }; });
                    return Effect.flatMap(Effect.promise(() => committed), (r) => r === undefined ? Effect.succeed(a) : Effect.fail(failed(r.e)));
`
const targets = { ic: { test: "dist/test/interrupted-commit.js", check: "IC-1", style: "tap" } }
const mutants = [
  {
    name: "rollback-in-continuation", target: "ic", file: JS,
    edits: [[ALONE, `                    const committed = db.later("COMMIT").then(() => undefined, (e) => ({ e }));
                    return Effect.flatMap(Effect.promise(() => committed), (r) => { if (r !== undefined) rollbackOrDiscard(db); turn.released(); return r === undefined ? Effect.succeed(a) : Effect.fail(failed(r.e)); });
`]],
    expect: "answered ok but is not in the file"
  },
  {
    name: "rollback-in-promise", target: "ic", file: JS,
    edits: [[ALONE, `                    const committed = db.later("COMMIT").then(() => { turn.released(); return undefined; }, (e) => { rollbackOrDiscard(db); turn.released(); return { e }; });
                    return Effect.flatMap(Effect.promise(() => committed), (r) => r === undefined ? Effect.succeed(a) : Effect.fail(failed(r.e)));
`]],
    expect: "answered ok but is not in the file"
  }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-interrupted-commit-mutants-${process.pid}`)
const EXACT = { "rollback-in-continuation": [IC1], "rollback-in-promise": [IC1] }
process.exit(runBatch({ exact: EXACT, title: "cluster interrupted-commit", root, logDir, folders: ["dist", "test", "src", "node_modules/shem"], targets, mutants, timeout: 400_000 }))

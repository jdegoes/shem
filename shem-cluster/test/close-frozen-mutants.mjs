// The mutants of the bounded close (tickets 176 and 118 F2), applied to a private copy of the built provider
// (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `close-unbounded`: the close under no deadline again, as before ticket 176 (CB1: "the close did not end within");
// - `forked-before-close`: the deadline heeded only by fibers forked once it is set, so Effect Cluster's loops, forked
//   as the runner was built, and every fiber of the close's first steps wait on the file as before (CB1: "the close did not
//   end within");
// - `refusal-skips-then`: a wait refused at ask past the deadline no longer runs its `then`, so a borrower waiting to be
//   given the connection back never gives the lender its own back, and the lender hangs in its pause, uninterruptibly
//   (found while making the deadline). The claim it breaks is that a lender gets back the connection it lent: a
//   refusal that skips its continuation leaves the lender hanging, whoever the lender is. Its words were "the close
//   did not end within" while the lender was a statement of the close. CB1's lender is now its own plain write in the
//   runner's context, made before the deadline is set so a borrower is there whatever the load (ticket 457), and a
//   statement there ends within the close's bound, so the words name the lender (CB1: "a lender of the connection did
//   not end within");
// - `release-per-shard-past-deadline`: past the deadline, each shard's release asks its statement again, to be refused,
//   and each costs a fixed 30 ms of the event loop's time (a busy wait as its statement is made), standing in for the
//   full suite's load: f123g's 300 refusals, about 31 ms each of building and printing an error, held its close 9.3 s
//   past the deadline (2026-12-27). A sleep instead does not stand in for it: Effect Cluster releases its shards
//   together, so sleeps overlap where CPU time adds up. Caught by the per-shard term, judged by itself (CB1: "a
//   shard's release asked a statement past the deadline"), not by the whole bound, whose other terms (12 s with F2's
//   termination timeout) would hide 300 times 30 ms.
// - `refused-turn-dies`: a turn whose write the close refuses dying of it again, as before F2's fix, so the close waits
//   out Effect Cluster's termination timeout for its entity, past CB2's bound, which has no such term (CB2: "the close
//   did not end within"). Effect Cluster either restarts the entity (a restart pending at the drain) or, the death
//   coming once the provider's close has begun, neither restarts nor ends it (ticket 306); either way the close
//   overruns, so the overrun is the words, not the restart (f2fix-check3).
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/close-frozen-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { CB1: { test: "dist/test/close-frozen.js", check: "CB1", style: "tap" }, CB2: { test: "dist/test/close-entity.js", check: "CB2", style: "tap" } }
const mutants = [
  { name: "close-unbounded", target: "CB1", file: SRC, edits: [["if (cell === undefined || cell.at !== undefined)", "if (true)"]],
    expect: "the close did not end within" },
  { name: "forked-before-close", target: "CB1", file: SRC, edits: [
    ["const heeds = (_cell, _fiber) => true;", "const heeds = (_cell, _fiber) => Number(_fiber.id) > _cell.floor;"],
    ["    cell.ms = ms;", "    cell.ms = ms; cell.floor = Number(Effect.runFork(Effect.void).id);"]],
    expect: "the close did not end within" },
  { name: "refusal-skips-then", target: "CB1", file: SRC, edits: [["if (closePast(h.cell, h.fiber)) {\n            then();\n", "if (closePast(h.cell, h.fiber)) {\n"]],
    expect: "a lender of the connection did not end within" },
  { name: "release-per-shard-past-deadline", target: "CB1", file: SRC, edits: [
    ["            if (yield* pastDeadline) {\n                sayPast(\"its shards\");\n                return;\n            }\n", ""],
    ["        if (releases === batch)\n            releases = undefined;\n        return sql.unsafe(`delete from cluster_locks where address = ? and shard_id in", "        if (releases === batch)\n            releases = undefined;\n        { const t = performance.now() + 30; while (performance.now() < t) {} }\n        return sql.unsafe(`delete from cluster_locks where address = ? and shard_id in"]],
    expect: "a shard's release asked a statement past the deadline" },
  { name: "refused-turn-dies", target: "CB2", file: SRC, edits: [["(cause) => refusedByClose(cause) ? Effect.never", "(cause) => false ? Effect.never"]],
    expect: "the close did not end within" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-close-frozen-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const CB1 = "CB1 a runner's close ends within its bound while a stopped process holds the file's write lock, and says what it left"
const CB2 = "CB2 a runner's close ends within its bound, its entity not restarted, while an entity's turn waits on a write a stopped process holds back, refused at the deadline"
const EXACT = {
  "close-unbounded": [CB1],
  "forked-before-close": [CB1],
  "refusal-skips-then": [CB1],
  "release-per-shard-past-deadline": [CB1],
  // (CB2 alone in its file: f2fix-check4, under the lock, 2026-12-28)
  "refused-turn-dies": [CB2]
}
process.exit(runBatch({ exact: EXACT, title: "cluster close-frozen", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))

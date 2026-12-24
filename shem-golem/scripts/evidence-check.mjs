// That a failed run keeps its checks' evidence (ticket 32, the coordinator's ruling of 2026-12-21): golem-server.mjs,
// as a run starts it, runs a command that writes evidence through scripts/evidence.mjs (a file, and one in a folder)
// and then fails; the run's kept directory (its "failed run kept: <dir>" line) holds both, byte for byte. Then a
// passing command keeps nothing. Mutant `evidence-not-kept` (a copy of golem-server.mjs without the line that copies
// SHEM_GOLEM_EVIDENCE into the kept directory, beside it in scripts/ so that its imports resolve, removed after):
// the kept directory lacks the evidence, and the check must say so. Each run starts a Golem server of its own (golem-
// server.mjs), so it runs in test.sh's setup part, beside golem-version's mutants.
//   node scripts/evidence-check.mjs
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every process is bounded.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const D = join(dirname(fileURLToPath(import.meta.url)), "..")
const SERVER = join(D, "scripts", "golem-server.mjs")
/** A server's start and stop around a command that does next to nothing (golem-server's START_BOUND is 300 s). */
const RUN_BOUND = 360_000
const COPY_LINE = /^.*cpSync\(evidence, join\(to, "evidence"\).*\n/m
let failed = false
const say = (ok, name, detail) => { console.log(`${ok ? "ok" : "not ok"} - ${name}${detail ? `: ${detail}` : ""}`); if (!ok) failed = true }

// (the command: two pieces of evidence, then a failure of its own, as a check's would be)
const body = 'import { writeEvidence } from "./scripts/evidence.mjs"; writeEvidence("ev-check", "slice", { n: 1, entries: ["a", "b"] }); '
  + 'writeEvidence("ev-check", "steps.txt", "step 1: 12 ms\\nstep 2: 34 ms\\n"); console.log("not ok - ev-check: failed on purpose")'
const failing = ["node", "--input-type=module", "-e", body]
const expected = { "ev-check-slice.json": JSON.stringify({ n: 1, entries: ["a", "b"] }, null, 1), "ev-check-steps.txt": "step 1: 12 ms\nstep 2: 34 ms\n" }

/** golem-server.mjs (or `server`) running `command`: its exit, its output and the kept directory it names, if any. */
const runUnder = (server, command) => {
  const r = spawnSync(process.execPath, [server, "--", ...command], { cwd: D, encoding: "utf8", timeout: RUN_BOUND, maxBuffer: 64 * 1024 * 1024 })
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`
  const kept = /failed run kept: (\S+)/.exec(out)?.[1]
  return { status: r.status, out, kept, timedOut: r.error?.code === "ETIMEDOUT" }
}
/** What of `expected` is missing or differs in `kept`'s evidence/ folder, said; empty when all is there. */
const missing = (kept) => Object.entries(expected).flatMap(([n, text]) => {
  const at = join(kept, "evidence", n)
  if (!existsSync(at)) return [`${n} not in ${join(kept, "evidence")}`]
  return readFileSync(at, "utf8") === text ? [] : [`${n} differs`]
})

{
  const r = runUnder(SERVER, failing)
  const why = r.timedOut ? `golem-server did not end within ${RUN_BOUND} ms` : r.status === 0 ? "the run passed, though its command said not ok"
    : r.kept === undefined ? `no "failed run kept" line: ${r.out.trim().split("\n").slice(-3).join(" | ").slice(0, 300)}` : missing(r.kept).join("; ")
  say(why === "", "evidence-kept: a failed run's kept directory holds what its checks wrote to SHEM_GOLEM_EVIDENCE", why === "" ? `in ${join(r.kept, "evidence")}` : why)
  if (r.kept) rmSync(r.kept, { recursive: true, force: true })
}
{
  const r = runUnder(SERVER, ["node", "-e", 'console.log("ok - ev-check: passes")'])
  say(r.status === 0 && r.kept === undefined, "evidence-passing-run: a passing run keeps no directory", r.status === 0 && r.kept === undefined ? "" : `exit ${r.status}, kept ${r.kept}`)
}
{
  // (the mutant: a copy without the copy line; the check above, run on it, must fail by name)
  const source = readFileSync(SERVER, "utf8")
  if (!COPY_LINE.test(source)) say(false, "evidence mutant evidence-not-kept", "golem-server.mjs has no line copying the evidence: the mutant has nothing to remove")
  else {
    const copy = join(D, "scripts", `golem-server-evidence-mutant-${process.pid}.mjs`)
    writeFileSync(copy, source.replace(COPY_LINE, ""))
    try {
      const r = runUnder(copy, failing)
      const lost = r.kept !== undefined && missing(r.kept).length === Object.keys(expected).length
      say(lost, "evidence mutant evidence-not-kept caught", lost ? missing(r.kept).join("; ") : `not caught: exit ${r.status}, kept ${r.kept}, ${r.kept ? missing(r.kept).join("; ") || "everything kept" : ""}`)
      if (r.kept) rmSync(r.kept, { recursive: true, force: true })
    } finally { rmSync(copy, { force: true }) }
  }
}
process.exit(failed ? 1 : 0)

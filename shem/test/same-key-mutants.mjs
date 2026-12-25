// The mutants of the same-key law on memory and SQLite (decision 714: the key a caller gives is one call per (actor,
// method, key) within the receipt retention), each applied to the built code and judged by test/same-key.ts:
// - unmarked: memory and SQLite send a call's invoke without `keyed` (dist/src/shem/internal/local.js's `open`), so
//   the actor runs it again: SK1 memory effect and SK1 sqlite http hear a second run after the end.
// - retry-runs: the actor does not look for a kept call (dist/src/shem/internal/host.js's `receive`): SK2 memory
//   effect finds two watches open.
// - attached-unanswered: a retry attached to a running call is told nothing after it attached (host.js's `answer`):
//   SK2 sqlite effect's attached watch never ends.
// - runtime-retry-runs: TestRuntime does not look for a kept call (dist/src/shem/internal/runtime.js's `invokeFor`):
//   SKR1 hears a second run after the end.
// - runtime-first-left-interrupts: TestRuntime interrupts a kept call whose first caller goes away though another is
//   attached (runtime.js's `interrupt`): SKR6's release finds no watch open.
// - runtime-attached-untold: TestRuntime tells the calls attached to a kept call nothing of its end (runtime.js's
//   `keptEnd`): SKR2's attached watch hears no end.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: the snapshot-undecodable path not telling a
// retry attached to an open call (host.js's `refuse`), which no SK check reaches, must be reported not caught.
// Run after `npm run build` (npm test does): node test/same-key-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `same-key-mutants-${process.pid}`)
const test = "dist/test/same-key.js"
const targets = {
  sk1Memory: { test, check: "SK1 memory effect:", style: "tap" },
  sk1Sqlite: { test, check: "SK1 sqlite http:", style: "tap" },
  sk2Memory: { test, check: "SK2 memory effect:", style: "tap" },
  sk2Sqlite: { test, check: "SK2 sqlite effect:", style: "tap" },
  skr1: { test, check: "SKR1 TestRuntime:", style: "tap" },
  skr2: { test, check: "SKR2 TestRuntime:", style: "tap" },
  skr6: { test, check: "SKR6 TestRuntime:", style: "tap" }
}
const LOCAL = "dist/src/shem/internal/local.js", HOST = "dist/src/shem/internal/host.js", RUNTIME = "dist/src/shem/internal/runtime.js"
const unmark = [["...(keyed ? { keyed: retention ?? this.receiptRetention } : {}) };", "...({}) };"]]
const mutants = [
  { name: "unmarked-memory", target: "sk1Memory", file: LOCAL, edits: unmark, expect: "the kept end, not a second run" },
  { name: "unmarked-sqlite", target: "sk1Sqlite", file: LOCAL, edits: unmark, expect: "the kept end, not a second run" },
  { name: "retry-runs", target: "sk2Memory", file: HOST, edits: [["if (wire.keyed !== undefined && this.retried(wire))", "if (false && this.retried(wire))"]], expect: "attached to it rather than run it again" },
  { name: "runtime-retry-runs", target: "skr1", file: RUNTIME, edits: [["if (kk !== undefined && this.retried(kk, h.id))", "if (false && this.retried(kk, h.id))"]], expect: "the same key after the end: the kept end, not a second run" },
  { name: "runtime-first-left-interrupts", target: "skr6", file: RUNTIME, edits: [["if (k !== undefined && k.end === undefined && k.attached.length > 0) {", "if (false) {"]], expect: "its first caller gone, the call ran on for the one attached" },
  { name: "runtime-attached-untold", target: "skr2", file: RUNTIME, edits: [["for (const a of k.attached.splice(0)) {", "for (const a of k.attached.splice(0).slice(1)) {"]], expect: "both hear the one end" },
  { name: "attached-unanswered", target: "sk2Sqlite", file: HOST, edits: [["            this.transport.send(a.caller, { ...w, handle: a.handle });\n", "            void a;\n"]], expect: "the attached watch's end: waited for ever" },
  { name: "self-test-refuse-untold", target: "sk2Memory", file: HOST, edits: [["transport.send(a.caller, { t: \"end\", handle: a.handle, exit, toCaller: true });", "void a;"]], expect: "attached to it rather than run it again", selfTest: true }
]
process.exit(runBatch({ title: "same-key", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))

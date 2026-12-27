// The mutants of the same-key law on memory and SQLite (decision 714: the key a caller gives is one call per (actor,
// method, key) within the callee's window, decision 780), each applied to the built code and judged by test/same-key.ts:
// - unmarked: memory and SQLite send a call's invoke without `scope` (dist/src/shem/internal/local.js's `open`), so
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
// - trigger-unmarked: a trigger's invoke sent without `scope: ""` (local.js's `fire`): SK7 memory effect hears it run
//   again (ticket 141).
// - timer-unmarked: a timed call's invoke kept without `scope: ""` (local.js's `invokeAt`): SK8 sqlite effect counts
//   two runs.
// - router-trigger-unmarked: `Http.handler` hands a trigger with an `Idempotency-Key` on as not given (Http.js's
//   `fire`): SK7 sqlite header hears it run again.
// - client-trigger-unmarked: `Http.provider` sends a trigger's given key as `Shem-Key` (Http.js's `trigger`): SK7
//   memory http hears it run again.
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
  skr6: { test, check: "SKR6 TestRuntime:", style: "tap" },
  sk7Memory: { test, check: "SK7 memory effect:", style: "tap" },
  sk7Header: { test, check: "SK7 sqlite header:", style: "tap" },
  sk7Http: { test, check: "SK7 memory http:", style: "tap" },
  sk8Sqlite: { test, check: "SK8 sqlite effect:", style: "tap" }
}
const LOCAL = "dist/src/shem/internal/local.js", HOST = "dist/src/shem/internal/host.js", RUNTIME = "dist/src/shem/internal/runtime.js", HTTP = "dist/src/shem/Http.js"
const unmark = [['replyTo: { kind: "client", id: handle }, ...(keyed ? { scope: "" } : {}) };', 'replyTo: { kind: "client", id: handle } };']]
const mutants = [
  { name: "unmarked-memory", target: "sk1Memory", file: LOCAL, edits: unmark, expect: "the kept end, not a second run" },
  { name: "unmarked-sqlite", target: "sk1Sqlite", file: LOCAL, edits: unmark, expect: "the kept end, not a second run" },
  { name: "retry-runs", target: "sk2Memory", file: HOST, edits: [["if (rk !== undefined && this.retried(wire, rk, wire.sent ?? Number.POSITIVE_INFINITY))", "if (false)"]], expect: "attached to it rather than run it again" },
  { name: "runtime-retry-runs", target: "skr1", file: RUNTIME, edits: [["if (kk !== undefined && this.retried(kk, h.id))", "if (false && this.retried(kk, h.id))"]], expect: "the same key after the end: the kept end, not a second run" },
  { name: "runtime-first-left-interrupts", target: "skr6", file: RUNTIME, edits: [["if (k !== undefined && k.end === undefined && k.attached.length > 0) {", "if (false) {"]], expect: "its first caller gone, the call ran on for the one attached" },
  { name: "runtime-attached-untold", target: "skr2", file: RUNTIME, edits: [["for (const a of k.attached.splice(0)) {", "for (const a of k.attached.splice(0).slice(1)) {"]], expect: "both hear the one end" },
  { name: "attached-unanswered", target: "sk2Sqlite", file: HOST, edits: [["            this.transport.send(a.caller, { ...w, handle: a.handle });\n", "            void a;\n"]], expect: "the attached watch's end: waited for ever" },
  { name: "trigger-unmarked", target: "sk7Memory", file: LOCAL, edits: [["replyTo: { kind: \"void\" }, ...(keyed ? { scope: \"\" } : {}) };", "replyTo: { kind: \"void\" } };"]], expect: "a call with the triggers' key" },
  { name: "timer-unmarked", target: "sk8Sqlite", file: LOCAL, edits: [["argument: encode(m.schemas.argument, argument), key, replyTo: { kind: \"void\" }, ...(keyed ? { scope: \"\" } : {}) }, at, done, timer);", "argument: encode(m.schemas.argument, argument), key, replyTo: { kind: \"void\" } }, at, done, timer);"]], expect: "two timed calls with one key: one ran" },
  { name: "router-trigger-unmarked", target: "sk7Header", file: HTTP, edits: [["provider.trigger(d, id, { _tag: method, argument }, at, k, keyGiven)", "provider.trigger(d, id, { _tag: method, argument }, at, k, false)"]], expect: "a call with the triggers' key" },
  { name: "client-trigger-unmarked", target: "sk7Http", file: HTTP, edits: [["key ?? fresh(), at, true, undefined, keyed === true && key !== undefined)", "key ?? fresh(), at, true, undefined, false)"]], expect: "a call with the triggers' key" },
  { name: "self-test-refuse-untold", target: "sk2Memory", file: HOST, edits: [["transport.send(a.caller, { t: \"end\", handle: a.handle, exit, toCaller: true });", "void a;"]], expect: "attached to it rather than run it again", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "attached-unanswered": ["SK2 memory effect", "SK2 memory http", "SK2 sqlite effect", "SK2 sqlite http"],
  "client-trigger-unmarked": ["SK7 memory http", "SK7 sqlite http", "SK8 memory http", "SK8 sqlite http"],
  "retry-runs": ["SK1 memory effect", "SK1 memory header", "SK1 memory http", "SK1 sqlite effect", "SK1 sqlite header", "SK1 sqlite http", "SK2 memory effect", "SK2 memory http", "SK2 sqlite effect", "SK2 sqlite http", "SK4 memory effect", "SK4 memory header", "SK4 memory http", "SK4 sqlite effect", "SK4 sqlite header", "SK4 sqlite http", "SK6 memory", "SK6 sqlite", "SK7 memory effect", "SK7 memory header", "SK7 memory http", "SK7 sqlite effect", "SK7 sqlite header", "SK7 sqlite http", "SK8 memory effect", "SK8 memory header", "SK8 memory http", "SK8 sqlite effect", "SK8 sqlite header", "SK8 sqlite http"],
  "router-trigger-unmarked": ["SK7 memory header", "SK7 memory http", "SK7 sqlite header", "SK7 sqlite http", "SK8 memory header", "SK8 memory http", "SK8 sqlite header", "SK8 sqlite http"],
  "runtime-attached-untold": ["SKR2 TestRuntime", "SKR6 TestRuntime"],
  "runtime-first-left-interrupts": ["SKR6 TestRuntime"],
  "runtime-retry-runs": ["SKR1 TestRuntime", "SKR2 TestRuntime", "SKR4 TestRuntime", "SKR5 TestRuntime", "SKR6 TestRuntime"],
  "timer-unmarked": ["SK8 memory effect", "SK8 memory header", "SK8 memory http", "SK8 sqlite effect", "SK8 sqlite header", "SK8 sqlite http"],
  "trigger-unmarked": ["SK7 memory effect", "SK7 memory header", "SK7 memory http", "SK7 sqlite effect", "SK7 sqlite header", "SK7 sqlite http"],
  "unmarked-memory": ["SK1 memory effect", "SK1 memory header", "SK1 memory http", "SK1 sqlite effect", "SK1 sqlite header", "SK1 sqlite http", "SK2 memory effect", "SK2 memory http", "SK2 sqlite effect", "SK2 sqlite http", "SK4 memory effect", "SK4 memory header", "SK4 memory http", "SK4 sqlite effect", "SK4 sqlite header", "SK4 sqlite http", "SK6 memory", "SK6 sqlite", "SK7 memory effect", "SK7 memory header", "SK7 memory http", "SK7 sqlite effect", "SK7 sqlite header", "SK7 sqlite http"],
  "unmarked-sqlite": ["SK1 memory effect", "SK1 memory header", "SK1 memory http", "SK1 sqlite effect", "SK1 sqlite header", "SK1 sqlite http", "SK2 memory effect", "SK2 memory http", "SK2 sqlite effect", "SK2 sqlite http", "SK4 memory effect", "SK4 memory header", "SK4 memory http", "SK4 sqlite effect", "SK4 sqlite header", "SK4 sqlite http", "SK6 memory", "SK6 sqlite", "SK7 memory effect", "SK7 memory header", "SK7 memory http", "SK7 sqlite effect", "SK7 sqlite header", "SK7 sqlite http"]
}
process.exit(runBatch({ exact: EXACT, title: "same-key", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))

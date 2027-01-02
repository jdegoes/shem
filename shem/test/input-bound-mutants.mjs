// The mutants of ticket 111's input bound on memory and SQLite, each judged by test/input-bound.ts (built,
// dist/test/input-bound.js) in its own words ("the bounds leave it": the caller took more than the bounds let it):
// - caller-unbounded: a caller in Effect code sends as its input comes, its port's `applied` ignored (IB1);
// - streams-unbounded: an actor's turn never waits for room on a stream between actors, its input to a request or its
//   output to an actor calling it (IB2);
// - taken-at-delivery: an element sent to a function run counts as applied once delivered, not once the run takes it
//   (IB3);
// - body-unbounded: `Http.provider` puts each element in the request's body as it comes, not as fetch reads it (IB9);
// - read-never-wakes: a caller's read never tells the turns waiting for its room, so once it holds the bound the call
//   stops: judged by progress, not a wall ("made no progress": ticket 590, IB1).
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: a mutant of what a stream's end lets go, which IB1 (no stream between
// actors) does not meet, must leave IB1 passing and be reported not caught.
// Run after `npm run build`: node test/input-bound-mutants.mjs [--check] [log dir]. Exits 1 when one is not caught or
// does not apply, 2 when the control fails.
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const forms = "dist/src/shem/internal/forms.js"
const local = "dist/src/shem/internal/local.js"
const http = "dist/src/shem/Http.js"
const test = "dist/test/input-bound.js"
const targets = {
  IB1: { test, check: "IB1", style: "tap" },
  IB2: { test, check: "IB2", style: "tap" },
  IB3: { test, check: "IB3", style: "tap" },
  IB9: { test, check: "IB9", style: "tap" }
}
const expect = "the bounds leave it"
const mutants = [
  { name: "caller-unbounded", target: "IB1", file: forms, edits: [["const bounded = port.applies === true;", "const bounded = false;"]], expect },
  { name: "streams-unbounded", target: "IB2", file: local, edits: [["const s = this.streams.get(key);\n        if (s === undefined)\n            return true;", "const s = this.streams.get(key);\n        if (s === undefined || s !== undefined)\n            return true;"]], expect },
  { name: "taken-at-delivery", target: "IB3", file: local, edits: [["port.send(wire.value, a === undefined ? undefined : () => { this.notices.push(a); this.notify(); });", "port.send(wire.value, undefined);"], ["                        if (a !== undefined)\n                            this.acks.delete(wire);\n", ""]], expect },
  { name: "body-unbounded", target: "IB9", file: http, edits: [["hasRoom() || controller.signal.aborted ? Effect.void", "true ? Effect.void"]], expect },
  { name: "read-never-wakes", target: "IB1", file: local, edits: [["u.chars -= u.sizes.shift();\n        this.roomChanged(handle);", "u.chars -= u.sizes.shift();"]], expect: "made no progress" },
  { name: "self-test-stream-end", target: "IB1", file: local, edits: [["if (this.streams.delete(key))\n                this.roomChanged(key);", "void key;"]], expect, selfTest: true }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `input-bound-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "body-unbounded": ["IB9 a caller in Effect code over Http.provider takes from its input only as the request's body is read"],
  "caller-unbounded": ["IB1 memory", "IB2 memory", "IB3 memory", "IB4 SQLite", "IB5 SQLite", "IB6 SQLite", "IB8 Http.handler reads a request's body only as its call has room", "IB9 a caller in Effect code over Http.provider takes from its input only as the request's body is read"],
  "streams-unbounded": ["IB2 memory", "IB3 memory", "IB5 SQLite", "IB6 SQLite"],
  "read-never-wakes": ["IB1 memory", "IB2 memory", "IB3 memory", "IB4 SQLite", "IB5 SQLite", "IB6 SQLite", "IB9 a caller in Effect code over Http.provider takes from its input only as the request's body is read"],
  "taken-at-delivery": ["IB3 memory", "IB6 SQLite"]
}
process.exit(runBatch({ exact: EXACT, title: "input-bound", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 600_000 }))

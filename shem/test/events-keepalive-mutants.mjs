// Mutants of ticket 561's keep-alive, each caught by the check in test/events-keepalive.ts that owns it:
// - no-keepalive: `?events` never arms its keep-alive (dist/src/shem/Http.js, as on main): EK2's idle stream on
//   memory sends no byte.
// - clock-not-restarted: a line sent leaves the keep-alive's clock running (no `hush`): EK4 sees a keep-alive sooner
//   than the interval after a line.
// - bound-60s: EVENTS_KEEPALIVE is 60 s (dist/src/shem/internal/bounds.js), a proxy's own idle limit: EK1.
// - cli-takes-blanks: the CLI's line source takes blank lines (dist/src/shem/cli/events.js): EK5's `shem events`.
// - mcp-takes-blanks: the MCP server's events tool takes blank lines (dist/src/shem/cli/mcp.js): EK6.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: the keep-alive's comment changed, which no EK
// check reads, must be reported not caught.
// Run after `npm run build` (npm test does): node test/events-keepalive-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `events-keepalive-mutants-${process.pid}`)
const test = "dist/test/events-keepalive.js"
const targets = {
  ek1: { test, check: "EK1", style: "seq" }, ek2: { test, check: "EK2", style: "seq" }, ek4: { test, check: "EK4", style: "seq" },
  ek5: { test, check: "EK5", style: "seq" }, ek6: { test, check: "EK6", style: "seq" }
}
const HTTP = "dist/src/shem/Http.js"
const mutants = [
  { name: "no-keepalive", target: "ek2", file: HTTP, edits: [["const arm = () => { quiet = setTimeout(() => { quiet = undefined; send(blank); }, keepAlive); };", "const arm = () => { };"]], expect: "an idle ?events on memory, a keep-alive: not within" },
  { name: "clock-not-restarted", target: "ek4", file: HTTP, edits: [["                    hush();\n                    try {\n                        controller.enqueue(bytes);", "                    try {\n                        controller.enqueue(bytes);"]], expect: "the clock did not restart" },
  { name: "bound-60s", target: "ek1", file: "dist/src/shem/internal/bounds.js", edits: [["export const EVENTS_KEEPALIVE = 15_000;", "export const EVENTS_KEEPALIVE = 60_000;"]], expect: "EVENTS_KEEPALIVE is 15 s" },
  { name: "cli-takes-blanks", target: "ek5", file: "dist/src/shem/cli/events.js", edits: [["                if (l.trim() !== \"\") {\n                    const n = take(l);", "                if (true) {\n                    const n = take(l);"]], expect: "shem events" },
  { name: "mcp-takes-blanks", target: "ek6", file: "dist/src/shem/cli/mcp.js", edits: [["for (const l of lines.filter((x) => x.trim() !== \"\")) {", "for (const l of lines) {"]], expect: "the MCP server's events" },
  { name: "self-test-comment", target: "ek2", file: HTTP, edits: [["const blank = encoder.encode(\"\\n\");", "const blank = encoder.encode(\"\\n\"); /* the keep-alive */"]], expect: "a keep-alive: not within", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
const CHECKS = [
  "EK1 an idle ?events sends its keep-alive after 15 s of silence (EVENTS_KEEPALIVE), inside the 15 to 30 s the ticket sets and a quarter of a proxy's 60 s",
  "EK2 an idle ?events on memory sends a blank line once silent 300 ms (the interval shortened), and only blank lines",
  "EK3 an idle ?events on SQLite sends a blank line once silent 300 ms, and only blank lines",
  "EK4 a keep-alive comes only once the stream has been silent the interval since its last line; a stream scoped to one actor keeps its keep-alives while another actor's events, which it leaves out, go by",
  "EK5 shem events --url prints the events after two keep-alives and no keep-alive as an event",
  "EK6 the MCP server's events tool answers the events after two keep-alives, none taken for an event or for a line that is no event"
]
const EXACT = { "no-keepalive": CHECKS.slice(1), "clock-not-restarted": CHECKS.slice(3), "bound-60s": CHECKS, "cli-takes-blanks": CHECKS.slice(4), "mcp-takes-blanks": CHECKS.slice(5) }
process.exit(runBatch({ exact: EXACT, title: "events-keepalive", root, logDir, folders: ["dist", "test", "bin"], targets, mutants, timeout: 300_000 }))

// The mutants of Shem's long-lived requests (tickets 562 to 564), each applied to the built code and judged by
// test/long-fetch.ts, whose seam shortens undici's global limits so a request sent with them is cut within the test:
// - global-dispatcher: `longFetch` sends with Node's global dispatcher, undici's limits and all, as before the fix
//   (dist/src/shem/internal/fetch.js): LF1's plain and long requests are cut alike.
// - limits-kept: the dispatcher keeps undici's 300 s header limit (fetch.js): LF1 finds a limit of its own.
// - front-plain-fetch: `shem dev`'s front relays with plain `fetch` (dist/src/shem/cli/versions.js, ticket 564): LF3's
//   late answer is cut there.
// - cli-plain-fetch: the CLI sends its `--url` requests with plain `fetch` (dist/src/shem/cli/transport.js, ticket 562):
//   LF5's `shem call --url` on a late answer fails.
// - node-entry-plain-fetch: `shem/node` exports plain `fetch` as `longFetch` (dist/src/shem/node.js, ticket 563):
//   LF8's `Http.provider` call on a late answer fails.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: the relay's comment changed, which no LF check
// reads, must be reported not caught.
// Run after `npm run build` (npm test does): node test/long-fetch-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `long-fetch-mutants-${process.pid}`)
const test = "dist/test/long-fetch.js"
const targets = { lf1: { test, check: "LF1", style: "seq" }, lf3: { test, check: "LF3", style: "seq" }, lf5: { test, check: "LF5", style: "seq" }, lf8: { test, check: "LF8", style: "seq" } }
const FETCH = "dist/src/shem/internal/fetch.js"
const VERSIONS = "dist/src/shem/cli/versions.js"
const mutants = [
  { name: "global-dispatcher", target: "lf1", file: FETCH, edits: [["fetch(input, { ...init, dispatcher: dispatcher() })", "fetch(input, init)"]], expect: "longFetch /late was cut: UND_ERR_HEADERS_TIMEOUT" },
  { name: "limits-kept", target: "lf1", file: FETCH, edits: [["export const LIMITS = { headersTimeout: 0, bodyTimeout: 0 };", "export const LIMITS = { headersTimeout: 300000, bodyTimeout: 0 };"]], expect: "longFetch's dispatcher has no limit of its own" },
  { name: "front-plain-fetch", target: "lf3", file: VERSIONS, edits: [["const response = await longFetch(`${v.url}", "const response = await fetch(`${v.url}"]], expect: "through the front, was cut" },
  { name: "cli-plain-fetch", target: "lf5", file: "dist/src/shem/cli/transport.js", edits: [["try: (signal) => longFetch(`${base}${path}`", "try: (signal) => fetch(`${base}${path}`"]], expect: "shem call --url, answered 2500 ms late" },
  { name: "node-entry-plain-fetch", target: "lf8", file: "dist/src/shem/node.js", edits: [["export { longFetch } from \"./internal/fetch.js\";", "export const longFetch = (input, init) => fetch(input, init);"]], expect: "Http.provider with longFetch, a call answered 2500 ms late" },
  { name: "self-test-comment", target: "lf3", file: VERSIONS, edits: [["a relayed stream or slow answer lasts as long", "a relayed stream or a slow answer lasts as long"]], expect: "through the front, was cut", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
// (LF0 checks Node's fetch itself, no code of Shem's, so no mutant is its: it checks both ways, a short dispatcher
// cutting and a limitless one not)
const CHECKS = [
  "LF0 Node's own fetch, not the npm package's, honours an Agent of the npm undici as its dispatcher, both ways",
  "LF1 with undici's limits shortened to 300 ms, plain fetch is cut on an answer 2500 ms late and a body silent 2500 ms; longFetch gets both whole",
  "LF2 longFetch ends when its caller aborts, and a server that closes the connection unanswered still fails it",
  "LF3 through shem dev's front, with undici's limits shortened to 300 ms there, a call whose answer starts 2500 ms late is answered",
  "LF4 through shem dev's front, ?events outlives 2500 ms of quiet",
  "LF5 with undici's limits shortened to 300 ms in the CLI, shem call --url on a call whose answer starts 2500 ms late prints its result",
  "LF6 with undici's limits shortened to 300 ms in the CLI, shem events --url outlives 2500 ms of quiet and prints the next event",
  "LF7 shem events --url whose server closes the connection while it waits is still reported lost",
  "LF8 with undici's limits shortened to 300 ms, an Http.provider call with shem/node's longFetch whose answer starts 2500 ms late gets its result",
  "LF9 with undici's limits shortened to 300 ms, an Http.provider call with shem/node's longFetch whose stream is silent 2500 ms between elements hears both, then its end",
  "LF10 an Http.provider call still ends at its caller's timeout, and a connection closed unanswered is still Unavailable"
]
const EXACT = { "global-dispatcher": CHECKS.slice(1), "limits-kept": CHECKS.slice(1), "front-plain-fetch": CHECKS.slice(3), "cli-plain-fetch": CHECKS.slice(5), "node-entry-plain-fetch": CHECKS.slice(8) }
process.exit(runBatch({ exact: EXACT, title: "long-fetch", root, logDir, folders: ["dist", "test", "bin"], targets, mutants, timeout: 300_000 }))

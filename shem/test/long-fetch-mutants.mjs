// The mutants of Shem's long-lived requests (tickets 562 to 564), each applied to the built code and judged by
// test/long-fetch.ts, whose seam shortens undici's global limits so a request sent with them is cut within the test:
// - global-dispatcher: `longFetch` sends with Node's global dispatcher, undici's limits and all, as before the fix
//   (dist/src/shem/internal/fetch.js): LF1's plain and long requests are cut alike.
// - limits-kept: the dispatcher keeps undici's 300 s header limit (fetch.js): LF1 finds a limit of its own.
// - front-plain-fetch: `shem dev`'s front relays with plain `fetch` (dist/src/shem/cli/versions.js, ticket 564): LF3's
//   late answer is cut there.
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
const targets = { lf1: { test, check: "LF1", style: "seq" }, lf3: { test, check: "LF3", style: "seq" } }
const FETCH = "dist/src/shem/internal/fetch.js"
const VERSIONS = "dist/src/shem/cli/versions.js"
const mutants = [
  { name: "global-dispatcher", target: "lf1", file: FETCH, edits: [["return fetch(input, d === undefined ? init : { ...init, dispatcher: d });", "return fetch(input, init);"]], expect: "longFetch /late was cut: UND_ERR_HEADERS_TIMEOUT" },
  { name: "limits-kept", target: "lf1", file: FETCH, edits: [["export const LIMITS = { headersTimeout: 0, bodyTimeout: 0 };", "export const LIMITS = { headersTimeout: 300000, bodyTimeout: 0 };"]], expect: "longFetch's dispatcher has no limit of its own" },
  { name: "front-plain-fetch", target: "lf3", file: VERSIONS, edits: [["const response = await longFetch(`${v.url}", "const response = await fetch(`${v.url}"]], expect: "through the front, was cut" },
  { name: "self-test-comment", target: "lf3", file: VERSIONS, edits: [["a relayed stream or slow answer lasts as long", "a relayed stream or a slow answer lasts as long"]], expect: "through the front, was cut", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
const CHECKS = [
  "LF1 with undici's limits shortened to 300 ms, plain fetch is cut on an answer 1200 ms late and a body silent 1200 ms; longFetch gets both whole",
  "LF2 longFetch ends when its caller aborts, and a server that closes the connection unanswered still fails it",
  "LF3 through shem dev's front, with undici's limits shortened to 300 ms there, a call whose answer starts 1200 ms late is answered",
  "LF4 through shem dev's front, ?events outlives 1200 ms of quiet"
]
const EXACT = { "global-dispatcher": CHECKS, "limits-kept": CHECKS, "front-plain-fetch": CHECKS.slice(2) }
process.exit(runBatch({ exact: EXACT, title: "long-fetch", root, logDir, folders: ["dist", "test", "bin"], targets, mutants, timeout: 300_000 }))

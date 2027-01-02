// The mutants of `longFetch`'s choice by runtime (ticket 581), each applied to the built code and judged by
// test/long-fetch-bun.ts, which injects the `fetch` under `longFetch`:
// - bun-taken-for-node: Bun is not told apart (dist/src/shem/internal/fetch.js; Bun also sets `process.versions.node`),
//   so Bun gets Node's dispatcher, which its `fetch` ignores: BN1.
// - bun-timeout-kept: under Bun `longFetch` sends no `timeout: false`, so Bun's 300 s stays: BN1.
// - other-given-dispatcher: a runtime that is neither gets Node's dispatcher: BN3.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: a comment of fetch.js changed, which no BN check
// reads, must be reported not caught.
// Run after `npm run build` (npm test does): node test/long-fetch-bun-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `long-fetch-bun-mutants-${process.pid}`)
const test = "dist/test/long-fetch-bun.js"
const targets = { bn1: { test, check: "BN1", style: "seq" }, bn3: { test, check: "BN3", style: "seq" } }
const FETCH = "dist/src/shem/internal/fetch.js"
const mutants = [
  { name: "bun-taken-for-node", target: "bn1", file: FETCH, edits: [["typeof versions.bun === \"string\" ? \"bun\"", "false ? \"bun\""]], expect: "under Bun, longFetch sends timeout: false" },
  { name: "bun-timeout-kept", target: "bn1", file: FETCH, edits: [["send(input, { ...init, timeout: false })", "send(input, init)"]], expect: "under Bun, longFetch sends timeout: false" },
  { name: "other-given-dispatcher", target: "bn3", file: FETCH, edits: [["on === \"node\" ? send(", "on !== \"bun\" ? send("]], expect: "a runtime that is neither sends the caller's init as given" },
  { name: "self-test-comment", target: "bn1", file: FETCH, edits: [["/** The one dispatcher of Shem's long-lived requests, made on the first. */", "/** The one dispatcher, made on the first. */"]], expect: "under Bun, longFetch sends timeout: false", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
const CHECKS = [
  "BN1 under Bun, longFetch tells it is Bun and sends each request with Bun's timeout off (timeout false) and no dispatcher, the caller's init kept",
  "BN2 under Node, longFetch tells it is Node and gives each request its dispatcher, no timeout option",
  "BN3 on a runtime that is neither Node nor Bun, longFetch sends with its plain fetch, the caller's init as given"
]
const EXACT = { "bun-taken-for-node": CHECKS, "bun-timeout-kept": CHECKS, "other-given-dispatcher": CHECKS.slice(2) }
process.exit(runBatch({ exact: EXACT, title: "long-fetch-bun", root, logDir, folders: ["dist", "test", "bin"], targets, mutants, timeout: 120_000 }))

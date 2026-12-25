// complete-trap (ticket 138, decision 718): a failed completion of a worker's own promise never reaches its
// JavaScript on Golem 1.6.5: `complete_promise` traps the invocation on any host error (`handle.trap`,
// golem-worker-executor/src/durable_host/golem/v1x/mod.rs:241-252), so `completeOwn` (src/shem-golem.ts) only ever
// sees a completion that succeeded or found the promise completed, and ticket 127's hang (an own await blocked after a
// failed completion) cannot happen. The probe (`CompleteProbe`, src/complete-probe.ts, no Shem code) completes an own
// promise id that was never created, which Golem's promise service refuses (`PromiseNotFound`): the check passes when
// the invocation fails with Golem's "Promise not found" and its JavaScript never answered ("returned: ..."). If Golem
// ever hands such a failure to JavaScript instead, this fails, and the docs that say the hang cannot happen on Golem
// (the guide, the Golem page, `awaitOwn`'s comment, code/shem-golem/README.md) are wrong again.
// --mutants: mutant `complete-returns` completes the created id itself, a completion that returns to JavaScript; the
// same judge must fail it, in its own words.
// The invocation is bounded by ANSWER_BOUND (a hang is a failure, not a wait): the trap is retried under Golem's
// default policy (5 attempts, delays of at most a few seconds, golem-common/src/config.rs:410-412) before it fails.
//   node scripts/complete-trap.mjs <run> [--mutants]
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"

const run = process.argv[2] ?? String(Date.now())
need("GOLEM_BUILTIN_LOCAL_URL") // (the throwaway server's, never the main local server's: scripts/env.mjs)
const ANSWER_BOUND = 120_000
const cli = (args) => {
  try { return { ok: true, out: execFileSync("golem", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: ANSWER_BOUND }) } }
  catch (e) { return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}`, hung: e.signal === "SIGTERM" } }
}
const agent = (name) => `CompleteProbe("${name}")`
/** The probe's `complete` of `kind` on a fresh agent: what the invocation answered, and the agent's status after. */
const probe = (name, kind) => {
  const r = cli(["agent", "invoke", "-L", agent(name), "complete", JSON.stringify(kind)])
  const meta = cli(["agent", "get", "-L", agent(name), "--format", "json"])
  const status = /"status"\s*:\s*"(\w+)"/.exec(meta.out)?.[1] ?? "unknown"
  return { ...r, status }
}
/** The judge: the problems with an answer, or none. */
const judge = (r) => {
  const out = []
  if (r.hung) out.push(`the invocation gave no answer in ${ANSWER_BOUND / 1000} s (a hang)`)
  if (/returned: /.test(r.out)) out.push(`the completion returned to JavaScript (${(/returned: [^\n"]*/.exec(r.out)?.[0] ?? "").slice(0, 160)})`)
  else if (r.ok) out.push("the invocation answered")
  if (!r.hung && !/Promise not found/.test(r.out)) out.push(`the failure does not name Golem's "Promise not found" (${r.out.replace(/\s+/g, " ").slice(-200)})`)
  return out
}
const flat = (s) => s.replace(/\s+/g, " ").trim()
let failed = false
const names = [`ct-${run}`]
const real = probe(names[0], "missing")
const bad = judge(real)
if (bad.length === 0) console.log(`ok - complete-trap: a failed completion of an own promise traps the invocation, its JavaScript never answering (Golem: "${(/Promise not found[^\n"]*/.exec(real.out)?.[0] ?? "").slice(0, 120)}"; the agent ${real.status})`)
else { failed = true; console.log(`not ok - complete-trap: ${bad.join("; ")}`) }
if (process.argv.includes("--mutants")) {
  names.push(`ct-${run}-m`)
  const m = judge(probe(names[1], "own"))
  if (m.some((p) => p.startsWith("the completion returned to JavaScript"))) console.log(`ok - complete-trap mutant complete-returns caught: ${m[0]}`)
  else { failed = true; console.log(`not ok - complete-trap mutant complete-returns: not caught (${m.join("; ") || "passed"})`) }
}
for (const n of names) { const d = cli(["agent", "delete", "-L", agent(n)]); if (!d.ok) console.log(`# complete-trap: ${agent(n)} not deleted: ${flat(d.out).slice(-200)}`) }
process.exit(failed ? 1 : 0)

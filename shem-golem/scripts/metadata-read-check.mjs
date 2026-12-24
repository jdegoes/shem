// The metadata read (src/metadata-read.ts, decision 585's ruling): a failure is not absence. Checked with fake reads,
// since no server path makes Golem's metadata host call fail: a read that answers is passed through (there, and not
// there); a permanent failure fails at once, by name, never false; a transient one is read again and answers; one
// still failing at its bound fails by name, never false. Check metadata-read; mutant (`--mutants`, in a copy of the
// module) `metadata-failure-as-absent` (a failed read answered false, as before) must fail it. And a watch's read of
// its reader (`endedBy`, both readerEnded and readerAway): an answer passed through; a failure `agentGone` reads as
// gone (a 404, Golem's 400 "agent ... does not exist") is ended; a transient failure is not ended, untold; a
// permanent one is not ended, told once for its watch, again only after a read has answered. Check watch-read;
// mutants `gone-read-as-there` (a gone failure taken as not ended: a deleted router's inbox kept for good) and
// `permanent-failure-silent` (a permanent failure untold) must fail it.
//   node scripts/metadata-read-check.mjs [--mutants]
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = new URL("..", import.meta.url)
const src = readFileSync(new URL("src/metadata-read.ts", ROOT), "utf8")
const MUTANTS = {
  "metadata-failure-as-absent": ["      if (Exit.isSuccess(got)) return got.value\n", "      if (Exit.isSuccess(got)) return got.value\n      if ((true as boolean)) return false\n"],
  "gone-read-as-there": ["    if (agentGone(statusOf(text), text)) return", "    if ((false as boolean) && agentGone(statusOf(text), text)) return"],
  "permanent-failure-silent": ["    if (!told) yield* tell(`whether ${what}", "    if ((false as boolean)) yield* tell(`whether ${what}"]
}
/** The module (as it is, or mutated), bundled with effect from this package, in a scratch directory inside it (so
 *  that its imports resolve), and imported with this package's effect. */
const load = async (text) => {
  const dir = mkdtempSync(join(new URL("src/", ROOT).pathname, ".metadata-read-"))
  try {
    writeFileSync(join(dir, "m.ts"), text.replace('"../scripts/answer-kind.mjs"', JSON.stringify(new URL("scripts/answer-kind.mjs", ROOT).pathname)).replace('"./oplog-page.js"', JSON.stringify(new URL("src/oplog-page.ts", ROOT).pathname)))
    writeFileSync(join(dir, "probe.ts"), `export { thereBy, endedBy } from "./m.ts"\nexport { Effect, Exit, Cause } from "effect"\n`)
    execFileSync("../shem-cloudflare/node_modules/.bin/esbuild", [join(dir, "probe.ts"), "--bundle", "--platform=node", "--format=esm", `--outfile=${join(dir, "m.mjs")}`], { cwd: new URL(".", ROOT).pathname, stdio: "ignore" })
    return await import(join(dir, "m.mjs"))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const run = async (m) => {
  const { thereBy, Effect, Exit } = m
  /** A read answering `answers` in turn: a boolean, or a failure's text. */
  const reads = (answers) => { let i = 0; return Effect.suspend(() => { const a = answers[Math.min(i++, answers.length - 1)]; return typeof a === "boolean" ? Effect.succeed(a) : Effect.fail(new Error(a)) }) }
  const exit = (answers, ms = 2000) => Effect.runPromise(Effect.exit(thereBy("ShemX(\"k\")", reads(answers), Date.now() + ms, 5, 20)))
  const wrong = []
  const expect = async (name, answers, f, ms) => { const e = await exit(answers, ms); const w = f(e, Exit); if (w) wrong.push(`${name}: ${w}`) }
  await expect("there", [true], (e, X) => X.isSuccess(e) && e.value === true ? undefined : `not true: ${JSON.stringify(e)}`)
  await expect("not there", [false], (e, X) => X.isSuccess(e) && e.value === false ? undefined : `not false: ${JSON.stringify(e)}`)
  await expect("permanent", ["HTTP 400 Wrong number of parameters"], (e, X) => X.isFailure(e) && /could not be read/.test(String(e.cause)) ? undefined : `not a failure by name: ${JSON.stringify(e)}`)
  await expect("transient, then there", ["connection reset", "Service Unavailable", true], (e, X) => X.isSuccess(e) && e.value === true ? undefined : `not read again: ${JSON.stringify(e)}`)
  await expect("transient past its bound", ["ECONNREFUSED"], (e, X) => X.isFailure(e) && /within its bound/.test(String(e.cause)) ? undefined : `not a failure at its bound: ${JSON.stringify(e)}`, 60)
  return wrong
}
/** endedBy's cases: one watch, its reads in turn, each look's answer and the texts told so far. */
const watch = async (m) => {
  const { endedBy, Effect } = m
  let told = false
  const said = []
  const look = async (a) => {
    const got = await Effect.runPromise(endedBy("the run watch of h-1's reader R", typeof a === "string" ? Effect.fail(new Error(a)) : Effect.succeed(a), (meta) => meta === undefined || meta.status === "exited", told, (t) => Effect.sync(() => { said.push(t) })))
    told = got.told
    return got.ended
  }
  const wrong = []
  const step = async (name, a, want, tells) => {
    const got = await look(a)
    if (got !== want) wrong.push(`${name}: answered ${got}, not ${want}`)
    if (said.length !== tells) wrong.push(`${name}: told ${said.length} times, not ${tells}: ${JSON.stringify(said)}`)
  }
  await step("running", { status: "running" }, false, 0)
  await step("exited", { status: "exited" }, true, 0)
  await step("absent", undefined, true, 0)
  await step("gone, a 404", "AgentsHostError: 404 AGENT_NOT_FOUND Worker not found", true, 0)
  await step("gone, Golem's 400", 'AgentsHostError: 400 {"code":"VALIDATION_ERROR","errors":["Invalid request: agent e/c/ShemRouter(\\"x\\") does not exist"]}', true, 0)
  await step("transient", "AgentsHostError: connection reset", false, 0)
  await step("permanent", "AgentsHostError: 400 Invalid argument: agent id", false, 1)
  await step("permanent again, the same watch", "AgentsHostError: 400 Invalid argument: agent id", false, 1)
  await step("an answer clears it", { status: "running" }, false, 1)
  await step("permanent once more", "AgentsHostError: 400 Invalid argument: agent id", false, 2)
  if (said.length > 0 && !/the run watch of h-1's reader R/.test(said[0])) wrong.push(`the told text does not name the watch and its reader: ${said[0]}`)
  return wrong
}
const realModule = await load(src)
const real = await run(realModule)
for (const w of real) console.log(`not ok - metadata-read: ${w}`)
if (real.length > 0) process.exit(1)
console.log("ok - metadata-read: answers passed through; a permanent failure, or a transient one past its bound, fails by name; a transient one read again")
const realWatch = await watch(realModule)
for (const w of realWatch) console.log(`not ok - watch-read: ${w}`)
if (realWatch.length > 0) process.exit(1)
console.log("ok - watch-read: answers passed through; a gone failure is ended; a transient one not ended, untold; a permanent one not ended, told once a watch")
if (process.argv.includes("--mutants")) {
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (src.split(from).length !== 2) { console.log(`not ok - metadata-read mutant ${name}: its line is not found once`); process.exit(1) }
    const mod = await load(src.replace(from, to))
    const w = [...await run(mod), ...await watch(mod)]
    if (w.length > 0) console.log(`ok - metadata-read mutant ${name} caught: ${w[0].slice(0, 140)}`)
    else { console.log(`not ok - metadata-read mutant ${name} not caught`); process.exit(1) }
  }
}

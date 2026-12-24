// A router's poll of its call's inbox (src/poll-within.ts, decisions 613 to 615 and 709), offline: each branch checked
// with fake polls and metadata reads, since no live path holds a pool inbox mid-deletion (a call into an agent being
// deleted aborts Golem 1.6.5's server, G32; and its metadata has no deleting state, G72). Cases: a poll that answers
// (no re-ask, no metadata read); one unanswered within its bound (`unconfirmed` "did not answer"); a refused poll of
// a record's look, with no slot (no re-ask, the failure named); a refused poll whose re-ask answers its slot's
// incarnation gone (that answer); whose re-ask answers otherwise (the failure named, no metadata read); whose re-ask is
// refused too: the inbox's metadata absent (the deletion named), present (the failure named), or its read failing
// (the failure named). Mutants (`--mutants`, each in a copy of the module), each to be caught:
// `metadata-on-good-poll`, `metadata-after-answered-reask`, `deleted-unnamed`, `present-as-deleted`,
// `failed-read-as-deleted`. Prints `ok - ...` or `not ok - ...`; exits non-zero on a failure.
//   node scripts/poll-within-check.mjs [--mutants]
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = new URL("..", import.meta.url)
const src = readFileSync(new URL("src/poll-within.ts", ROOT), "utf8")
const MUTANTS = {
  "metadata-on-good-poll": ["  const first = yield* Effect.exit(within(o.first ?? o.poll))\n", "  yield* Effect.exit(o.there)\n  const first = yield* Effect.exit(within(o.first ?? o.poll))\n"],
  "metadata-after-answered-reask": ["    if (again.value !== UNANSWERED", "    yield* Effect.exit(o.there)\n    if (again.value !== UNANSWERED"],
  "deleted-unnamed": ["  if (Exit.isSuccess(there) && there.value === false) return", "  if ((false as boolean) && Exit.isSuccess(there) && there.value === false) return"],
  "present-as-deleted": ["  if (Exit.isSuccess(there) && there.value === false) return", "  if (Exit.isSuccess(there)) return"],
  "failed-read-as-deleted": ["  if (Exit.isSuccess(there) && there.value === false) return", "  if (!(Exit.isSuccess(there) && there.value === true)) return"]
}
/** The module (as it is, or mutated), bundled with effect from this package in a scratch directory inside it. */
const load = async (text) => {
  const dir = mkdtempSync(join(new URL("src/", ROOT).pathname, ".poll-within-"))
  try {
    writeFileSync(join(dir, "m.ts"), text)
    writeFileSync(join(dir, "probe.ts"), `export { pollWithin } from "./m.ts"\nexport { Effect, Exit } from "effect"\n`)
    execFileSync("../shem-cloudflare/node_modules/.bin/esbuild", [join(dir, "probe.ts"), "--bundle", "--platform=node", "--format=esm", `--outfile=${join(dir, "m.mjs")}`], { cwd: new URL(".", ROOT).pathname, stdio: "pipe" })
    return await import(join(dir, "m.mjs"))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const WHO = 'ShemInbox("pool-3-5")', REFUSED = "RpcCallError: invalid-input: Cannot enqueue invocation to a deleting worker"
const FAILED = `a poll of its inbox, Shem's ${WHO}, failed: Error: ${REFUSED}`
const STALE = { stale: true, staleReason: "incarnation" }
const run = async (m) => {
  const { pollWithin, Effect } = m
  /** A poll answering `answers` in turn (a value, "refused", or "never": no answer); `read` the metadata read's answer
   *  (a boolean, or "fails"). Gives the answer, how many polls were asked and how many reads made. */
  const ask = async (answers, { read = true, slot = true, bound = 2000 } = {}) => {
    let polls = 0, reads = 0
    const poll = Effect.suspend(() => {
      const a = answers[Math.min(polls++, answers.length - 1)]
      return a === "refused" ? Effect.fail(new Error(REFUSED)) : a === "never" ? Effect.never : Effect.succeed(a)
    })
    const there = Effect.suspend(() => { reads++; return read === "fails" ? Effect.fail(new Error("AgentsHostError: connection reset")) : Effect.succeed(read) })
    const got = await Effect.runPromise(pollWithin({ poll, there, who: WHO, slot, bound }))
    return { got, polls, reads }
  }
  const wrong = []
  const expect = (name, r, want) => {
    const same = JSON.stringify([r.got, r.polls, r.reads]) === JSON.stringify(want)
    if (!same) wrong.push(`${name}: answered ${JSON.stringify(r.got)} after ${r.polls} polls and ${r.reads} metadata reads, not ${JSON.stringify(want[0])} after ${want[1]} and ${want[2]}`)
  }
  const good = { elements: ["1"], end: null }
  expect("a poll that answers", await ask([good]), [good, 1, 0])
  expect("a poll unanswered within its bound", await ask(["never"], { bound: 50 }), [{ unconfirmed: `its inbox, Shem's ${WHO}, did not answer a poll within 50 ms` }, 1, 0])
  expect("a refused look with no slot", await ask(["refused"], { slot: false }), [{ unconfirmed: FAILED }, 1, 0])
  expect("refused, its re-ask stale", await ask(["refused", STALE]), [STALE, 2, 0])
  expect("refused, its re-ask answering", await ask(["refused", good]), [{ unconfirmed: FAILED }, 2, 0])
  expect("refused twice, the inbox absent", await ask(["refused", "refused"], { read: false }), [STALE, 2, 1])
  expect("refused twice, the inbox there", await ask(["refused", "refused"], { read: true }), [{ unconfirmed: FAILED }, 2, 1])
  expect("refused twice, its read failing", await ask(["refused", "refused"], { read: "fails" }), [{ unconfirmed: FAILED }, 2, 1])
  return wrong
}
const real = await run(await load(src))
for (const w of real) console.log(`not ok - poll-within: ${w}`)
if (real.length > 0) process.exit(1)
console.log("ok - poll-within: an answer passed through, unread; unanswered, or refused with no slot, Unconfirmed named; refused, a stale re-ask stands; refused twice, one metadata read: absent names the deletion, else the poll's failure")
if (process.argv.includes("--mutants")) {
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (src.split(from).length !== 2) { console.log(`not ok - poll-within mutant ${name}: its line is not found once`); process.exit(1) }
    const w = await run(await load(src.replace(from, to)))
    if (w.length > 0) console.log(`ok - poll-within mutant ${name} caught: ${w[0].slice(0, 160)}`)
    else { console.log(`not ok - poll-within mutant ${name} not caught`); process.exit(1) }
  }
}

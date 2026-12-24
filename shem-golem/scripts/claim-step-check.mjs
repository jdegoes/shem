// src/claim-step.ts's rule (decision 666): what a pool claim does after a round, checked over every class of its
// inputs, each named, with the round/bound edge at each side (below, at, above) and window8's slot-exhausted as
// measured. Its mutants, each a copy of the source with one change, must each fail a named case:
//   exhausted-check-no-round   the old rule, the next round's length not counted (`now + gap >= until`): window8's
//                              case sleeps, and the round after it is cut
//   never-heard-all            a cut claim always `cut` (NotStarted), every agent heard held or not
//   node scripts/claim-step-check.mjs [--mutants]   (test.sh's setup)
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const source = readFileSync(new URL("../src/claim-step.ts", import.meta.url), "utf8")
const until = 1_000_000
/** Every class: [name, state, expected]. */
const CASES = [
  ["cut, every agent heard held: Exhausted", { now: until - 10, gap: 50, lastRound: 0, until, heardAll: true, cut: true }, "exhausted"],
  ["cut, past the bound, every agent heard held: Exhausted", { now: until + 5, gap: 3000, lastRound: 200, until, heardAll: true, cut: true }, "exhausted"],
  ["cut before every agent was heard: NotStarted", { now: until - 10, gap: 50, lastRound: 0, until, heardAll: false, cut: true }, "cut"],
  ["cut on the first round, a stalled first claim: NotStarted", { now: until, gap: 50, lastRound: 0, until, heardAll: false, cut: true }, "cut"],
  ["all held, the next round fits with room: sleep", { now: until - 10_000, gap: 3000, lastRound: 200, until, heardAll: true, cut: false }, "sleep"],
  ["all held, the next round ends 1 ms before the bound: sleep", { now: until - 3201, gap: 3000, lastRound: 200, until, heardAll: true, cut: false }, "sleep"],
  ["all held, the next round ends at the bound: Exhausted", { now: until - 3200, gap: 3000, lastRound: 200, until, heardAll: true, cut: false }, "exhausted"],
  ["all held, the wait fits but the round does not: Exhausted", { now: until - 3100, gap: 3000, lastRound: 200, until, heardAll: true, cut: false }, "exhausted"],
  ["all held, the wait alone passes the bound: Exhausted", { now: until - 10, gap: 3000, lastRound: 0, until, heardAll: true, cut: false }, "exhausted"],
  ["all held, the first gap, a round not yet timed: sleep", { now: until - 60_000, gap: 50, lastRound: 0, until, heardAll: true, cut: false }, "sleep"],
  // (window8, measured: rounds of 16 claims of about 13 ms, every 3 s; the last began with about 50 ms of the bound
  // left; the rule now ends the call Exhausted at the round before it)
  ["window8: 16 claims of 13 ms, 3 s apart, 3,050 ms left: Exhausted, no round cut", { now: until - 3050, gap: 3000, lastRound: 208, until, heardAll: true, cut: false }, "exhausted"]
]
const MUTANTS = {
  "exhausted-check-no-round": ["s.now + s.gap + s.lastRound >= s.until", "s.now + s.gap >= s.until"],
  "never-heard-all": ['s.cut ? (s.heardAll ? "exhausted" : "cut")', 's.cut ? "cut"']
}
const dir = mkdtempSync(join(tmpdir(), "claim-step-check-"))
let failed = false
const say = (ok, name, why = "") => { if (!ok) failed = true; console.log(`${ok ? "ok" : "not ok"} - ${name}${why ? `: ${why}` : ""}`) }
const load = async (text, tag) => { const f = join(dir, `claim-step-${tag}.ts`); writeFileSync(f, text); return (await import(f)).claimStep }
try {
  const claimStep = await load(source, "real")
  // (every class is in the list: each `cut` with each `heardAll`, and each side of the round's edge)
  const classes = new Set(CASES.map(([, s, want]) => `${s.cut}/${s.heardAll}/${want}`))
  for (const c of ["true/true/exhausted", "true/false/cut", "false/true/sleep", "false/true/exhausted"]) say(classes.has(c), `claim-step: the class cut/heardAll/answer ${c} is checked`)
  for (const [name, s, want] of CASES) { const got = claimStep(s); say(got === want, `claim-step: ${name}`, got === want ? "" : `answered ${got}`) }
  if (process.argv.includes("--mutants")) for (const [m, [find, replace]] of Object.entries(MUTANTS)) {
    if (!source.includes(find)) { say(false, `claim-step mutant ${m}`, `the source has no ${JSON.stringify(find)}`); continue }
    const mutant = await load(source.replace(find, replace), m)
    const caught = CASES.filter(([, s, want]) => mutant(s) !== want).map(([name]) => name)
    say(caught.length > 0, `claim-step mutant ${m}: caught by ${caught.length} case(s)${caught.length ? `, among them "${caught[0]}"` : ""}`)
  }
  // (static: both pool claims, `claimInbox` and `claimWorker`, ask it after a round and on a cut claim; a provider that
  // decides Exhausted by its own clock again, mutant `claim-own-clock`, is refused by name)
  const provider = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
  const staticWhy = (text) => {
    for (const [fn, resource] of [["claimInbox", "inbox"], ["claimWorker", "worker"]]) {
      const at = text.indexOf(`const ${fn} = `), body = at < 0 ? "" : text.slice(at, text.indexOf("\n  }) as Effect.Effect<", at))
      if (!/cutExhausted\(heardAll, gap, lastRound, until/.test(body)) return `${fn} does not rule its cut claims by claimStep`
      if (!new RegExp(`claimStep\\(\\{ now: Date\\.now\\(\\), gap, lastRound, until, heardAll, cut: false \\}\\) === "exhausted"\\) return yield\\* Effect\\.die\\(exhausted\\(who, "${resource}"`).test(body)) return `${fn} does not end Exhausted by claimStep`
      if (/Date\.now\(\) \+ gap >= until/.test(body)) return `${fn} still decides Exhausted by its own clock`
    }
    return undefined
  }
  { const why = staticWhy(provider); say(why === undefined, "claim-step static: claimInbox and claimWorker ask claimStep", why) }
  if (process.argv.includes("--mutants")) {
    const own = provider.replace(/if \(claimStep\(\{ now: Date\.now\(\), gap, lastRound, until, heardAll, cut: false \}\) === "exhausted"\) return yield\* Effect\.die\(exhausted\(who, "worker"/, 'if (Date.now() + gap >= until) return yield* Effect.die(exhausted(who, "worker"')
    say(own !== provider && staticWhy(own) !== undefined, "claim-step static mutant claim-own-clock: claimWorker deciding by its own clock is refused", own === provider ? "the mutant changed nothing" : "")
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)

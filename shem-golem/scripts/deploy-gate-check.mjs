// Decision 670's deploy gate, offline (no server; in test.sh's setup part):
// - gate-read: `gateOf` (src/deploy-gate.ts, as built, dist/deploy-gate.js, which the deploy and the agents share)
//   reads a secret's text so: "{}", empty, not JSON or not an object, no gate; a live lease (`renewed + lease` later than
//   now) the gate, `deploying`, until the lease's end, whatever `moved` says; a lease set and never renewed no gate once
//   it has ended (a deploy that died stops gating, condition b); a reader of a protocol past `moved` the gate,
//   `unmoved`, looked at again `GATE_RECHECK` on (condition c); a reader at or below `moved`, none (an agent of the
//   earlier protocol, or one rolled back to it, is never held by the move's mark); `retryAfter` the secret's, rounded up,
//   at least 1, by default `GATE_RETRY_AFTER`.
// - gate-sources: every source of new work in src/shem-golem.ts reads the gate (condition a): the router before its
//   route (`readGate`, refused 503 Deploying), the waker's `wake` and `expireAt` after their sleep and before they send
//   (`whileGated`), the timer agent's timed run before it claims a worker (`readGate`, put off by `rearmTimed`), and the
//   actor's two wake-ups both through its waker (its `wake.schedule`, no `deliver.schedule` into itself). Each reader
//   declares the secret as config (`config: ShemDeployConfig`).
// - and `kept` (decision 677): a reader whose component and revision the gate's `kept` lists is admitted past `moved`,
//   never past a live lease; one of another revision or component, or one that does not say who it is, is not; a
//   malformed `kept` admits none. `readGate` gives `gateOf` the reader's own component and revision (`gateReader`, from
//   Golem's env).
// Mutants (`--mutants`, after the control passes): `lease-ignored` (gateOf reads no lease), `moved-ignored` (no
// `unmoved`), `kept-ignored` (gateOf reads no `kept`), `reader-anonymous` (readGate gives gateOf no reader), `router-ungated`, `waker-ungated`, `expiry-ungated`, `timer-ungated`, `actor-self-scheduled` (the
// wake-up's schedule into the actor again), `router-unconfigured` (the router's config dropped): each must fail its
// check. The waker's, live, is DG13's (scripts/deploys.mjs, `waker-ignores-gate`).
//   node scripts/deploy-gate-check.mjs [--mutants]
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const gateModule = await import(pathToFileURL(join(here, "dist", "deploy-gate.js")).href)
const provider = readFileSync(join(here, "src", "shem-golem.ts"), "utf8")
const gateSource = readFileSync(join(here, "dist", "deploy-gate.js"), "utf8")

/** gate-read's findings for a `gateOf`: each wrong answer, said. */
const readCheck = ({ gateOf, GATE_RECHECK, GATE_RETRY_AFTER }) => {
  const wrong = []
  const now = 1_000_000, P = 6
  const expect = (text, protocol, want, what, reader) => {
    const got = gateOf(text, now, protocol, reader)
    const same = got.gated === want.gated && (!want.gated || (got.why === want.why && got.until === want.until && got.retryAfter === want.retryAfter))
    if (!same) wrong.push(`${what}: ${JSON.stringify(text)} at protocol ${protocol} read ${JSON.stringify(got)}, not ${JSON.stringify(want)}`)
  }
  const open = { gated: false }
  for (const t of ["{}", "", " ", "not json", "[1]", "null", "7", undefined]) expect(t, P, open, "no gate")
  expect(JSON.stringify({ moved: P }), P, open, "moved to this protocol")
  expect(JSON.stringify({ moved: P }), P - 1, open, "a reader of an earlier protocol, past the move")
  expect(JSON.stringify({ moved: P - 1 }), P, { gated: true, why: "unmoved", until: now + GATE_RECHECK, retryAfter: GATE_RETRY_AFTER }, "a reader past the move")
  expect(JSON.stringify({ since: now - 5000, renewed: now - 1000, lease: 60_000, moved: P }), P, { gated: true, why: "deploying", until: now + 59_000, retryAfter: GATE_RETRY_AFTER }, "a live lease")
  expect(JSON.stringify({ since: now - 5000, renewed: now - 1000, lease: 60_000 }), P - 1, { gated: true, why: "deploying", until: now + 59_000, retryAfter: GATE_RETRY_AFTER }, "a live lease, any reader")
  // (condition b: set and never renewed, its lease ended: no gate, and with `moved` the move's mark alone)
  expect(JSON.stringify({ since: now - 61_000, renewed: now - 61_000, lease: 60_000 }), P, open, "a lease never renewed, ended")
  expect(JSON.stringify({ since: now - 60_000, renewed: now - 60_000, lease: 60_000, moved: P }), P, open, "a lease ended at now")
  expect(JSON.stringify({ since: now - 61_000, renewed: now - 61_000, lease: 60_000, moved: P - 1 }), P, { gated: true, why: "unmoved", until: now + GATE_RECHECK, retryAfter: GATE_RETRY_AFTER }, "a lease ended, the move not done")
  expect(JSON.stringify({ renewed: now, lease: 10_000, retryAfter: 2.2 }), P, { gated: true, why: "deploying", until: now + 10_000, retryAfter: 3 }, "retryAfter rounded up")
  expect(JSON.stringify({ renewed: now, lease: 10_000, retryAfter: 0 }), P, { gated: true, why: "deploying", until: now + 10_000, retryAfter: 1 }, "retryAfter at least 1")
  expect(JSON.stringify({ renewed: "x", lease: 10_000, moved: "6" }), P, open, "fields not numbers")
  // (decision 677: `kept` admits a reader of its component and revision past `moved`, and nothing else; never past a
  // live lease)
  const unmoved = { gated: true, why: "unmoved", until: now + GATE_RECHECK, retryAfter: GATE_RETRY_AFTER }
  const kept = JSON.stringify({ moved: P - 1, kept: { c1: [3, 4] } })
  expect(kept, P, open, "a reader kept, past the move", { component: "c1", revision: 3 })
  expect(kept, P, unmoved, "a reader of a revision not kept", { component: "c1", revision: 5 })
  expect(kept, P, unmoved, "a reader of another component", { component: "c2", revision: 3 })
  expect(kept, P, unmoved, "a reader that does not say who it is")
  expect(kept, P, unmoved, "a reader whose revision is not known", { component: "c1", revision: undefined })
  expect(JSON.stringify({ renewed: now, lease: 10_000, moved: P - 1, kept: { c1: [3] } }), P, { gated: true, why: "deploying", until: now + 10_000, retryAfter: GATE_RETRY_AFTER }, "a reader kept, a live lease", { component: "c1", revision: 3 })
  for (const k of [[3], { c1: "3" }, { c1: { 0: 3 } }, null, { c1: ["3"] }]) expect(JSON.stringify({ moved: P - 1, kept: k }), P, unmoved, `a malformed kept (${JSON.stringify(k)})`, { component: "c1", revision: 3 })
  return wrong
}

/** The text of the provider between the line that starts with `start` and the next line at or below its indent. */
const block = (src, start) => {
  const lines = src.split("\n"), i = lines.findIndex((l) => l.trimStart().startsWith(start))
  if (i < 0) return undefined
  const indent = lines[i].match(/^\s*/)[0].length
  let j = i + 1
  while (j < lines.length && !(lines[j].trim() !== "" && lines[j].match(/^\s*/)[0].length <= indent)) j++
  return lines.slice(i, j).join("\n")
}
/** An agent type's definition and implementation: from its line to its `} as never))`. */
const body = (src, start) => { const i = src.indexOf(start); return i < 0 ? undefined : src.slice(i, src.indexOf("} as never))", i)) }
/** gate-sources' findings for a provider source. */
const sourcesCheck = (src) => {
  const wrong = []
  const code = (t) => (t ?? "").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n")
  const router = code(block(src, "const gated = Effect.flatMap(readGate"))
  if (!/g\.gated\s*\n?\s*\?\s*Effect\.succeed\(unavailableResponse\(/.test(router) || !/_tag: "Deploying"/.test(router) || !/:\s*route\)/.test(router)) wrong.push("the router does not refuse 503 Deploying before its route while the gate is shut")
  if (!/const guarded = Effect\.catchCause\(gated,/.test(src)) wrong.push("the router's guarded route is not the gated one")
  const waker = code(body(src, 'const Waker: any = helperAgent("waker"'))
  const wake = waker.slice(waker.indexOf("wake: ({ actor, key, at }"), waker.indexOf("expireAt: ({"))
  const expire = waker.slice(waker.indexOf("expireAt: ({"))
  const sleptThenGated = (t) => { const s = t.indexOf("yield* Effect.sleep(left)"), g = t.indexOf("yield* whileGated"), send = t.search(/\.trigger\(|\.expire\(/); return s >= 0 && g > s && send > g }
  if (!sleptThenGated(wake)) wrong.push("the waker's wake does not hold its wake-up, after its sleep, while the gate is shut (whileGated before it sends)")
  if (!sleptThenGated(expire)) wrong.push("the waker's expireAt does not hold the expiry, after its sleep, while the gate is shut (whileGated before it sends)")
  const fn = code(body(src, 'const ShemFunction: any = helperAgent("fn"'))
  const timed = fn.slice(fn.indexOf("if (timed) {"))
  const g = timed.indexOf("const gate = yield* readGate"), defer = timed.indexOf("yield* rearmTimed("), claim = timed.search(/claim|\.trigger\(/)
  if (!(g >= 0 && defer > g && (claim < 0 || claim > defer))) wrong.push("the timer agent's kept call does not read the gate and put itself off (rearmTimed) before it claims a worker")
  const actorWake = code(block(src, "const wake = (at: number)"))
  if (/\.deliver\.schedule\(/.test(actorWake) || !/waker\.wake\.schedule\(due,/.test(actorWake) || !/waker\.wake\.trigger\(/.test(actorWake)) wrong.push("the actor's wake-ups do not both go through its waker (a deliver.schedule into itself is held by no gate)")
  for (const [what, start] of [["the router", "HttpRouter.define(`${prefix}Http`"], ["the waker", 'const Waker: any = helperAgent("waker"'], ["the function worker", 'const ShemFunction: any = helperAgent("fn"'], ["the reaper", 'const Reaper: any = helperAgent("reaper"']]) {
    const t = what === "the router" ? (src.split("\n").find((l) => l.includes(start)) ?? "") : (body(src, start) ?? "").split("}).implement(")[0]
    if (!/config: ShemDeployConfig/.test(t)) wrong.push(`${what} does not declare the gate's secret (config: ShemDeployConfig)`)
  }
  // (decision 677: the gate read by who reads it, its component and revision from Golem's env)
  const reads = code(block(src, "const readGate: Effect.Effect<GateRead>"))
  if (!/gateOf\(text, Date\.now\(\), PROTOCOL, gateReader\(\)\)/.test(reads)) wrong.push("readGate does not give gateOf the reader's own component and revision (gateReader), which the gate's kept admits")
  const reader = code(block(src, "const gateReader = (): GateReader"))
  if (!/GOLEM_COMPONENT_ID/.test(reader) || !/GOLEM_COMPONENT_REVISION/.test(reader)) wrong.push("gateReader does not read the agent's component and revision from Golem's env")
  return wrong
}

const report = (name, wrong) => { if (wrong.length === 0) { console.log(`ok - ${name}`); return true } console.log(`not ok - ${name}`); for (const w of wrong) console.log(`#   ${w}`); return false }
let passed = report("gate-read", readCheck(gateModule)) & report("gate-sources", sourcesCheck(provider))
if (!passed) process.exit(1)

if (process.argv.includes("--mutants")) {
  const once = (s, from, to, name) => { if (s.split(from).length !== 2) throw new Error(`mutant ${name}: its line is not there once (update deploy-gate-check.mjs)`); return s.replace(from, to) }
  /** A mutant of the built gate, imported from a data URL. */
  const gateMutant = async (name, from, to) => import(`data:text/javascript;base64,${Buffer.from(once(gateSource, from, to, name)).toString("base64")}`)
  const mutants = [
    ["lease-ignored", "gate-read", async () => readCheck(await gateMutant("lease-ignored", "now < renewed + lease)", "false)"))],
    ["moved-ignored", "gate-read", async () => readCheck(await gateMutant("moved-ignored", "protocol > moved)", "false)"))],
    ["kept-ignored", "gate-read", async () => readCheck(await gateMutant("kept-ignored", "return keptFor(g.kept, reader) ?", "return false ?"))],
    ["reader-anonymous", "gate-sources", async () => sourcesCheck(once(provider, "  const read = gateOf(text, Date.now(), PROTOCOL, gateReader())", "  const read = gateOf(text, Date.now(), PROTOCOL)", "reader-anonymous"))],
    ["router-ungated", "gate-sources", async () => sourcesCheck(once(provider, "const guarded = Effect.catchCause(gated,", "const guarded = Effect.catchCause(route,", "router-ungated"))],
    ["waker-ungated", "gate-sources", async () => sourcesCheck(once(provider, "        // (decision 670: held, asleep, while a deploy's gate is shut; then sent, on this waker's code)\n        yield* whileGated\n", "", "waker-ungated"))],
    ["expiry-ungated", "gate-sources", async () => sourcesCheck(once(provider, "        // (decision 670: a record's expiry held too while a deploy's gate is shut: Shem's own work, kept out of a drain)\n        yield* whileGated\n", "", "expiry-ungated"))],
    ["timer-ungated", "gate-sources", async () => sourcesCheck(once(provider, "          const gate = yield* readGate\n          if (gate.gated) {", "          const gate = { gated: false } as any\n          if (gate.gated) {", "timer-ungated"))],
    ["actor-self-scheduled", "gate-sources", async () => sourcesCheck(once(provider, "        yield* waker.wake.schedule(due, { actor: name, key, at: due })", "        yield* Effect.scoped(Effect.flatMap(agentOf(name)!.client.get({ key }), (me: any) => me.deliver.schedule(due, { wire: \"\" })))", "actor-self-scheduled"))],
    ["router-unconfigured", "gate-sources", async () => sourcesCheck(once(provider, "{ mount: Http.mount(options.http as string), config: ShemDeployConfig }", "{ mount: Http.mount(options.http as string) }", "router-unconfigured"))]
  ]
  let all = true
  for (const [name, check, run] of mutants) {
    const wrong = await run()
    if (wrong.length > 0) console.log(`ok - deploy-gate mutant ${name} caught by ${check}: ${wrong[0].slice(0, 160)}`)
    else { console.log(`not ok - deploy-gate mutant ${name} not caught by ${check}`); all = false }
  }
  if (!all) process.exit(1)
}

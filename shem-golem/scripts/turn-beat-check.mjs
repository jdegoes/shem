// An actor turn's every awaited host call comes after its sign of life (decision 776; DR-5's regression on 1fa32a8f,
// src/turn-beat.ts). Static, offline (setup part), over src/shem-golem.ts and src/turn-beat.ts:
// 1. src/shem-golem.ts takes from @golemcloud/effect-golem only names that make no awaited host call of a turn, each
//    allowed with its reason below, and `Agents`, `Reflection`, `hostStep` and `TurnBeat` from ./turn-beat.js; from
//    `golem:` modules only the local, synchronous ones allowed below.
// 2. Every agent definition is a helper's (`helperAgent`, its clients' methods enveloped) or allowed below, and every
//    client got (`.client.get(`) is a helper's, or allowed below with its call stepped on the same line.
// 3. `enveloped`, the one wrapper of a helper client's methods, steps each call, trigger and schedule (`hostStep`).
// 4. src/turn-beat.ts wraps every member of its `Agents` and `Reflection` in `hostStep`, and `hostStep` runs the beat,
//    with none under way, before the call.
// 5. An actor's agent runs its wire methods (`deliver`, `refused`) under its beat (`turned`), the beat its `heartbeat`.
// Mutants (`--mutants`), each caught: `metadata-raw` (Agents taken raw), `definition-raw` (an agent defined outside
// the helpers), `tell-unstepped` (the refusal's tell not stepped), `envelope-unstepped` (a trigger not stepped),
// `member-unstepped` (a metadata read not stepped), `deliver-unturned` (an actor's deliver without its beat),
// `beat-recursive` (the beat run with itself under way). Live: mid-call.mjs's MC-10 (mutant `turn-beat-dropped`).
//   node scripts/turn-beat-check.mjs [--mutants]
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const providerFile = join(here, "..", "src", "shem-golem.ts")
const beatFile = join(here, "..", "src", "turn-beat.ts")

/** What src/shem-golem.ts may take from @golemcloud/effect-golem, and why none is an awaited host call of a turn. */
const ALLOWED = {
  defineAgent: "defines agents: each a helper's, or allowed below (rule 2)",
  defineConfig: "configuration, read at start",
  Http: "the router's HTTP mount, not an actor's",
  HttpRouter: "the router's HTTP mount, not an actor's",
  method: "a method's definition",
  Oplog: "the router's cancel reads its own oplog (searchReader); no actor turn reads one",
  Principal: "a schema",
  Quota: "the user's quota helper (`withQuota`), run in user code",
  Retry: "a retry policy's definition, applied around host calls already stepped",
  Snapshot: "the agents' snapshot definitions, taken by Golem between invocations",
  WitTypes: "types"
}
/** The `golem:` modules src/shem-golem.ts may import, each local and synchronous. */
const GOLEM_MODULES = {
  "golem:api/context@1.5.0": "currentContext: the invocation's own context, local",
  "golem:api/host@1.5.0": "generateIdempotencyKey: a local, synchronous host call"
}
/** The agent definitions outside `helperAgent`, by the line that makes each, and why. */
const DEFINITIONS = {
  "defineAgent({ name: type, mode: \"durable\", id: kind === \"actor\"": "refusedClient: the fixed `refused` of an origin of any protocol, its one call stepped where it is made (`tellRefused`)",
  "const def = defineAgent({ ...spec, methods })": "helperAgent itself",
  "const AbsentLog: any = defineAgent(": "tests only: a log client with a method its agent lacks (closingProbe)",
  "const ShemCall: any = defineAgent(": "the outside caller's waiter, called by the router (an ephemeral agent), never in an actor's turn"
}
/** Clients got outside the helpers', by what each is got from, and what its line must step. */
const CLIENTS = {
  "refusedClient(o.kind, o.type).client.get(": "hostStep(c.refused.trigger(",
  "AbsentLog.client.get(": "closingProbe"
}
const HELPERS = /(?:^|[^\w.])(Reaper|Sender|Waker|Creator|ShemFunction|ShemLog|agentOf\([^()]*\)!?|inboxOf\([^()]*\))\.client\.get\(/

const rule = (provider, beat) => {
  const problems = []
  // 1.
  const imports = [...provider.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s+from\s+"@golemcloud\/effect-golem"/gm)]
  if (imports.length === 0) problems.push("no import from @golemcloud/effect-golem found")
  for (const m of imports) {
    if (m[1] !== undefined) continue
    for (const raw of m[2].split(",")) {
      const name = raw.trim().split(/\s+as\s+/)[0]
      if (name !== "" && !Object.hasOwn(ALLOWED, name)) problems.push(`src/shem-golem.ts takes ${name} from @golemcloud/effect-golem, not through src/turn-beat.ts and not allowed`)
    }
  }
  const stepped = /^import\s+\{([^}]*)\}\s+from\s+"\.\/turn-beat\.js"/m.exec(provider)
  for (const name of ["Agents", "hostStep", "Reflection", "TurnBeat"])
    if (stepped === null || !stepped[1].split(",").map((x) => x.trim()).includes(name)) problems.push(`src/shem-golem.ts does not take ${name} from ./turn-beat.js`)
  for (const m of provider.matchAll(/^import\s+(?:\*\s+as\s+\w+|\{[^}]*\})\s+from\s+"(golem:[^"]+)"/gm))
    if (!Object.hasOwn(GOLEM_MODULES, m[1])) problems.push(`src/shem-golem.ts imports ${m[1]}, not allowed`)
  // 2.
  const lines = provider.split("\n")
  lines.forEach((line, i) => {
    if (/(?:^|[^\w.])defineAgent\(/.test(line) && !Object.keys(DEFINITIONS).some((d) => line.includes(d)))
      problems.push(`src/shem-golem.ts:${i + 1} defines an agent outside the helpers, not allowed: ${line.trim().slice(0, 120)}`)
    for (const m of line.matchAll(/\.client\.get\(/g)) {
      const before = line.slice(0, m.index + ".client.get(".length)
      if (HELPERS.test(before.slice(Math.max(0, before.length - 80)))) continue
      const allowed = Object.entries(CLIENTS).find(([from]) => before.endsWith(from))
      if (allowed === undefined) problems.push(`src/shem-golem.ts:${i + 1} gets a client of an agent that is no helper's, not allowed: ${line.trim().slice(0, 120)}`)
      else if (!line.includes(allowed[1])) problems.push(`src/shem-golem.ts:${i + 1} gets ${allowed[0]} without ${allowed[1]} on its line`)
    }
  })
  // 3.
  for (const [what, text] of [
    ["call", "const call: any = (input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(Effect.mapError(m(x), named)))"],
    ["trigger", "call.trigger = (input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(m.trigger(x)))"],
    ["schedule", "call.schedule = (at: unknown, input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(m.schedule(at, x)))"],
    ["scoped call", "call.withScopeCard = (card: unknown) => (input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(Effect.mapError(m.withScopeCard(card)(x), named)))"]
  ]) if (!provider.includes(text)) problems.push(`\`enveloped\` does not step a helper method's ${what}`)
  if (!provider.includes("Object.keys(B[role]).filter((k) => typeof remote[k] === \"function\").map((k) => [k, enveloped(role, agent, k, remote[k])])"))
    problems.push("a helper client's methods are not all enveloped (`remoteOf`)")
  // 4.
  const objectOf = (name) => {
    const at = beat.indexOf(`export const ${name} = {`)
    const end = at < 0 ? -1 : beat.indexOf("} as const", at)
    return end < 0 ? undefined : beat.slice(at, end)
  }
  for (const [name, golem] of [["Agents", "GolemAgents"], ["Reflection", "GolemReflection"]]) {
    const body = objectOf(name)
    if (body === undefined) { problems.push(`src/turn-beat.ts has no ${name}`); continue }
    const members = body.split("\n").filter((l) => l.includes(`${golem}.`))
    if (members.length === 0) problems.push(`src/turn-beat.ts's ${name} has no member`)
    for (const l of members) if (!l.includes(`hostStep(${golem}.`)) problems.push(`src/turn-beat.ts's ${name} member not stepped: ${l.trim()}`)
  }
  if (!beat.includes("beat === undefined ? e : Effect.andThen(Effect.provideService(beat, TurnBeat, undefined), e)"))
    problems.push("src/turn-beat.ts's hostStep does not run the beat, with none under way, before the call")
  // 5.
  if (!provider.includes("const turned = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.provideService(e, TurnBeat, Effect.orDie(heartbeat(undefined))"))
    problems.push("an actor's agent has no beat (`turned`, its heartbeat)")
  if (!provider.includes("deliver: ({ wire: given }: { wire: string }) => turned(Effect.gen(")) problems.push("an actor's `deliver` does not run under its beat")
  if (!provider.includes("return turned(Effect.andThen(Effect.logWarning(`shem-golem: ${name}'s call was refused: ${text}`), deliverAll([end.wire])))"))
    problems.push("an actor's `refused` does not run under its beat")
  return problems
}

const provider = readFileSync(providerFile, "utf8"), beat = readFileSync(beatFile, "utf8")
let failed = false
const found = rule(provider, beat)
if (found.length === 0) console.log("ok - turn-beat rule: every awaited host call of src/shem-golem.ts is stepped, and an actor's wire methods run under its beat")
else { failed = true; for (const p of found) console.log(`not ok - turn-beat rule: ${p}`) }

if (process.argv.includes("--mutants")) {
  const same = (x) => x
  const mutants = {
    "metadata-raw": [(s) => s.replace("import { defineAgent, defineConfig, Http,", "import { Agents as RawAgents, defineAgent, defineConfig, Http,"), same],
    "definition-raw": [(s) => s.replace("  const ShemLog: any = helperAgent(\"log\", {", "  const RawLog: any = defineAgent({ name: \"raw\", mode: \"durable\", id: { name: Schema.String }, methods: {} } as any)\n  const ShemLog: any = helperAgent(\"log\", {"), same],
    "tell-unstepped": [(s) => s.replace("(c: any) => hostStep(c.refused.trigger({ callId: o.callId, text })))).pipe(", "(c: any) => c.refused.trigger({ callId: o.callId, text }))).pipe("), same],
    "envelope-unstepped": [(s) => s.replace("call.trigger = (input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(m.trigger(x)))", "call.trigger = (input: unknown) => Effect.flatMap(enc(input), (x) => m.trigger(x))"), same],
    "member-unstepped": [same, (b) => b.replace("getAgentMetadata: ((id) => hostStep(GolemAgents.getAgentMetadata(id)))", "getAgentMetadata: ((id) => GolemAgents.getAgentMetadata(id))")],
    "deliver-unturned": [(s) => s.replace("deliver: ({ wire: given }: { wire: string }) => turned(Effect.gen(", "deliver: ({ wire: given }: { wire: string }) => (Effect.gen("), same],
    "beat-recursive": [same, (b) => b.replace("Effect.andThen(Effect.provideService(beat, TurnBeat, undefined), e)", "Effect.andThen(beat, e)")]
  }
  for (const [name, [fp, fb]] of Object.entries(mutants)) {
    const p = fp(provider), b = fb(beat)
    if (p === provider && b === beat) { failed = true; console.log(`not ok - turn-beat mutant ${name}: it does not apply`); continue }
    const m = rule(p, b)
    if (m.length > 0) console.log(`ok - turn-beat mutant ${name} caught: ${m[0]}`)
    else { failed = true; console.log(`not ok - turn-beat mutant ${name}: not caught`) }
  }
}
process.exit(failed ? 1 : 0)

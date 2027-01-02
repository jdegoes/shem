// Ticket 32's fix 1 (ii) and (iii), checked with no server: an invocation's host calls do not depend on what an earlier
// invocation of its agent left in memory, so a replay from a snapshot (an instance rebuilt with nothing in memory) makes
// the calls the original run made.
// - The model (src/turn-scoped.ts, the provider's registry): an agent keeps caches that each save a host call; a history
//   of invocations runs on one instance, then from every point of it on a fresh instance (a replay from a snapshot taken
//   there): each invocation's host calls must be the same in both. Every history of up to 3 invocations, each using up
//   to 2 of 3 keys, over 2 caches. Mutant `begin-keeps` (`beginTurn` empties nothing) diverges.
// - The rule, over src/shem-golem.ts: every Map, Set or `let` an instance keeps (declared at the module's level, in
//   `host`'s body, or in an agent's `methods`, all of which run once per instance) is registered turn-scoped
//   (`turnScoped(TURN, …)`), or is on the allow-list below with its reason; every handler `steady` wraps, and the
//   router's request, begins a turn (`inTurn`, `turnEffect`). Facts about an agent's history are kept in its state
//   instead (an actor's `inboxesEnded` and `refusedOpen`): checked here too, as no longer in memory. And
//   no key is drawn from memory (`Idempotency.fresh`, `Math.random`): a handle names an agent in a host call.
//   Mutants: `made-unscoped` (`made` a plain Map), `refused-open-in-memory` (an actor's `refusedOpen` a `let` of
//   its own again), `ended-in-memory` (an actor's ended inboxes not kept in its state),
//   `turn-not-begun` (`inTurn` empties nothing), `router-not-turned` (the router's request not a turn),
//   `fresh-counter` (a record's handle drawn by `Idempotency.fresh` again): each must be refused.
//   node scripts/turn-cache-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const here = dirname(fileURLToPath(import.meta.url))
const registryFile = join(here, "..", "src", "turn-scoped.ts")
const providerFile = join(here, "..", "src", "shem-golem.ts")

// ---- the model
/** An agent with `caches` caches on registry `turn`: an invocation uses keys of caches, each use a hit (no host call) or
 *  a miss (the host call, then kept). The host calls it makes, in order. */
const agent = (reg) => {
  const turn = reg.makeTurn()
  const caches = [reg.turnScoped(turn, "a", new Map()), reg.turnScoped(turn, "b", new Map())]
  return (uses) => {
    reg.beginTurn(turn)
    const calls = []
    for (const [c, k] of uses) {
      if (caches[c].has(k)) continue
      reg.missed(turn, c === 0 ? "a" : "b")
      calls.push(`${c}:${k}`)
      caches[c].set(k, true)
    }
    return { calls: calls.join(" "), misses: reg.misses(turn).n }
  }
}
const USES = (() => {
  const one = []
  for (let c = 0; c < 2; c++) for (let k = 0; k < 3; k++) one.push([c, k])
  const out = [[]]
  for (const u of one) out.push([u])
  for (const u of one) for (const v of one) out.push([u, v])
  return out
})()
const explore = (reg) => {
  let explored = 0, wrong
  const histories = function* (n, prefix = []) {
    if (prefix.length === n) { yield prefix; return }
    for (const u of USES) yield* histories(n, [...prefix, u])
  }
  for (let n = 1; n <= 3 && wrong === undefined; n++) {
    for (const h of histories(n)) {
      const original = agent(reg)
      const ran = h.map((uses) => original(uses))
      for (let at = 1; at < h.length && wrong === undefined; at++) {
        const rebuilt = agent(reg)
        for (let i = at; i < h.length; i++) {
          const again = rebuilt(h[i])
          if (again.calls !== ran[i].calls) { wrong = `invocation ${i + 1} of ${JSON.stringify(h)}: host calls [${ran[i].calls}] in the run, [${again.calls}] replayed from a snapshot after invocation ${at}`; break }
          if (again.misses !== ran[i].misses) { wrong = `invocation ${i + 1} of ${JSON.stringify(h)}: ${ran[i].misses} misses counted in the run, ${again.misses} replayed`; break }
        }
      }
      explored++
      if (wrong !== undefined) break
    }
  }
  return { wrong, explored }
}

// ---- the rule
/** Every Map, Set or `let` an instance keeps, as an Array of `{ name, scope, scoped, line }`; and the problems found. */
const ALLOW = {
  // (the module's)
  "module:probeBumps": "for tests only (traced): `ShemLog.keyBump`'s count, kept outside state on purpose so a snapshot recovery shows (scripts/fresh-key-replay.mjs); no handler reads it but `keyProbe`, which keeps it as a measure",
  "module:SLOTTED": "the inbox methods that address a slot, from the wire bodies as the module loads (decision 591): never changed after",
  "module:WRITER_WORDS": "the words of a call's writer to its inbox, a constant (decision 591): never changed after",
  "host:heldHandedOff": "how many failures a router has handed off while it holds a call (`heldFailed`, traced, told on its polls; ticket 145): only routers count them, ephemeral agents Golem never replays, each invocation an instance of its own",
  "host:slotNow": "the slot an inbox's invocation acts on (`viaSlot`, decision 591): set before its method runs and cleared after it in that invocation, so it is unset at every invocation's start, in the run and in a replay; it decides no host call",
  "host:poolName": "a pool inbox's own handle (decision 591), written from its state by `viaSlot` before any read in that invocation; for log lines only, no host call",
  "module:turnTraced": "each host's `traced`, pushed once as the module loads (a host per component, called at load): never changed after, so every turn reads the same",
  // (host's)
  "host:readAtStart": "set once `cleanup` has been read in this agent (`readCleanup`): it reads the environment, which Golem gives the instance at its start, and makes no host call; a replayed instance reads it again at its start, as the run did",
  "host:agents": "Golem agent type definitions by actor type, made on first use (`agentOf`): pure, no host call, and the same whatever is in it (a lazy setup, turn-invariant)",
  "host:inboxes": "the same for inbox types (`inboxOf`)",
  "host:streaming": "the streaming methods of each actor type, filled as the module loads from the definitions: never changed after",
  "host:hosted": "the actor types this component hosts, from `options`, as the module loads: never changed after",
  "host:remote": "the actor types other components host, from `options`, as the module loads: never changed after",
  "host:known": "hosted and remote together, as the module loads: never changed after",
  "host:agentNames": "Golem agent names, filled as the module loads to refuse clashes: never changed after",
  "host:lateHeldFor": "tests only (traced, an element marked `late`): held across an actor's turns by design (router-stream-late-element), so not turn-scoped; no check replays an agent holding one",
  "host:lateEnded": "tests only, as `lateHeldFor`",
  "host:createBoundForTest": "tests only (traced): written by a router's request at its start, before any read, and read in that request; an ephemeral router runs one request per instance, and no other agent writes it (undefined there)",
  "host:stallFirstForTest": "tests only (traced): written by a worker's `run` at its start, before any read, and read in that run; a worker's one invocation is its run",
  "host:inFlight": "the owned calls under way (src/owned-gate.ts): each begins and ends within its invocation (an uninterruptible acquire-use-release), so it is empty at every invocation's start, in the run and in a replay",
  "host:idleWaiters": "releases waiting for those calls: each waits within its invocation, so it is empty at every invocation's start, as `inFlight`",
  "host:contextKeysSaid": "tests only (traced): whether the invocation context's attribute keys were logged; it decides a console line only, no host call"
}
const MOVED = ["refusedOpen"]
const rule = (source) => {
  const sf = ts.createSourceFile("shem-golem.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found = [], problems = []
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  /** The instance scope a declaration is in: "module", "host", "methods", or undefined (per call). */
  const scopeOf = (node) => {
    for (let p = node.parent; p !== undefined; p = p.parent) {
      if (ts.isSourceFile(p)) return "module"
      if ((ts.isFunctionDeclaration(p) && p.name?.text === "host") || (ts.isArrowFunction(p) && ts.isVariableDeclaration(p.parent) && p.parent.name.getText(sf) === "host")) return "host"
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p) || ts.isMethodDeclaration(p)) && ts.isPropertyAssignment(p.parent) && p.parent.name.getText(sf) === "methods") return "methods"
      if (ts.isFunctionLike(p)) return undefined
    }
    return "module"
  }
  const mutableInit = (init) => {
    if (init === undefined) return false
    let e = init
    while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression?.(e)) e = e.expression
    if (ts.isNewExpression(e) && ["Map", "Set", "WeakMap", "WeakSet"].includes(e.expression.getText(sf))) return true
    if (ts.isCallExpression(e) && e.expression.getText(sf) === "turnScoped") return true
    if (ts.isArrayLiteralExpression(e) && e.elements.length === 0) return true
    return false
  }
  const visit = (node) => {
    if (ts.isVariableDeclarationList(node)) {
      const isLet = (node.flags & ts.NodeFlags.Let) !== 0
      for (const d of node.declarations) {
        const scope = scopeOf(node)
        if (scope === undefined) continue
        // (a loop's own variable is per iteration, not kept)
        if (ts.isForOfStatement(node.parent) || ts.isForInStatement(node.parent) || ts.isForStatement(node.parent)) continue
        if (!isLet && !mutableInit(d.initializer)) continue
        const names = ts.isIdentifier(d.name) ? [d.name.text] : []
        for (const name of names) {
          let init = d.initializer
          while (init !== undefined && (ts.isAsExpression(init) || ts.isParenthesizedExpression(init))) init = init.expression
          const scoped = init !== undefined && ts.isCallExpression(init) && init.expression.getText(sf) === "turnScoped" && init.arguments[0]?.getText(sf) === "TURN"
          found.push({ name, scope, scoped, line: lineOf(d), let: isLet })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  const instanceScope = (f) => f.scope === "methods" ? "host" : f.scope
  for (const f of found) {
    if (f.scoped && !f.let) continue
    const key = `${instanceScope(f)}:${f.name}`
    if (ALLOW[key] !== undefined) continue
    if (MOVED.includes(f.name)) { problems.push(`${f.name} (line ${f.line}) is kept in memory again: it is a fact of the agent's history, kept in its state`); continue }
    problems.push(`${f.name} (line ${f.line}, ${f.scope}) is an instance's ${f.let ? "let" : "Map or Set"}, neither turn-scoped (turnScoped(TURN, …)) nor on the allow-list`)
  }
  for (const key of Object.keys(ALLOW)) if (!found.some((f) => `${instanceScope(f)}:${f.name}` === key)) problems.push(`the allow-list names ${key}, which is not there: drop it`)
  // (the turn's start: every handler `steady` wraps, `init` too, and the router's request)
  const steady = /const steady = [^]*?\n\}\) as I/.exec(source)?.[0] ?? ""
  // (a method is a turn through `crashedTurn` when its crashed turn is dropped, else `awaitedTurn`, decision 1086; each
  // begins the turn as `inTurn` does)
  if (!/init: inTurn\("init", impl\.init\)/.test(steady) || !/crashedTurn\(k, f/.test(steady) || !/awaitedTurn\(k, f/.test(steady)) problems.push("`steady` does not run each handler as a turn (`inTurn`, `crashedTurn`, `awaitedTurn`)")
  for (const w of ["inTurn", "crashedTurn", "awaitedTurn"]) {
    const body = new RegExp(`const ${w} = [^]*?\\n\\}`).exec(source)?.[0] ?? ""
    if (!/beginTurn\(TURN\)/.test(body)) problems.push(`\`${w}\` does not begin a turn (\`beginTurn(TURN)\`)`)
  }
  const turnEffect = /const turnEffect = [^\n]*\n[^\n]*/.exec(source)?.[0] ?? ""
  if (!/beginTurn\(TURN\)/.test(turnEffect)) problems.push("`turnEffect` does not begin a turn (`beginTurn(TURN)`)")
  if (!/Routes\.add\("\*", "\/\*", turnEffect\(/.test(source)) problems.push("the router's request is not run as a turn (`turnEffect`)")
  // (every agent's implementation goes through `steady`)
  const implemented = source.split(".implement(").length - 1, steadied = source.split(".implement(steady(").length - 1
  if (implemented - 1 !== steadied) problems.push(`${implemented - 1 - steadied} agent implementation(s) not wrapped in \`steady\``)
  // (the facts moved into an actor's state are read from it)
  for (const field of ["inboxesEnded", "refusedOpen"]) if (!new RegExp(`\\b${field}: Schema\\.optional`).test(source)) problems.push(`State has no ${field}`)
  const memo = /const memo: TargetMemo = \{[^]*?\n      \}/.exec(source)?.[0] ?? ""
  for (const [field, kept] of [["ended", "s.inboxesEnded"]]) if (!new RegExp(`\\b${field}: \\{ read: Effect\\.map\\(Ref\\.get\\(state\\), \\(s\\) => ${kept.replace(".", "\\.")}`).test(memo)) problems.push(`an actor's memo does not keep ${field} in its state (${kept})`)
  // (no key drawn from memory: Shem's `Idempotency.fresh` counts in a module-level `let`, and QuickJS's `Math.random` is
  // a generator seeded once per instance, so a rebuilt instance draws other keys, which name agents in host calls)
  for (const drawn of ["Idempotency.fresh(", "Math.random("]) if (source.includes(drawn)) problems.push(`${drawn}) draws a key from memory, not turn-invariant: use \`freshKey\``)
  return { found, problems }
}

let failed = false
const model = explore(await import(registryFile))
if (model.wrong === undefined && model.explored > 0) console.log(`ok - turn-cache model: every invocation's host calls the same replayed from any snapshot (${model.explored} histories)`)
else { failed = true; console.log(`not ok - turn-cache model: ${model.wrong ?? "nothing explored"}`) }
const source = readFileSync(providerFile, "utf8")
const r = rule(source)
const scoped = r.found.filter((f) => f.scoped).map((f) => f.name)
if (r.problems.length === 0 && scoped.length > 0) console.log(`ok - turn-cache rule: ${r.found.length} kept by an instance, turn-scoped ${scoped.join(", ")}, the rest allowed with reasons`)
else { failed = true; for (const p of r.problems) console.log(`not ok - turn-cache rule: ${p}`); if (scoped.length === 0) console.log("not ok - turn-cache rule: no cache turn-scoped") }

if (process.argv.includes("--mutants")) {
  const dir = mkdtempSync(join(tmpdir(), "turn-cache-check-"))
  try {
    const registry = readFileSync(registryFile, "utf8")
    const m1 = registry.replace("  for (const c of turn.caches) c.cache.clear()\n", "")
    if (m1 === registry) { failed = true; console.log("not ok - turn-cache mutant begin-keeps: it does not apply") }
    else {
      const p = join(dir, "begin-keeps.ts")
      writeFileSync(p, m1)
      const m = explore(await import(p))
      if (m.wrong !== undefined) console.log(`ok - turn-cache mutant begin-keeps caught: ${m.wrong}`)
      else { failed = true; console.log("not ok - turn-cache mutant begin-keeps: not caught") }
    }
    const mutants = {
      "made-unscoped": (s) => s.replace('const made = turnScoped(TURN, "made", new Map<string, true>())', "const made = new Map<string, true>()"),
      "refused-open-in-memory": (s) => s.replace("      const deliverOne = (wire: string, local: Array<string>, retried?: number, crash?: { readonly defect: unknown }) =>", "      let refusedOpen = false\n      const deliverOne = (wire: string, local: Array<string>, retried?: number, crash?: { readonly defect: unknown }) =>"),
      "ended-in-memory": (s) => s.replace(/\n        ended: \{ read: Effect\.map\(Ref\.get\(state\), \(s\) => s\.inboxesEnded[^\n]*/, ""),
      "fresh-counter": (s) => s.replace("const kept = `rc-${freshKey()}`", "const kept = `rc-${Idempotency.fresh()}`"),
      "turn-not-begun": (s) => s.replace("  beginTurn(TURN)\n  return steadyResult(handler, f(...a))", "  return steadyResult(handler, f(...a))"),
      "router-not-turned": (s) => s.replace('Routes.add("*", "/*", turnEffect("http", guarded))', 'Routes.add("*", "/*", steadily(guarded))')
    }
    for (const [name, f] of Object.entries(mutants)) {
      const mutated = f(source)
      if (mutated === source) { failed = true; console.log(`not ok - turn-cache mutant ${name}: it does not apply`); continue }
      const m = rule(mutated)
      if (m.problems.length > 0) console.log(`ok - turn-cache mutant ${name} caught: ${m.problems[0]}`)
      else { failed = true; console.log(`not ok - turn-cache mutant ${name}: not caught`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(failed ? 1 : 0)

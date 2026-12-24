// Q-gate (Invariant Q, the judge's ruling: a deletable agent receives only what its holder sends; since decision 503
// it deletes itself only from its closing work, behind `deleteHelpers`), static, over src/shem-golem.ts:
//   1. and 2. (retired with the mover by decision 509: one move per ask from its holder, nothing scheduled into a
//      mover. Rule 15 keeps the mover from coming back.)
//   3. every self-deletion is behind the switch (decision 503, ticket 91): `selfDelete` returns at once unless
//      `deleteHelpers` is on, so with it off no helper is ever deleted (mutant `delete-without-switch`). (Its first
//      half, the mover's `reclaimed`, went with the mover.)
// Over the whole provider (Invariant Q for every deletable agent, ticket 32; `--provider`, which test.sh runs once the
// provider keeps them, until then they list what is still to change):
//   4. nothing is scheduled into a deletable agent, its own check included (Golem's scheduler is at-least-once, and an
//      arrival during a deletion aborts the server, G32): the only `.schedule(`s are a `deliver.schedule(` into a
//      sender (`interruptAfter`, a pool agent Shem never deletes; an actor's own wake-up was one, into the actor, until
//      decision 670 sent it through its waker), and a timed function call's `run.schedule(` into its own worker, in
//      `keepTimed` and `rearmTimed` (decision 669: a timer agent's due calls scheduled again) only, a worker never deleted (rule 14; mutant `run-scheduled-elsewhere`), and a worker claim
//      agent's `wWatch.schedule(` into itself, in `watchWorkers` only, a pool agent never deleted (decision 598;
//      mutant `watch-scheduled-elsewhere`), by its own name (`self`), never its state's handle (decision 634; rule
//      13's exception, mutant `watch-by-state-handle`), and an actor's wake-up's `wake.schedule(` into its own waker, in
//      the actor's `wake` only, a waker keyed by the actor's agent and index and never deleted (decision 670: both its
//      wake-ups go through the waker, which a deploy's gate holds; mutant `wake-scheduled-elsewhere`);
//   5. no reaper phantom in runtime code: `Reaper.client.newPhantom(`, or a reflective reaper's
//      (`reaper.client.newPhantom(`), whatever its method, `revision` and `pool` included: those phantoms are deploy
//      tooling's alone (scripts/deploy.mjs, through Golem's CLI), and each is an agent left behind. Only the router exemption's `reap` schedules into
//      one (the creator's phantoms are rule 12's; mutants `phantom`, `reflective-reaper`, `runtime-revision-phantom`);
//   6. no relay: none of `viaRelay`, `forwardTo`, `inboxRelayed`, `relayAwait`, `reaperRelay`, `reap` is called (step
//      2f removed every relay; `reap` is left only for a router's own agent, at its request's end, `addFinalizer`);
//   7. every DELETE is a self-DELETE from a closing invocation (`selfDelete`, behind the switch, its path its own id)
//      or an M1 DELETE by a sole holder (`m1Delete`, after `settled`
//      on that helper: behind the same count as its calls into it); none in or from a forked fiber (no host call of
//      the deleter's in flight); none of an actor's agent (Shem never deletes one: each `m1Delete` names a helper's
//      id, `agentIdText(helper.`, and no DELETE path is built from `agentName(`);
//   8. an outside caller's waiter (`waiterCall` and `ShemCall`, Invariant Q's step 2e) is ephemeral, never deleted, and
//      awaits no promise (`Promises.await`, `Promises.create`): an outside caller may invoke it again during a deletion
//      (G32), and an ephemeral agent's wait of 60 s traps it (G27), so it polls its call's inbox instead;
//   9. no awaited call to an ephemeral agent (Invariant Q's step 2f, which took relay-gate.mjs's place with the
//      relays): every line that makes a phantom (`newPhantom(`) triggers or schedules it, no `.invoke(` (a dynamic
//      awaited call) is made, and no client of an ephemeral type of Shem's (the reaper, the waiter) is got by id
//      (`Reaper.client.get(`, `ShemCall.client.get(`). A call under way when its durable caller stopped is made again
//      when Golem replays the caller, and an ephemeral callee keeps no result: before step 2f, the relays' awaited
//      calls (`relayAwait`) were Shem's one exposure to that (G30, withdrawn as Golem's; DR-10's hang was Shem's own).
//  10. a closing method (one whose invocation can delete its own agent) is only ever triggered or scheduled, never
//      awaited (G38): on Golem 1.6.4 an awaited call whose callee deletes itself fails as the deletion fences it,
//      Golem's RPC retry then makes the callee again and runs the method from the start (the DR-10 class), and a
//      retry that lands mid-deletion aborts the server (G32's panic). Closing methods are derived here, per helper
//      (Reaper, ShemFunction, ShemInbox, Waker): a method whose body reaches a
//      DELETE, `remove(self)`, `reap([self])`, `finish(`, `reclaimed(` or `selfDelete(`, directly or through the
//      helper's local functions (`closing`, `recordClosing`, `settle`, ...), transitively. Each helper's expected
//      closing methods must be among those derived, or the derivation is broken;
//  11. (retired by decision 503: it checked the last-word proof, `holderSpoke`, which is gone.)
//   (Rule 10 is ticket 13's rule 4, commit 52c21bde on unmovable-agents, numbered here after this branch's 4 to 9.)
//  12. the creator (`ShemCreator`) is only ever triggered, and deletes nothing (G30, G32, G38; decision 462's Golem
//      work, formerly scripts/creator-gate.mjs): every use of the creator's client is a trigger
//      (`Creator.client.newPhantom({}), (c) => c.<method>.trigger(`), so nothing awaits it, and its definition
//      schedules no deletion (`reap(`). Its component's sender triggers it and looks for what it made in Golem's
//      metadata (`Sender`'s `create` and `makeInbox`); the caller awaits the sender, which is never deleted.
//  13. no agent calls or triggers its own agent (ticket 32): Golem refuses an agent's RPC to itself ("RPC calls to the
//      same agent are not supported"), the call traps, and the agent ends Failed, which is never kept and never
//      deleted (72ccb77b's record, whose `attach` triggered its own `leave`, Failed so, and its reader heard
//      InterruptError). Statically: inside each agent type's own implementation (`const <Type>: any =
//      defineAgent({` to its `} as never))`, the record's `inboxOf(helper.inbox).implement(steady({`, an actor's
//      `actorAgent(name, ...).implement(steady({`), no client of that same type is got (`<Type>.client.get(`,
//      `.getPhantom(`, `.newPhantom(`; for the inbox also `inboxOf(...).client.`, for an actor `agentOf(name)`, its
//      own type), whatever the key, unless the line is listed in `SELF_EXCEPTIONS` with why its use is no RPC to itself
//      or its key provably differs: today two, a timer agent's due call triggered on the pooled worker it claimed
//      (a `w-3-` key, never a `timers-` one, decision 599), and a worker claim agent's watch, a `wWatch.schedule(` into itself
//      (decision 598), each with its next line checked to be that schedule. A call by its own id needs
//      a dynamic call, `.invoke(`, which rule 9 refuses everywhere. Its first run found one more, a defect, since
//      fixed: the input agent's `release` triggered its own `settle` (06de53f3), so an input agent released with no
//      close to come Failed (the input is a pool inbox's slot now, decision 591; mutant `release-self-trigger` there).
//      An actor's wake-up was a third, a `deliver.schedule(` into itself, until decision 670 sent it through its waker;
//      an actor's trigger or awaited call of its own is refused (mutant `actor-self-trigger`).
//  14. a timed function call's worker is never deleted (decision 504's function half; the router's `ShemTimer` it
//      replaced, and its rule, are gone): `keepTimed` marks the call's wire `timed: true`, and every `selfDelete(` in
//      `ShemFunction`'s implementation is behind `!timed`. So its scheduled `run` (rule 4), which Golem may deliver
//      twice, and an awaited `cancelTimed` meet no deletion (G32, G38; mutants `timed-worker-deletes`,
//      `timed-unmarked`). It becomes deletable once G32, G38 and G55 are fixed (ticket 91).
//  15. a helper type decision 509 removed is not back: its type name appears nowhere in the provider. `ShemSettler`
//      (it completed the promise of a router from before ticket 26, migration code; mutant `settler-back`), and the
//      newest-code-wins backstop's `ShemMover`, `ShemMoveLease` and `ShemDeployed` (ticket 102; mutants `mover-back`,
//      `lease-back`, `deployed-back`), and the router's `ShemTimer` (decision 504: a timed call is kept where it runs;
//      mutant `timer-back`), and a function call's input agent, `ShemFunctionInput` (decision 591: a slot of a pool inbox
//      now; mutant `input-agent-back`). The run's
//      `agent-types` check (scripts/run-agents.mjs) shows that none was made on the server.
//  16. the router makes no Golem promise (decision 509): its calls end through their inboxes, so a promise it made was
//      stored for ever (G31), never completed nor awaited (mutant `router-promise`).
//  17. the router chooses no call's end status itself (decision 635): every end is answered through `answerEnd`, the
//      status core's one mapping gives it (`endStatus`), as on every provider (decision 391); no literal 200, 409, 422,
//      500 or 503 in the router but the answers that are no call's end, each listed with its reason (`END_EXCEPTIONS`;
//      mutant `end-500-local`, the old local 500 for an `Unavailable` end put back).
// Each rule has a mutant, applied here to the source in memory: the gate must refuse each (`--mutants` runs them, and
// test.sh runs both). Rules 10 and 12 to 17 hold over the provider and run with rule 3, always. Rule 9 already holds
// over the provider, so it runs with rule 3, always, as relay-gate.mjs
// did before it. A mutant of rules 4 to 9 is caught when it adds a refusal the source does not have. Each mutant names
// its rule (`RULE_OF`) and is caught only by a refusal of that rule, never by another's; a gate that throws is a
// harness error, no verdict. The control is the unmutated source, refused by none. A self-test mutant per set (one
// rule's mutant judged by another rule) must be reported not caught.
//   node scripts/q-gate.mjs [--mutants] [--provider] [<file>]
import { readFileSync } from "node:fs"

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith("--")) ?? new URL("../src/shem-golem.ts", import.meta.url).pathname
const source = readFileSync(file, "utf8")

/** The text from `start` (its first occurrence) to `end` (its first occurrence after), or a failure. */
const between = (text, start, end) => {
  const i = text.indexOf(start)
  if (i < 0) throw new Error(`not found: ${start}`)
  const j = text.indexOf(end, i + start.length)
  if (j < 0) throw new Error(`not found after ${start}: ${end}`)
  return text.slice(i, j)
}
/** The block headers (lines that open a brace) enclosing each line of `text`, by line. */
const enclosing = (text) => {
  const stack = [], out = []
  for (const line of text.split("\n")) {
    out.push([...stack])
    const net = (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length
    for (let k = 0; k < net; k++) stack.push(line.trim())
    for (let k = 0; k > net; k--) stack.pop()
  }
  return out
}
const gate = (src) => {
  const wrong = []
  // 3. `selfDelete` behind the switch
  const del = between(src, "  const selfDelete = (", "  /** A holder as a helper registers it")
  if (!/=> Effect\.gen\(function\* \(\) \{\n    if \(!deleting\) return\n/.test(del)) wrong.push("rule 3: selfDelete is not behind the switch: it may delete with deleteHelpers off (decision 503)")
  if (!/const deleting = options\.deleteHelpers === true\n/.test(src)) wrong.push("rule 3: the switch is not deleteHelpers, off unless set to true")
  return wrong
}

/** The text of the region `const <name> = (` up to the next line indented as little (its end), or undefined. */
const region = (src, name) => {
  const lines = src.split("\n")
  const i = lines.findIndex((l) => new RegExp(`^(\\s*)const ${name} = `).test(l))
  if (i < 0) return undefined
  const indent = lines[i].match(/^\s*/)[0].length
  let j = i + 1
  while (j < lines.length && !(lines[j].trim() !== "" && lines[j].match(/^\s*/)[0].length <= indent && !/^\s*[)}\]]/.test(lines[j]))) j++
  return { start: i, end: j, text: lines.slice(i, j).join("\n") }
}
/** Rules 4 to 7 over the whole provider: each refusal `{ at, rule, code }` (its line, 1-based). */
const providerGate = (src) => {
  const out = []
  const lines = src.split("\n")
  const code = (l) => l.replace(/\/\/.*$/, "")
  const isComment = (l) => /^\s*(\/\/|\*|\/\*\*)/.test(l)
  const regions = ["reclaimed", "selfDelete", "m1Delete"].map((n) => [n, region(src, n)]).filter(([, r]) => r !== undefined)
  const inRegion = (i) => regions.find(([, r]) => i >= r.start && i < r.end)?.[0]
  // (the router exemption, rules 4 to 7: a router's own agent is deleted by the reaper once its request has ended (`reap`,
  // `routed`'s finalizer), routers being no helper of Invariant Q's, which nothing else calls. Exempt are the reaper's
  // `reap` method and the `reap` function that schedules it, and a call of `reap` elsewhere only as `reap([router])`;
  // any other `reap(` call is refused (mutant `reap-a-helper`))
  const reaperImpl = (() => { const i = lines.findIndex((l) => /^\s*reap: \(\{ names, attempt \}/.test(l)); if (i < 0) return undefined; const r = region(src.split("\n").slice(i).join("\n").replace(/^(\s*)reap: /, "$1const reap_ = "), "reap_"); return r && { start: i, end: i + r.end } })()
  const reapFn = region(src, "reap")
  const keeper = region(src, "keepTimed"), rearmer = region(src, "rearmTimed")
  const watcher = region(src, "watchWorkers")
  // (an actor's wake-up scheduled into its own waker, in the actor's `wake` only: a waker keyed by the actor's agent and
  // index, never deleted (a record's `rc:` waker, which deletes itself, is never scheduled), decision 670)
  const waking = region(src, "wake")
  const exempt = (i, c) => (reaperImpl !== undefined && i >= reaperImpl.start && i < reaperImpl.end) || (reapFn !== undefined && i >= reapFn.start && i < reapFn.end)
    || /(?<![\w.])reap\(\[router\]\)/.test(c) && !/(?<![\w.])reap\((?!\[router\]\))/.test(c)
  lines.forEach((l, i) => {
    if (isComment(l)) return
    const c = code(l)
    const say = (rule, what) => { if (rule >= 4 && rule <= 7 && exempt(i, c)) return; out.push({ at: i + 1, rule, code: `${what}: ${l.trim().slice(0, 140)}` }) }
    // (the one other: a timed call's `run`, into its own worker, in `keepTimed` only, a worker never deleted: rule 14)
    for (const m of c.matchAll(/\.(\w+)\.schedule\(/g)) if (m[1] !== "deliver" && !(m[1] === "run" && [keeper, rearmer].some((r) => r !== undefined && i >= r.start && i < r.end)) && !(m[1] === "wWatch" && watcher !== undefined && i >= watcher.start && i < watcher.end) && !(m[1] === "wake" && waking !== undefined && i >= waking.start && i < waking.end)) say(4, `a schedule into a deletable agent (${m[1]})`)
    // (the creator's phantoms are rule 12's: only triggered, and the creator deletes nothing)
    // (the static client, `Reaper.`, or a reflective one, a reaper type found by `Reflection` (`reaper.`), whatever its
    // method: `revision` and `pool` are deploy tooling's, ticket 32's fix 4)
    if (/\b[Rr]eaper\w*\.client\.newPhantom\(/.test(c)) say(5, /"revision"|\.revision\b/.test(c) ? "a runtime revision phantom (deploy tooling's alone: read the register)" : "a reaper phantom")
    for (const m of c.matchAll(/(?<![\w.])(viaRelay|forwardTo|inboxRelayed|relayAwait|reaperRelay|reap)\(/g)) if (!new RegExp(`const ${m[1]} = `).test(c)) say(6, `a relay or reaper (${m[1]})`)
    if (/method: "DELETE"/.test(c)) {
      const r = inRegion(i)
      if (r === undefined) say(7, "a DELETE outside reclaimed, selfDelete and m1Delete")
      if (/agentName\(/.test(c)) say(7, "a DELETE of an actor's agent")
    }
    if (/(?<![\w.])(selfDelete|m1Delete)\(/.test(c) && !/const (selfDelete|m1Delete) = /.test(c) && /fork/i.test(c)) say(7, "a DELETE from a forked fiber")
    if (/(?<![\w.])m1Delete\(/.test(c) && !/const m1Delete = /.test(c) && !/agentIdText\(helper\./.test(c)) say(7, "an M1 DELETE of no helper's id")
    if (/newPhantom\(/.test(c) && (!/\.(trigger|schedule)\(/.test(c) || /\.invoke\(/.test(c))) say(9, "a phantom reached other than by a trigger or a schedule")
    else if (/\.invoke\(/.test(c)) say(9, "an awaited call (.invoke)")
    if (/\b(Reaper|ShemCall)\.client\.get\(/.test(c)) say(9, "an ephemeral agent of Shem's got by id")
  })
  const w0 = src.indexOf("  const waiterCall = "), w1 = src.indexOf("  if (options.http !== undefined) {")
  if (w0 < 0 || w1 < w0) out.push({ at: 1, rule: 8, code: "the waiter (waiterCall, then ShemCall) not found" })
  else {
    const first = src.slice(0, w0).split("\n").length, waiter = src.slice(w0, w1)
    waiter.split("\n").forEach((l, k) => {
      if (isComment(l)) return
      if (/Promises\.(await|create)\b/.test(code(l))) out.push({ at: first + k, rule: 8, code: `the waiter awaits a promise: ${l.trim().slice(0, 140)}` })
    })
    if (!/name: helper\.call,\n[^\n]*\n\s*mode: "ephemeral",/.test(waiter)) out.push({ at: first, rule: 8, code: "the waiter (ShemCall) is not ephemeral" })
  }
  for (const [name, r] of regions) {
    const at = r.start + 1, d = r.text.indexOf('method: "DELETE"')
    const say = (what) => out.push({ at, rule: 7, code: `${name}: ${what}` })
    if (/\bfork/i.test(r.text)) say("forks a fiber (a host call of the deleter's may be in flight at its DELETE)")
    if (name === "selfDelete") {
      if (d < 0 || !/if \(!deleting\) return/.test(r.text.slice(0, d))) say("its DELETE is not behind the switch")
      if (!/encodeURIComponent\(self\)/.test(r.text)) say("its DELETE's path is not its own id")
    }
    if (name === "m1Delete") {
      const settledAt = r.text.indexOf("settled(")
      if (d < 0 || settledAt < 0 || settledAt > d) say("its DELETE is not behind settled on the helper")
    }
  }
  return out
}

/** Each helper type: its definition's first line, and its expected closing methods (a check of the derivation). */
const HELPERS = [
  ["Reaper", "  const Reaper: any = helperAgent(\"reaper\", {", ["reap"]],
  ["ShemFunction", '  const ShemFunction: any = helperAgent("fn", {', ["run"]],
  ["ShemInbox", "  const ShemInbox: any = inboxOf(helper.inbox).implement(steady({", ["close", "letGo", "leave", "expire"]],
  ["Waker", '  const Waker: any = helperAgent("waker", {', ["expireAt"]]
]
/** Whether `body` uses the local function `name` (a call, or a `yield*` of an Effect), not a key or a definition. */
const uses = (body, name) => new RegExp(`(?<![\\w.])${name}\\b(?!\\s*[:=])`).test(body)
const CLOSES = /method: "DELETE"|\bremove\(self\)|\breap\(\[self\]\)|\bfinish\(|\breclaimed\(|\bselfDelete\(/
/** Each helper type's closing methods: its methods (the keys of its implementation's methods object, each body running
 *  to the next key at its indentation) whose body can delete its own agent, directly or through the helper's local
 *  functions (`const <name> = `, each running to the next at its indentation), derived to a fixed point. */
function closingMethods(src) {
  const out = {}
  for (const [type, start] of HELPERS) {
    // (comments stripped: a comment that names a local function does not use it)
    const text = between(src, start, "  } as never))\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1")
    const impl = text.slice(text.indexOf("methods:", text.indexOf("implement(steady({") >= 0 ? text.indexOf("implement(steady({") : 0))
    // (its local functions, transitively closing)
    // (only those at the methods closure's own level, the shallowest: not a function's own variables)
    const consts = [...impl.matchAll(/^( +)const (\w+) = /gm)]
    const level = Math.min(...consts.map((m) => m[1].length))
    const top = consts.filter((m) => m[1].length === level)
    const locals = top.map((m, j) => ({ name: m[2], body: impl.slice(m.index, top[j + 1]?.index ?? impl.search(/^ +return \{$/m)) }))
    const closingLocal = new Set()
    for (let grew = true; grew;) {
      grew = false
      for (const l of locals) if (!closingLocal.has(l.name) && (CLOSES.test(l.body) || [...closingLocal].some((n) => n !== l.name && uses(l.body, n)))) { closingLocal.add(l.name); grew = true }
    }
    // (its methods: the first indentation at which a key opens a method in its methods object)
    const keyAt = /^( +)(\w+): (\(|async|!traced|Effect)/m.exec(impl)
    if (keyAt === null) { out[type] = []; continue }
    const keys = [...impl.matchAll(new RegExp(`^ {${keyAt[1].length}}(\\w+): (\\(|async|!traced|Effect)`, "gm"))]
    out[type] = keys.filter((k, j) => {
      const body = impl.slice(k.index, keys[j + 1]?.index ?? impl.length)
      return CLOSES.test(body) || [...closingLocal].some((n) => uses(body, n))
    }).map((k) => k[1])
  }
  return out
}
/** Rule 10 (ticket 13's 4): closing methods only triggered or scheduled. */
const closingGate = (src) => {
  const wrong = []
  const closing = closingMethods(src)
  for (const [type, , need] of HELPERS) for (const m of need) if (!closing[type]?.includes(m)) wrong.push(`rule 10: ${type}.${m} not found among the closing methods (${(closing[type] ?? []).join(", ")}): the derivation is broken`)
  for (const [type, methods] of Object.entries(closing)) {
    // (its clients: the type's own, and an inbox's got by its type's name, `inboxOf(...)`)
    const marks = type === "ShemInbox" ? [`${type}.client`, ").client.get("] : [`${type}.client`]
    for (const mark of marks) for (let i = src.indexOf(mark); i >= 0; i = src.indexOf(mark, i + 1)) {
      if (mark === ").client.get(" && !/inboxOf\([^()]*\)$/.test(src.slice(Math.max(0, i - 60), i + 1))) continue
      const call = src.slice(i, src.indexOf("\n", src.indexOf(")", i) + 1) + 1 + 200)
      for (const m of methods) if (new RegExp(`\\.${m}\\(`).test(call)) wrong.push(`rule 10: an awaited call to ${type}.${m}, a closing method: ${call.split("\n")[0].trim().slice(0, 100)}`)
    }
  }
  return wrong
}
/** Rule 12: the creator only triggered, and deleting nothing. */
const creatorGate = (text) => {
  const wrong = []
  const lineOf = (i) => text.slice(0, i).split("\n").length
  const use = /Creator\.client\b/g
  const triggered = /^Creator\.client\.newPhantom\(\{\}\), \((\w+)(?:: any)?\) => \1\.(\w+)\.trigger\(/
  let uses = 0
  for (let m; (m = use.exec(text)) !== null;) {
    uses++
    if (!triggered.test(text.slice(m.index, m.index + 200))) wrong.push(`rule 12: line ${lineOf(m.index)}: the creator's client used other than by trigger: ${text.slice(m.index, m.index + 120).split("\n")[0]}`)
  }
  if (uses === 0) wrong.push("rule 12: no use of the creator's client found: the gate reads nothing")
  const start = text.indexOf('const Creator: any = helperAgent("creator", ')
  const end = start < 0 ? -1 : text.indexOf("} as never)", start)
  if (start < 0 || end < 0) wrong.push("rule 12: the creator's definition not found")
  else if (/\breap\(/.test(text.slice(start, end))) wrong.push(`rule 12: line ${lineOf(start + text.slice(start, end).search(/\breap\(/))}: the creator schedules a deletion (reap)`)
  return wrong
}
/** Rule 13's exceptions: a line that gets a client of its own agent's type in its own implementation, why it is no
 *  RPC to itself, and the line that must follow it (its one use). */
const SELF_EXCEPTIONS = [
  ["const me = yield* inboxOf(helper.inbox).client.get({ handle: self })", "a worker claim agent's watch (decision 598): a scheduled invocation (`wWatch.schedule`) into itself, which Golem accepts, unlike an RPC; and a claim agent is never deleted, so no scheduled arrival can meet its deletion", /^yield\* me\.wWatch\.schedule\(due, \{\}\)$/],
  ["const worker = yield* ShemFunction.client.get({ handle: wk.worker })", "a timer agent's due call sent to the pooled worker it claimed (decisions 598 and 599): `wk.worker` is a `w-3-<j>-<i>` (`workerIdOf`), never a timer agent's `timers-<i>`, so its key provably differs", /^yield\* worker\.run\.trigger\(\{ wire: toJson\(\{ \.\.\.due, fired: true, worker: wk\.at \}\) \}\)$/],
]
/** Rule 13: no agent calls or triggers its own agent, through a client of its own type got in its own implementation. */
const selfGate = (src) => {
  const wrong = []
  const types = [...src.matchAll(/^  const (\w+): any = (?:defineAgent\(|helperAgent\("\w+", )\{$/gm)].map((m) => [m[1], m[0], [new RegExp(`\\b${m[1]}\\.client\\.(get|getPhantom|newPhantom)\\(`)]])
  types.push(["ShemInbox", "  const ShemInbox: any = inboxOf(helper.inbox).implement(steady({", [/\bShemInbox\.client\.(get|getPhantom|newPhantom)\(/, /\binboxOf\([^()]*\)\.client\./]])
  types.push(["actor", "    const def = actorAgent(name, impl.definition.description).implement(steady({", [/\bagentOf\(name\)!?\.client\./]])
  // (9 since decision 591 removed the input agent, ShemFunctionInput)
  if (types.length < 9) wrong.push(`rule 13: only ${types.length} agent types found: the gate reads too little`)
  for (const [type, start, marks] of types) {
    const i = src.indexOf(start)
    if (i < 0) { wrong.push(`rule 13: ${type}'s implementation not found`); continue }
    const at = src.slice(0, i).split("\n").length
    const lines = between(src, start, "} as never))\n").split("\n")
    lines.forEach((l, k) => {
      if (/^\s*(\/\/|\*|\/\*\*)/.test(l) || !marks.some((m) => m.test(l.replace(/\/\/.*$/, "")))) return
      const ex = SELF_EXCEPTIONS.find(([text]) => l.trim() === text)
      if (ex !== undefined && ex[2].test((lines[k + 1] ?? "").trim())) return
      wrong.push(`rule 13: line ${at + k}: ${type} gets a client of its own type in its own implementation (an RPC to itself, which Golem refuses): ${l.trim().slice(0, 120)}`)
    })
  }
  return wrong
}
/** Rule 14: a timed function call's worker is never deleted, so its scheduled `run` (rule 4) and an awaited cancel
 *  meet no deletion (G32, G38): `keepTimed` marks the wire `timed: true`, and every `selfDelete(` in `ShemFunction`'s
 *  implementation is behind `!timed`. */
const timedWorkerGate = (src) => {
  const wrong = []
  const keeper = region(src, "keepTimed")
  if (keeper === undefined) return ["rule 14: keepTimed not found"]
  if (!/\btimed: true\b/.test(keeper.text)) wrong.push(`rule 14: line ${keeper.start + 1}: keepTimed does not mark its call timed: its worker would delete itself under its schedule`)
  const start = src.indexOf('  const ShemFunction: any = helperAgent("fn", {')
  const end = start < 0 ? -1 : src.indexOf("} as never))", start)
  if (start < 0 || end < 0) return [...wrong, "rule 14: the function worker's definition not found"]
  const body = src.slice(start, end)
  const at = (i) => src.slice(0, i).split("\n").length
  for (const m of body.matchAll(/[^\n]*(?<![\w.])selfDelete\([^\n]*/g)) if (!/!timed\b/.test(m[0])) wrong.push(`rule 14: line ${at(start + m.index)}: a function worker deletes itself whether or not it is a timed call's: ${m[0].trim().slice(0, 100)}`)
  return wrong
}
/** Rule 15: a helper type removed by decision 509 (an emulation Shem no longer makes) or 591 (a per-call agent) is not defined, named or made
 *  again: its type name, as a `helper` entry or a definition, appears nowhere in the provider. The run's own check,
 *  `agent-types` (scripts/run-agents.mjs), shows none was made on the server. */
const REMOVED = [["Settler", /\bSettler\b|\bsettler:|helper\.settler\b/], ["Mover", /\bMover\b|\bmover:|helper\.mover\b/],
  ["MoveLease", /\bMoveLease\b|helper\.lease\b/], ["Deployed", /\bDeployed\b|\bdeployed:|helper\.deployed\b/],
  ["Timer", /\bShemTimer\b|helper\.timer\b|\$\{prefix\}Timer\b/], ["FunctionInput", /\bFunctionInput\b|helper\.input\b/]]
const removedGate = (src) => {
  const wrong = []
  const at = (i) => src.slice(0, i).split("\n").length
  for (const [type, re] of REMOVED) for (const m of src.matchAll(new RegExp(re.source, "g"))) wrong.push(`rule 15: line ${at(m.index)}: ${type}, a helper removed by decision 509 or 591, is back (${m[0]})`)
  return wrong
}
/** Rule 16: the router makes no Golem promise (decision 509): a router's call ends through its inbox (`endTo:
 *  "inbox"`), so a promise it made was stored for ever (G31), never completed nor awaited. From its calls' polling
 *  (`following`) to the end of the provider, the router's code, no `Agents.Promises.create`. */
const ROUTER_FROM = "    /** A call's elements from an offset, polled from its inbox `handle`"
const routerPromiseGate = (src) => {
  const start = src.indexOf(ROUTER_FROM)
  if (start < 0) return ["rule 16: the router's code not found"]
  const at = (i) => src.slice(0, i).split("\n").length
  return [...src.slice(start).matchAll(/Agents\.Promises\.create\b/g)].map((m) => `rule 16: line ${at(start + m.index)}: the router makes a Golem promise, which nothing completes or awaits`)
}
/** Rule 17's exceptions: a router answer with a literal status that is no call's end, and why (decision 635). Each
 *  matches a line's text; a literal end status on any other line of the router is refused. */
const END_EXCEPTIONS = [
  ["return respond(500, { defect })", "failed500: the router itself failed, its cause logged; no call's end"],
  ["respond(500, { defect: \"the actor could not be inspected\" })", "the inspection route's own failure, as Http.handler's"],
  ["respond(200, { ...doc, key: id.key })", "the inspection route's answer"],
  ["respond(500, { defect: \"the calls could not be listed\" })", "the calls listing's own failure, as Http.handler's"],
  ["respond(503, { error: tooMany })", "a listing past its bound (decision 502): a route's refusal, no call's"],
  ["respond(200, callPageFrom(", "the calls listing's answer"],
  ["respond(500, { defect: `the actor's history could not be read:", "the history route's own failure"],
  ["respond(200, read.value)", "the history route's answer"],
  ["respond(200, NOT_SUBMITTED)", "the cancel route's answer: nothing submitted under that handle"],
  ["respond(200, cancelledOf(", "the cancel route's answer, the call's end inside it, as Http.handler's"],
  ["respond(500, { defect: \"the call could not be kept\" })", "a triggered or timed call not kept: the trigger route's failure, as Http.handler's"],
  ["respond(500, { defect: \"the timer could not be cancelled\" })", "the timer cancel route's failure, as Http.handler's"],
  ["respond(200, asked.value ? TIMER_CANCELLED : TIMER_NOT_PENDING)", "the timer cancel route's answer"],
  ["respond(500, { defect: \"the actors could not be listed\" })", "the actors listing's failure, as Http.handler's"],
  ["respond(200, actorsBody(", "the actors listing's answer"],
  ["respond(200, { held: [...held], dropped: log.dropped })", "the traced `/~held` route (tests)"],
  ["return respond(200, yield* Effect.orDie(Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: ", "the traced `/~log` routes (tests)"],
  ["respond(200, { key })", "a creation's answer, its key"],
  ["{ status: 200, contentType: \"application/x-ndjson\" }", "an NDJSON stream: 200 before its end is known, the end its last line, as Http.handler streams"],
]
const ROUTER_HTTP = "  if (options.http !== undefined) {"
const endStatusGate = (src) => {
  const start = src.indexOf(ROUTER_HTTP)
  if (start < 0) return ["rule 17: the router's code not found"]
  const lines = src.split("\n"), first = src.slice(0, start).split("\n").length - 1
  const out = []
  for (let i = first; i < lines.length; i++) {
    const l = lines[i]
    if (!/\brespond\((?:200|409|422|500|503)\b|\bstatus: (?:200|409|422|500|503)\b/.test(l) || /^\s*(\/\/|\*|\/\*\*)/.test(l)) continue
    if (END_EXCEPTIONS.some(([text]) => l.includes(text))) continue
    out.push(`rule 17: line ${i + 1}: a literal end status in the router, not core's mapping (answerEnd): ${l.trim().slice(0, 160)}`)
  }
  return out
}
/** The gate test.sh always runs: rule 3, rule 9 over the whole provider (it holds there already), 10, 12 to 17. */
const always = (src) => [...gate(src), ...providerGate(src).filter((w) => w.rule === 9).map((w) => `rule 9, line ${w.at}: ${w.code}`), ...closingGate(src), ...creatorGate(src), ...selfGate(src), ...timedWorkerGate(src), ...removedGate(src), ...routerPromiseGate(src), ...endStatusGate(src)]
const insertBefore = (anchor, line) => (s) => s.replace(anchor, `${line}\n${anchor}`)
const wrong = always(source)
console.log(`# closing methods: ${Object.entries(closingMethods(source)).map(([t, ms]) => `${t}: ${ms.join(", ")}`).join("; ")}`)
for (const w of wrong) console.log(`# ${w}`)
console.log(wrong.length === 0 ? "ok - q-gate" : "not ok - q-gate")
let failed = wrong.length > 0
if (args.includes("--mutants")) {
  /** Each a mutant of one rule: the gate must refuse it. */
  const mutants = {
    "delete-without-switch": (s) => s.replace("    if (!deleting) return\n    const path = `${process.env.GOLEM_COMPONENT_ID}/workers/${encodeURIComponent(self)}`", "    const path = `${process.env.GOLEM_COMPONENT_ID}/workers/${encodeURIComponent(self)}`"),
    // (rule 9's: a phantom awaited, a dynamic awaited call, the waiter got by id)
    "awaited-phantom": insertBefore("  const selfHolder: ", `  const qMutant = Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c["revision"]({})))`),
    "awaited-invoke": insertBefore("  const selfHolder: ", `  const qMutant = (m: any) => m.invoke({})`),
    "waiter-by-id": insertBefore("  const selfHolder: ", `  const qMutant = Effect.scoped(Effect.flatMap(ShemCall.client.get({ handle: "x" }), (c: any) => c.invoke.trigger({})))`),
    // (rules 10 and 11, ticket 13's 4 and 5: a closing method awaited; "spoke" with a call open)
    "awaited-reap": (s) => s.replace("(c: any) => c.reap.schedule(Date.now() + delay, { names, attempt })", "(c: any) => c.reap({ names, attempt })"),
    "awaited-inbox-letgo": insertBefore("  const selfHolder: ", `  const qMutant = Effect.scoped(Effect.flatMap(inboxOf(helper.inbox).client.get({ handle: "x" }), (c: any) => c.letGo({ holder: "h", gone: false })))`),
    // (rule 12's, formerly creator-gate.mjs's: the creator's create or makeInbox awaited, its reap put back)
    "creator-awaited-create": (s) => s.replace("c.create.trigger({ actor, key })", "c.create({ actor, key })"),
    "creator-awaited-inbox": (s) => s.replace("c.makeInbox.trigger({ type, handle })", "c.makeInbox({ type, handle })"),
    "creator-reap": (s) => s.replace("create: ({ actor, key }: { actor: string; key: string }) =>\n", "create: ({ actor, key }: { actor: string; key: string }) => reap([String(process.env.GOLEM_AGENT_ID)]),\n      _: () =>\n"),
    // (rule 13's: 72ccb77b's record triggering its own `leave` from `attach`; an actor's wake-up triggered into itself)
    "record-self-trigger": (s) => s.replace("            yield* Ref.update(st, (y) => ({ ...y, lapsedReaders: [...new Set([...(y.lapsedReaders ?? []), id])] }))\n",
      "            yield* Ref.update(st, (y) => ({ ...y, lapsedReaders: [...new Set([...(y.lapsedReaders ?? []), id])] }))\n            if (x.expired === true) yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: x.handle }), (self: any) => self.leave.trigger({ holder })))\n"),
    "release-self-trigger": (s) => s.replace("        inRelease: ({ holder, unsent }: { holder: string; unsent?: boolean }) => Effect.gen(function* () {\n          yield* register(holder)\n",
      "        inRelease: ({ holder, unsent }: { holder: string; unsent?: boolean }) => Effect.gen(function* () {\n          yield* register(holder)\n          yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: \"x\" }), (c: any) => c.inClose.trigger({ holder: \"\", starter: \"\" })))\n"),
    "actor-self-trigger": (s) => s.replace("        yield* waker.wake.schedule(due, {", "        yield* Effect.scoped(Effect.flatMap(agentOf(name)!.client.get({ key }), (me: any) => me.deliver.trigger({ wire: \"\" })))\n        yield* waker.wake.schedule(due, {"),
    // (rule 17's: the router's old local status for an end, an `Unavailable` answered 500 whatever its `ran`)
    "end-500-local": (s) => s.replace("        return answerEnd(end)\n", "        return \"result\" in end ? respond(200, end.result ?? null) : \"error\" in end ? respond(422, end) : \"unavailable\" in end ? respond(500, end) : respond(409, end)\n"),
    // (a claim agent's watch scheduled by its state's `handle`, not its own name: inside `viaSlot` that handle is a
    // slot's call's, so the schedule would make `ShemInbox("<call handle>")`; rule 13's exception names `self` only)
    "watch-by-state-handle": (s) => s.replace("const me = yield* inboxOf(helper.inbox).client.get({ handle: self })", "const me = yield* inboxOf(helper.inbox).client.get({ handle: x.handle })"),
    "router-promise": (s) => s.replace('      mark("invoke: sending")', '      const promise = yield* Agents.Promises.create\n      mark("invoke: sending")'),
    "settler-back": (s) => s.replace(" log: `${prefix}Log`,", " log: `${prefix}Log`, settler: `${prefix}Settler`,"),
    "mover-back": (s) => s.replace(" log: `${prefix}Log`,", " log: `${prefix}Log`, mover: `${prefix}Mover`,"),
    "lease-back": insertBefore("  const selfHolder: ", "  const qMutant = (l: any) => l === helper.lease"),
    "deployed-back": insertBefore("  const selfHolder: ", "  const qMutant: any = Deployed"),
    "timer-back": (s) => s.replace(" log: `${prefix}Log`,", " log: `${prefix}Log`, timer: `${prefix}Timer`,"),
    "input-agent-back": (s) => s.replace(" log: `${prefix}Log`,", " log: `${prefix}Log`, input: `${prefix}FunctionInput`,"),
    // (rule 14's: a timed call's worker deleting itself after its run; its call not marked timed)
    "timed-worker-deletes": (s) => s.replace("may still come)\n        // (a pooled worker after its last run before it is retired, `WORKER_RETIRE`: its slot has a fresh name already)\n        if (api !== undefined && !timed && (wk === undefined || wk.last === true)) yield* selfDelete(api, self)", "may still come)\n        if (api !== undefined && (wk === undefined || wk.last === true)) yield* selfDelete(api, self)"),
    "timed-unmarked": (s) => s.replace("    const wire = toJson({ ...call, handle, timed: true, holder })", "    const wire = toJson({ ...call, handle, holder })"),
  }
  /** The rule each mutant is of: it is caught only by a refusal of that rule (ticket 32's audit). */
  const RULE_OF = {
    "delete-without-switch": 3, "awaited-phantom": 9, "awaited-invoke": 9, "waiter-by-id": 9, "awaited-reap": 10, "awaited-inbox-letgo": 10,
    "creator-awaited-create": 12, "creator-awaited-inbox": 12, "creator-reap": 12, "record-self-trigger": 13, "release-self-trigger": 13,
    "actor-self-trigger": 13, "end-500-local": 17, "watch-by-state-handle": 13, "router-promise": 16, "settler-back": 15, "mover-back": 15,
    "lease-back": 15, "deployed-back": 15, "timer-back": 15, "input-agent-back": 15, "timed-worker-deletes": 14, "timed-unmarked": 14
  }
  // (self-test: a mutant of rule 12, judged by rule 13's words, must be reported not caught)
  mutants["self-test-wrong-rule"] = mutants["creator-awaited-create"]
  RULE_OF["self-test-wrong-rule"] = 13
  const ofRule = (rule) => (c) => c.startsWith(`rule ${rule}:`) || c.startsWith(`rule ${rule},`)
  // (the control: the unmutated source refused by none; else no verdict counts. A refusal without its rule's label,
  // `rule N:` or `rule N,`, on the source or on a mutant, is a harness error: it could be counted for no rule)
  const unlabelled = (refusals) => refusals.filter((c) => !/^rule \d+[:,]/.test(c))
  if (wrong.length > 0) console.log(`not ok - q-gate mutants: HARNESS ERROR, the unmutated source is refused${unlabelled(wrong).length > 0 ? `, unlabelled: ${unlabelled(wrong)[0]}` : ""}; no verdict counts`)
  else for (const [name, f] of Object.entries(mutants)) {
    const rule = RULE_OF[name]
    if (rule === undefined) { failed = true; console.log(`not ok - q-gate mutant ${name}: HARNESS ERROR, no rule named for it`); continue }
    const mutated = f(source)
    if (mutated === source) { failed = true; console.log(`not ok - q-gate mutant ${name}: it does not apply (the source changed)`); continue }
    let refused
    try { refused = always(mutated) } catch (e) { failed = true; console.log(`not ok - q-gate mutant ${name}: HARNESS ERROR, the gate threw: ${String(e?.message ?? e).slice(0, 300)}`); continue }
    if (unlabelled(refused).length > 0) { failed = true; console.log(`not ok - q-gate mutant ${name}: HARNESS ERROR, a refusal without its rule's label: ${unlabelled(refused)[0].slice(0, 200)}`); continue }
    const caught = refused.filter(ofRule(rule))
    if (name.startsWith("self-test-")) {
      if (caught.length === 0) console.log(`ok - q-gate self-test ${name}: not caught by rule ${rule} (refused by ${refused.map((c) => c.split(/[:,]/)[0]).join(", ") || "none"}), as it must be`)
      else { failed = true; console.log(`not ok - q-gate self-test ${name}: counted caught by rule ${rule}: ${caught[0]}`) }
      continue
    }
    if (caught.length > 0) console.log(`ok - q-gate mutant ${name} caught by rule ${rule}: ${caught[0]}`)
    else { failed = true; console.log(`not ok - q-gate mutant ${name}: not caught by rule ${rule}${refused.length > 0 ? ` (refused only by another: ${refused[0].slice(0, 200)})` : ""}`) }
  }
}
if (args.includes("--provider")) {
  const base = providerGate(source)
  for (const w of base) console.log(`# ${file.split("/").slice(-2).join("/")}:${w.at}: rule ${w.rule}: ${w.code}`)
  const rules = [4, 5, 6, 7, 8, 9].map((r) => `${r}: ${base.filter((w) => w.rule === r).length}`).join(", ")
  console.log(base.length === 0 ? "ok - q-gate provider" : `not ok - q-gate provider: ${base.length} refusal(s) (by rule ${rules})`)
  failed ||= base.length > 0
  if (args.includes("--mutants")) {
    const keys = new Set(base.map((w) => `${w.rule} ${w.code}`))
    const anchor = "  const busyStatus = "
    const insert = (line) => (s) => s.replace(anchor, `${line}\n${anchor}`)
    const mutants = {
      "run-scheduled-elsewhere": insert(`  const qMutant = Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle: "x" }), (w: any) => w.run.schedule(Date.now(), { wire: "" })))`),
      "wake-scheduled-elsewhere": insert(`  const qMutant = Effect.scoped(Effect.flatMap(Waker.client.get({ wake: "rc:x" }), (w: any) => w.wake.schedule(Date.now(), { actor: "a", key: "k", at: 0 })))`),
      "watch-scheduled-elsewhere": insert(`  const qMutant = Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: "x" }), (me: any) => me.wWatch.schedule(Date.now(), {})))`),
      "foreign-schedule": insert(`  const qMutant = Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: "x" }), (me: any) => me.check.schedule(Date.now(), {})))`),
      "phantom": insert(`  const qMutant = Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.reap.trigger({ names: ["x"] })))`),
      "reflective-reaper": insert(`  const qMutant = (reaper: any) => Effect.scoped(Effect.flatMap(Effect.flatMap(reaper.client.newPhantom({}), (c: any) => c.method("reap")), (m: any) => m.trigger({})))`),
      // (the runtime revision phantom fix 4 removed from `deployed`, put back)
      "runtime-revision-phantom": insert(`  const qMutant = (reaper: any) => Effect.scoped(Effect.flatMap(Effect.flatMap(reaper.client.newPhantom({}), (c: any) => c.method("revision")), (m: any) => m.trigger({})))`),
      "static-revision-phantom": insert(`  const qMutant = Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.revision.trigger({})))`),
      "reap-a-helper": (s) => s.replace("yield* Effect.addFinalizer(() => reap([router]))", "yield* Effect.addFinalizer(() => reap([router, agentIdText(helper.inbox, \"x\")]))"),
      "relay": insert(`  const qMutant = viaRelay(helper.inbox, "x", "close")`),
      "delete-by-relay": insert(`  const qMutant = (api: any) => golemRest(api, "x/workers/y", { method: "DELETE" })`),
      "actor-deleted": (s) => region(s, "m1Delete") === undefined ? insert(`  const qMutant = (api: any) => golemRest(api, \`x/workers/\${agentName("a")}\`, { method: "DELETE" })`)(s)
        : insert(`  const qMutant = (api: any) => m1Delete(api, agentIdText(agentName("a"), "k"))`)(s),
      "delete-forked": (s) => region(s, "m1Delete") === undefined ? insert(`  const qMutant = (api: any) => Effect.forkChild(selfDelete(api))`)(s)
        : insert(`  const qMutant = (api: any, id: string) => Effect.forkChild(m1Delete(api, id))`)(s),
      "waiter-awaits-promise": (s) => s.replace("    let wait = 25\n", "    yield* Effect.flatMap(Agents.Promises.create, (p) => Agents.Promises.await(p))\n    let wait = 25\n"),
      "waiter-durable": (s) => s.replace(/(name: helper\.call,\n[^\n]*\n\s*)mode: "ephemeral",/, '$1mode: "durable",'),
    }
    const RULE_OF = {
      "run-scheduled-elsewhere": 4, "wake-scheduled-elsewhere": 4, "watch-scheduled-elsewhere": 4, "foreign-schedule": 4, "phantom": 5, "reflective-reaper": 5,
      "runtime-revision-phantom": 5, "static-revision-phantom": 5, "reap-a-helper": 6, "relay": 6, "delete-by-relay": 7, "actor-deleted": 7,
      "delete-forked": 7, "waiter-awaits-promise": 8, "waiter-durable": 8
    }
    // (self-test: a mutant of rule 8, judged by rule 4, must be reported not caught)
    mutants["self-test-wrong-rule"] = mutants["waiter-durable"]
    RULE_OF["self-test-wrong-rule"] = 4
    for (const [name, f] of Object.entries(mutants)) {
      const rule = RULE_OF[name]
      if (rule === undefined) { failed = true; console.log(`not ok - q-gate mutant ${name}: HARNESS ERROR, no rule named for it`); continue }
      const mutated = f(source)
      if (mutated === source) {
        failed = true; console.log(`not ok - q-gate mutant ${name}: it does not apply (the source changed)`); continue
      }
      let added
      try { added = providerGate(mutated).filter((w) => !keys.has(`${w.rule} ${w.code}`)) } catch (e) { failed = true; console.log(`not ok - q-gate mutant ${name}: HARNESS ERROR, the gate threw: ${String(e?.message ?? e).slice(0, 300)}`); continue }
      const caught = added.filter((w) => w.rule === rule)
      if (name.startsWith("self-test-")) {
        if (caught.length === 0) console.log(`ok - q-gate self-test ${name}: not caught by rule ${rule} (added: ${added.map((w) => w.rule).join(", ") || "none"}), as it must be`)
        else { failed = true; console.log(`not ok - q-gate self-test ${name}: counted caught by rule ${rule}: ${caught[0].code}`) }
        continue
      }
      if (caught.length > 0) console.log(`ok - q-gate mutant ${name} caught by rule ${rule}: ${caught[0].code}`)
      else { failed = true; console.log(`not ok - q-gate mutant ${name}: not caught by rule ${rule}${added.length > 0 ? ` (only rule ${added[0].rule}: ${added[0].code.slice(0, 200)})` : ""}`) }
    }
  }
}
process.exit(failed ? 1 : 0)

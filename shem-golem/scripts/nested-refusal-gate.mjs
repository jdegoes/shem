// The nested-refusal gate (setup part; decision 584, the coordinator's ruling): a refusal is typed at every boundary,
// never an untyped defect and never a trap. A Shem agent's awaited call of another Shem agent can meet a refusal (the
// callee speaks another Shem protocol, across a deploy), and each such call in src/shem-golem.ts says, in `CALLS`
// below, how that refusal is handled. An awaited call is one of an enveloped method (src/wire-bodies.ts's BODIES) on a
// client (`(<name>: any) => <name>.<method>(`, a client held under a name of `CLIENTS`), not a `.trigger` or a
// `.schedule` (Golem answers neither with the callee's answer). A call not in `CALLS`, a client held under another
// name, or an entry that matches no call, fails the gate. Categories:
//   answered     the handler answers it as its own refusal, by name (`refusalAnswered`)
//   typed        it dies `Unavailable` ProtocolRefused (`refusalsTyped`, the provider's `at`, `refusalIn`)
//   router       a router route answers it 503 (its guard, or the route's own `refusalIn`)
//   caught       caught and said, the call's answer then none (a look, a lease, a room's word)
//   value        the callee answers a failure string, which the caller reads (a sender)
//   exit         read as an Exit, which decides the call's course (a fence: the run does not begin)
//   ends-run     the run ends, said (`forkFailed`)
//   unreachable  never across protocols, with why: a trap there is allowed only so, never a reachable one
//   test-only    traced only
// Mutants (`--mutants`): `new-awaited-call` (an awaited call added, unlisted), `new-client-name` and `helper-client-name`
// (a client held, or handed to a helper's callback, under an unlisted name), `kept-client-name` (a client kept once
// made, `??= yield*`, under an unlisted name), `stale-entry` (an entry whose call is gone); the gate must refuse each.
//   node scripts/nested-refusal-gate.mjs [--mutants]
import { readFileSync } from "node:fs"

const ROOT = new URL("..", import.meta.url)
const { BODIES } = await import(new URL("src/wire-bodies.ts", ROOT).href)
const ENVELOPED = new Set(Object.values(BODIES).flatMap((ms) => Object.keys(ms)))
// (`inClient`, `leaseClient`, `claim`: a run's loops' clients, each kept once made, `??= yield*`, ticket 146)
const CLIENTS = ["c", "a", "target", "worker", "inbox", "input", "record", "me", "waker", "inClient", "leaseClient", "claim"]
const CATEGORIES = new Set(["answered", "typed", "router", "caught", "value", "exit", "ends-run", "unreachable", "test-only"])
/** Each awaited call: its method, a text of its line (`premise`), how its refusal is handled, and why. */
const CALLS = [
  { method: "admit", premise: "c.admit({ from, actor: name, method: m, reader, holder: me })", category: "answered", reason: "an actor's look: `refusalAnswered(name, \"look\")`, old-agent-skew-record-refused" },
  { method: "ready", premise: "(c: any) => c.ready({})", category: "caught", reason: "the pool: a sender of another protocol is updated, decision 582, old-skew-deploy-pool" },
  { method: "peek", premise: "(c: any) => c.peek({ holder: me })", category: "router", reason: "restCalls, under the calls listing: `refusalIn`, old-agent-skew-listing-refused" },
  { method: "timedLook", premise: "(c: any) => c.timedLook({})", category: "router", reason: "restCalls, under the calls listing: `refusalIn`, old-agent-skew-listing-refused" },
  { method: "attached", premise: "(c: any) => c.attached({ holder:", category: "caught", reason: "attachedRead: logged at warning, undefined (the look is made again later)" },
  { method: "look", premise: "(a: any) => a.look({ handle, from, method: m, reader })", category: "typed", reason: "firstLook: `refusalsTyped`, old-agent-skew-receipt-refused" },
  { method: "lease", premise: "(c: any) => c.lease({ holder, ...(writer", category: "caught", reason: "leaseRead, through leaseOf: logged at warning, undefined (the next look reads it again)" },
  { method: "lease", premise: "leaseOf(inboxType, inbox, (holder) => leaseClient.lease({ holder }))", category: "caught", reason: "the release watch's kept client (ticket 146), through leaseOf: logged at warning, undefined (the next look reads it again)" },
  { method: "lease", premise: "leaseOf(replyInbox.inboxType, replyInbox.inbox, (holder) => leaseClient.lease({ holder }))", category: "caught", reason: "the run watch's kept client (ticket 146), through leaseOf: logged at warning, undefined (the next look reads it again)" },
  { method: "touch", premise: "(target: any) => target.touch({})", category: "unreachable", reason: "the Creator's create: the Creator, ephemeral, is made at the latest revision, and is asked only for an agent not there (Invariant R), which the touch makes at that revision too" },
  { method: "read", premise: "(inbox: any) => inbox.read({ from: 0 })", category: "unreachable", reason: "the Creator's makeInbox: an inbox not made yet, made by this read at the latest revision, the Creator's" },
  { method: "complete", premise: "(c: any) => c.complete({ promise, value: JSON.stringify(read) })", category: "value", reason: "wakeProducer, ticket 145: the sender answers a failure string, said; the inbox answers room again, WAKE_AGAIN" },
  { method: "keep", premise: "(c: any) => c.keep({ text })", category: "value", reason: "heldFailed, ticket 145: the sender answers a failure string, said" },
  { method: "keepSlow", premise: "(c: any) => c.keepSlow({ who, ms })", category: "value", reason: "handOffSlow, ticket 163: the sender answers a failure string, said" },
  { method: "makeInbox", premise: "(c) => c.makeInbox({ type, handle,", category: "value", reason: "throughSender: the sender answers a failure string" },
  { method: "claim", premise: "{ times: Math.ceil(2 * FIRST_START / 5_000) - 1 }) : Effect.void, c.claim({ handle, reader, holder, ...(input ? { input } : {}) })", category: "typed", reason: "claimInbox, decision 591: `refusalsTyped`; a router meeting a pool inbox of another protocol answers 503 by its `unsent`, checked by deploys.mjs's DG13 (a new name generation keeps them apart otherwise, pool-3)" },
  { method: "wClaim", premise: "c.wClaim({ handle, name: who.name, kind: who.kind, replyTo: toJson(replyTo) })", category: "typed", reason: "claimWorker, decision 598: `refusalsTyped`; unchecked: a starter meeting a claim agent of another protocol, which a new name generation keeps apart (wpool-3)" },
  { method: "wBegin", premise: "c.wBegin({ inc: wk.inc, i: wk.i, gen: wk.gen, winc, handle: call.handle })", category: "exit", reason: "a pooled run's begin, decision 598: a failure is a run that does not begin, its caller told `NotStarted`" },
  { method: "create", premise: "(c) => c.create({ actor, key: agentKey(actor, key),", category: "value", reason: "throughSender: the sender answers a failure string" },
  { method: "take", premise: "c.take({ ...args, ...watch, holder })", category: "typed", reason: "the provider's port: `refusalsTyped`; unchecked, as inboxFirst" },
  { method: "take", premise: "c.take({ from: 0, read: 0, readChars: 0, touch: true, ...watch, holder })", category: "typed", reason: "the touch loop's client, made once for it (ticket 146): `tookOf`'s `refusalsTyped`, as `take`" },
  { method: "attach", premise: "(c: any) => c.attach({ from, holder: JSON.stringify(h) })", category: "typed", reason: "the provider's attach, its later looks: `refusalsTyped` (its first look is firstLook's)" },
  { method: "fence", premise: "Effect.exit(startedDurable(\"function\", call.name, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, fenceAt)", category: "exit", reason: "the run's fence: a failure is a run that does not begin" },
  { method: "waitRoom", premise: "c.waitRoom({ call: undefined, holder: me,", category: "caught", reason: "toCallerInbox: ignored at its use, the caller's poll makes room all the same" },
  { method: "inTaken", premise: "(c: any) => c.inTaken({ holder })", category: "caught", reason: "takenBy, the input bound's look at what a run has taken (ticket 111): logged, the look ends; its sender waits on, as for an input slot it cannot reach" },
  { method: "inRead", premise: "inClient.inRead({ from, taken, holder: me })", category: "ends-run", reason: "the run's input poller, of its input slot (decision 591): `forkFailed`, the run ends, input-read-failed" },
  { method: "cancelTimed", premise: "(c: any) => c.cancelTimed({ name: target.fn, handle })", category: "typed", reason: "cancelKept: the provider's `at`, and the cancel route's `refusalIn`" },
  { method: "cancelTimer", premise: "(c: any) => c.cancelTimer({ timer, method: target.method })", category: "typed", reason: "cancelKept: the provider's `at`, and the cancel route's `refusalIn`, old-agent-skew-nested-refused" },
  { method: "arm", premise: "yield* worker.arm({ at: when, wire })", category: "typed", reason: "keepTimed: triggerFunction's `refusalsTyped`, a router's timed call its guard; unchecked: a new worker is made at the latest revision, so only an older caller meets a refusal here" },
  { method: "run", premise: "(c: any) => c.run({ handle, wire })", category: "value", reason: "sendRun: the sender answers a failure string" },
  { method: "deliver", premise: "(c: any) => c.deliver({ actor, key: agent,", category: "value", reason: "deliverText: the sender answers a failure string" },
  { method: "exists", premise: "(target: any) => target.exists({})", category: "typed", reason: "exists: a refusal dies `Unavailable`, never absence, old-agent-skew-exists-refused" },
  { method: "inPush", premise: "json.includes(\"x-shem-test-await-owned\") ? c.inPush(", category: "test-only", reason: "deletion-replay's awaited push to an input slot, traced only" },
  { method: "read", premise: "inbox((c) => c.read({ from: 0 })), by))", category: "exit", reason: "runFenced: a failure is a call not made, `{ ran: false }`" },
  { method: "fence", premise: "inbox((c) => c.fence({ as: \"look\" })), by))", category: "exit", reason: "runFenced: a failed look is looked at again" },
  { method: "fence", premise: "inbox((c) => c.fence({ as: \"refuse\" })), fenceBy))", category: "exit", reason: "runFenced: read as its Exit" },
  { method: "keep", premise: "(c: any) => c.keep({ actor, key, method: m, retention: keptFor, holder })", category: "typed", reason: "submitted: the provider's `at`, a router's submit its guard; unchecked: a new record is made at the latest revision, so only an older caller meets a refusal here" },
  { method: "poll", premise: "c.poll({ from, actor, key, router, touch: undefined, read: undefined, readChars: undefined, holder })", category: "unreachable", reason: "a waiter's poll of the inbox it made itself, at its own revision" },
  { method: "poll", premise: "c.poll({ from, actor, key, router, ...read, holder, ...(traced() && heldHandedOff > 0 ? { failed: heldHandedOff } : {}) })", category: "unreachable", reason: "a router's poll of the inbox it made itself, at its own revision (a router is ephemeral: it lasts one request)" },
  { method: "inspect", premise: "const read = yield* Effect.exit(Effect.scoped(Effect.flatMap(agentOf(d.name).client.get({ key: agentKeyOf }), (target: any) => target.inspect({}))) as Effect.Effect<string, unknown>)\n      if", category: "router", reason: "the inspection route: `refusalIn`, old-agent-skew-inspect-refused" },
  { method: "inspect", premise: "(target: any) => target.inspect({}))) as Effect.Effect<string, unknown>)\n            // (an actor of another protocol refused the look", category: "router", reason: "one actor's open calls: `refusalIn`, old-agent-skew-actor-calls-refused" },
  { method: "timed", premise: "(target: any) => target.timed({})", category: "router", reason: "one actor's timed calls: `refusalIn`, old-agent-skew-actor-calls-refused" },
  { method: "recent", premise: "ShemLog.client.get({ name: \"held-back\" }), (c: any) => c.recent({})", category: "router", reason: "a traced log route: the guard; unchecked, a log agent of another protocol, as the routes above" },
  { method: "recent", premise: "ShemLog.client.get({ name: \"router\" }), (c: any) => c.recent({})", category: "router", reason: "a traced log route: the guard" },
  { method: "recent", premise: "ShemLog.client.get({ name: parts[1] }), (c: any) => c.recent({})", category: "router", reason: "a traced log route: the guard" },
  { method: "attach", premise: "(c: any) =>\n          c.attach({ from, holder: reader })", category: "router", reason: "a router's receipt, its later looks: the guard (its first look is firstLook's)" }
]

const comment = (l) => { const t = l.trim(); return t.startsWith("//") || t.startsWith("*") || t.startsWith("/**") }
const findings = (text) => {
  const lines = text.split("\n"), wrong = [], used = new Set()
  lines.forEach((line, i) => {
    if (comment(line)) return
    // (a client held under a name the gate does not read is refused: every client's calls are read)
    for (const x of line.matchAll(/client\.get\([^)]*\)\)?,\s*\((\w+): any\)\s*=>/g)) if (!CLIENTS.includes(x[1])) wrong.push(`src/shem-golem.ts:${i + 1}: a client held as \`${x[1]}\`, a name the gate does not read: add it to CLIENTS`)
    for (const x of line.matchAll(/const (\w+) = yield\* [\w!]+(?:\([^)]*\))?\.client\.get\(/g)) if (!CLIENTS.includes(x[1])) wrong.push(`src/shem-golem.ts:${i + 1}: a client held as \`${x[1]}\`, a name the gate does not read: add it to CLIENTS`)
    // (a client kept once made, `x ??= yield* inboxAt(...)` or `... .client.get(`, ticket 146)
    for (const x of line.matchAll(/\b(\w+) \?\?= yield\* (?:inboxAt\(|[\w!.()]*\.client\.get\()/g)) if (!CLIENTS.includes(x[1])) wrong.push(`src/shem-golem.ts:${i + 1}: a client held as \`${x[1]}\`, a name the gate does not read: add it to CLIENTS`)
    // (and a client a helper hands its callback, `inbox((box) => box.read(...))`, under any other name)
    for (const x of line.matchAll(/\((\w+)(?::\s*any)?\)\s*=>\s*(?:[^;]*?\s)?\1\.([A-Za-z]+)\(/g)) if (!CLIENTS.includes(x[1]) && ENVELOPED.has(x[2])) wrong.push(`src/shem-golem.ts:${i + 1}: a client held as \`${x[1]}\`, a name the gate does not read: add it to CLIENTS`)
    for (const x of line.matchAll(/\b(\w+)\.([A-Za-z]+)(\.(?:trigger|schedule))?\(/g)) {
      if (!CLIENTS.includes(x[1]) || !ENVELOPED.has(x[2]) || x[3] !== undefined) continue
      // (the line, with the one before and after: a premise may span a line break)
      const near = lines.slice(Math.max(0, i - 1), i + 2).join("\n")
      const e = CALLS.findIndex((c, k) => c.method === x[2] && near.includes(c.premise) && !used.has(k))
      if (e < 0) { wrong.push(`src/shem-golem.ts:${i + 1}: an awaited \`${x[2]}\` not in CALLS (how is its refusal handled?): ${line.trim().slice(0, 140)}`); continue }
      used.add(e)
    }
  })
  CALLS.forEach((c, k) => {
    if (!CATEGORIES.has(c.category)) wrong.push(`CALLS: ${c.method}'s category ${c.category} is none of the gate's`)
    if (!c.reason) wrong.push(`CALLS: ${c.method} has no reason`)
    if (!used.has(k)) wrong.push(`CALLS: ${c.method} (${c.premise.slice(0, 60)}) matches no call: remove it`)
  })
  return wrong
}
const text = readFileSync(new URL("src/shem-golem.ts", ROOT), "utf8")
const wrong = findings(text)
for (const w of wrong) console.log(`not ok - nested-refusal-gate: ${w}`)
if (wrong.length > 0) process.exit(1)
const by = {}
for (const c of CALLS) by[c.category] = (by[c.category] ?? 0) + 1
console.log(`ok - nested-refusal-gate: ${CALLS.length} awaited calls, each with how its refusal is handled (${Object.entries(by).map(([k, n]) => `${k} ${n}`).join(", ")})`)
if (process.argv.includes("--mutants")) {
  const at = "  const keepTimed = "
  const mutants = {
    "new-awaited-call": text.replace(at, "  const extraForGate = Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: \"x\" }), (c: any) => c.peek({ holder: \"\" })))\n" + at),
    "new-client-name": text.replace(at, "  const otherForGate = Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: \"x\" }), (box: any) => box.peek({ holder: \"\" })))\n" + at),
    "helper-client-name": text.replace(at, "  const helperForGate = inboxCall((box) => box.take({}))\n" + at),
    "kept-client-name": text.replace(at, "  const keptForGate = Effect.gen(function* () { let box: any = undefined; box ??= yield* inboxAt(helper.inbox, \"x\"); return yield* box.peek({ holder: \"\" }) })\n" + at),
    "stale-entry": text.replace("    yield* worker.arm({ at: when, wire })\n", "")
  }
  for (const [name, t] of Object.entries(mutants)) {
    if (t === text) { console.log(`not ok - nested-refusal-gate mutant ${name}: not applied`); process.exit(1) }
    const w = findings(t)
    if (w.length > 0) console.log(`ok - nested-refusal-gate mutant ${name} caught: ${w[0].slice(0, 140)}`)
    else { console.log(`not ok - nested-refusal-gate mutant ${name} not caught`); process.exit(1) }
  }
}

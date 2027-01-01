/**
 * Ticket 27: a streaming function call whose runner dies mid-stream runs again on another runner; its caller must hear
 * exactly one run's elements, each once, then that run's end, or, when the run it was hearing is lost and another has
 * begun, interruption (the call going on). Before the fix a run again answered under the same ids as the first, so the
 * message storage dropped as many of its elements as the first had delivered and passed the rest: the caller heard the
 * first run's elements, then the later ones of the run again, two runs spliced into one answer with nothing to say so.
 * Checked for an actor's method that streams by forwarding the function's elements (the actor's turns hear the
 * function's runs; Effect code calling the actor hears what the actor emits, through its call's record), and for Effect
 * code's calls of the function (which run in the caller's own process, so a runner's end does not run them again). An
 * actor's own stream is not affected: its elements come from its saved turns, sent again under the same ids, the same
 * elements.
 *
 * A real cluster: two runner processes (`ticket27-runner.ts`) and one in this process, on one SQLite file in a
 * temporary directory. Many calls start at once from this process; once each has an element, the child runner running
 * the most of them is killed (SIGKILL); every call is then awaited. The function's elements name their run
 * (`<runner>:<run>:<i>`), so an answer holding two runs shows. Every runner accounts each write naming an element as it
 * is answered (`ticket27-answers.ts`); once the runner killed is dead, each write it promised durable must be in the
 * file, and a call that heard a gap names its missing element's writes, how each ran, its answer and what the file held
 * at the kill. A call heard through the actor forwarding the function's
 * stream is judged by the contract (`forwarded-safety.ts`): its elements may reach the actor in any order, and one
 * arriving after its end is dropped. Prints `ok - <name>` or `not ok - <name>`; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { COUNT, Fwd, fwd, Stream, stream } from "./ticket27-app.js"
import { DEADLINE, diagnose, type Heard, shardsNaming, watch } from "./ticket27-diagnose.js"
import { portBlock } from "./ports.js"
import { movedAmong, shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { atKill, type AtKill, logAnswers } from "./ticket27-answers.js"
import { forwardedSafety } from "./forwarded-safety.js"
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_FIRST, K_SHARE, probe, report, runsSafety, unanswered, until, within } from "./gates.js"

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket27-"))
const sqlite = join(dir, "t27.db")
const gauge = probe(sqlite)
const heard: Array<Heard> = []
// (this process's runner, r0, accounts its answers too; the account read once the runner killed is dead)
logAnswers(sqlite, "r0")
let account: AtKill | undefined
let killedAt = 0
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env: { ...process.env, T27_NAME: name, T27_ANSWERS: "1" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}


const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  // (Effect code here calls the function through the cluster: its implementation, built over the runner's provider)
  const ctx = yield* Layer.buildWithScope((stream as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(Layer.succeedContext(hosted as never))) as never, scope)
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the three runners share the shards)
  const fibers: Array<Fiber.Fiber<void>> = []
  // (what names each call in the file's messages)
  const naming = new Map<string, ReadonlyArray<string>>()
  const listen = (what: string, needles: ReadonlyArray<string>, call: Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>) => {
    const h: Heard = { what, elements: [] }
    naming.set(what, needles)
    heard.push(h)
    watch(h, needles, sqlite, children, () => gauge.gate(DEADLINE, K_CALL))
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(within(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), () => gauge.gate(120_000, K_CALL))),
      (x) => Effect.sync(() => { h.end = endOf(x) })), ctx as never) as Effect.Effect<void>))
  }
  // (the calls: \`issue(c, a)\` makes 8 of each kind, keyed \`<c><i>\` and \`<a><i>\`)
  const issue = (c: string, a: string) => {
    for (let i = 0; i < 8; i++) listen(`Fn.client(Stream) ${c}${i}`, [`"call":"${c}${i}"`], Fn.client(Stream)({ call: `${c}${i}` }) as never)
    for (let i = 0; i < 8; i++) listen(`Fwd ${a}${i}.relay`, [`arg:{"k":"${a}${i}"}`], Actor.client(Fwd)({ k: `${a}${i}` }).relay({ call: `${a}${i}` }) as never)
  }
  issue("c", "a")
  // (once every call has an element, the child runner running most of them dies)
  const first = yield* until(() => !heard.some((h) => h.elements.length === 0 && h.end === undefined), () => gauge.gate(10_000, K_FIRST))
  // (a call with no element at its gate: what the file holds for the first such, so the miss shows where it waits)
  const none = heard.find((h) => h.elements.length === 0 && h.end === undefined)
  if (!first.done && none !== undefined) {
    const needles = none.what.startsWith("Fwd ") ? [`arg:{"k":"${none.what.slice(4, none.what.indexOf("."))}"}`] : [`"call":"${none.what.split(" ").pop()}"`]
    console.log(`NO ELEMENT: ${none.what} at its gate, ${Math.round(first.ms)} ms\n${diagnose(sqlite, needles, children)}`.split("\n").map((l) => `# ${l}`).join("\n"))
  }
  assert.ok(first.done, `the control: some calls had no element ${Math.round(first.ms)} ms after they began (${heard.filter((h) => h.elements.length === 0 && h.end === undefined).map((h) => h.what).join(", ")})`)
  const running = (name: string) => heard.filter((h) => h.elements[0]?.startsWith(`${name}:`)).length
  const victim = running("r1") >= running("r2") ? children[0]! : children[1]!
  const cut = heard.filter((h) => h.elements[0]?.startsWith(`${victim.name}:`)).map((h) => h.what)
  // (ticket 407: no call ran on a child runner. Each call's end is said, and the file's record of the first actor call
  // that ended with no element, so the miss shows whether the calls ended Unavailable at the provider's bounds, failed
  // or were interrupted, rather than only that none ran there; the words before the parenthesis are unchanged)
  if (cut.length === 0) {
    const ended = heard.find((h) => h.what.startsWith("Fwd ") && h.elements.length === 0 && h.end !== undefined)
    if (ended !== undefined) console.log(`NO CHILD RUN: ${ended.what} ended ${ended.end} with no element, ${Math.round(first.ms)} ms\n${diagnose(sqlite, [`arg:{"k":"${ended.what.slice(4, ended.what.indexOf("."))}"}`], children)}`.split("\n").map((l) => `# ${l}`).join("\n"))
  }
  assert.ok(cut.length > 0, `the control: no call ran on a child runner (${heard.map((h) => h.elements[0]).join(", ")}; ends: ${heard.map((h) => `${h.what} -> ${h.end ?? "open"}`).join(", ")})`)
  killedAt = Date.now()
  victim.proc.kill("SIGKILL")
  const dead = victim.proc
  yield* Effect.promise(() => new Promise<void>((r) => { if (dead.exitCode !== null || dead.signalCode !== null) r(); else dead.once("exit", () => r()) }))
  account = atKill(sqlite, victim.name, killedAt)
  console.log(`# ${account.summary}`)
  // (the shards each call's actor and function live on, read while every call runs: a run again keeps its entity, so
  // its shard; and the shards that move between the runners that stay, as the runner killed leaves the assignment,
  // ticket 499: a call whose shard moves is stopped where it ran and runs again, and its caller, having heard the
  // first run, hears interruption, as for a runner's death)
  const runners = [0, 1, 2].map((i) => `localhost:${base + i}`)
  const victimAddress = `localhost:${base + 1 + children.indexOf(victim)}`
  const moves = movedAmong(runners, victimAddress)
  const shardsOf = new Map([...naming].map(([what, needles]) => [what, shardsNaming(sqlite, needles)]))
  const movedOf = (what: string) => [...shardsOf.get(what) ?? []].filter((s) => moves.has(s))
  for (const f of fibers) yield* Fiber.await(f)
  // (too sparse for a verdict: more of the same calls, no kill, while it is and under its cap, ticket 313)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { const from = fibers.length; issue(`xc${n}-`, `xa${n}-`); for (const f of fibers.slice(from)) yield* Fiber.await(f) }))
  yield* Scope.close(scope, Exit.void)
  console.log(`# killed ${victim.name} with ${cut.length} call(s) running there: ${cut.join(", ")}`)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  // (liveness: every call answered within its gate)
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  // (safety, over what was heard, is checked after the run, whatever it did: `runsSafety`; here, its liveness)
  for (const h of heard) if (unanswered(h.end)) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
  // (the control: the calls the killed runner was running were run again, or heard interruption; the rest ended well,
  // or heard interruption where a shard of theirs moved between the runners that stayed, ticket 499)
  const named = (s: string) => { const m = moves.get(s)!; return `${s} from ${m.from} to ${m.to}` }
  for (const h of heard) if (!cut.includes(h.what) && !h.end?.startsWith("result ")) {
    const moved = movedOf(h.what)
    if (h.end === "interrupted" && moved.length > 0) { console.log(`# ${h.what}, not on ${victim.name}, heard interruption: its shard ${moved.map(named).join(", ")} moved as ${victim.name} left`); continue }
    assert.fail(`${h.what}, not on ${victim.name}, ended ${h.end} (its shards ${[...shardsOf.get(h.what) ?? []].join(", ") || "none read"}; ${moves.size} shard(s) moved between the runners that stayed${moved.length > 0 ? `, ${moved.map(named).join(", ")} of them` : ", none of them"})`)
  }
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(180_000, K_ALL))))
const name = "ticket 27: a streaming call whose runner dies mid-stream is heard as one run (each element once, then its end) or as interruption, never two runs spliced (a function's caller, and an actor forwarding it)"
// (safety over everything heard, whatever the run did; then its liveness, against gates from its storage's latency)
// (Effect code's own calls of the function: one run's elements, each once, in order; the actor's forwarded calls by the
// contract, the same since decision 462, with the file's evidence of why an element is missing: `forwardedSafety`)
const forwarded = (h: Heard) => h.what.startsWith("Fwd ")
const unsafe = [...runsSafety(heard.filter((h) => !forwarded(h)), COUNT), ...forwardedSafety(sqlite, heard.filter(forwarded), COUNT), ...(account?.lost ?? [])]
if (unsafe.length > 0 && account !== undefined) {
  // (each call that heard a gap: its run's elements it missed, and every write naming each, with its answer)
  for (const h of heard) {
    const first = h.elements[0]
    if (first === undefined) continue
    const run = first.split(":").slice(0, 2).join(":")
    const got = new Set(h.elements)
    const top = h.end?.startsWith("result ") ? COUNT : Math.max(...h.elements.map((e) => Number(e.split(":")[2])))
    for (let i = 1; i <= top; i++) {
      if (got.has(`${run}:${i}`)) continue
      console.log(`# ${h.what} missed ${run}:${i}; its writes:`)
      for (const l of account.naming(`${run}:${i}`)) console.log(`#   ${l}`)
    }
  }
}
if (report(name, unsafe, exit, gauge)) failed = true
if (failed) {
  for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").slice(-15).join("\n")}`) } catch { /* none */ } }
}
process.exit(failed ? 1 : 0)

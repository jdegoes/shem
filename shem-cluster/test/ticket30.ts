/**
 * Ticket 30: an actor's runner that dies after the actor's turn was saved and the message that made it answered, but
 * before the turn's sends were handed to the cluster. The sends wait in the actor's outbox, sent again when the actor
 * is next restored; but a runner restores an actor only when a message reaches it, or when it hosts the actor's type
 * (as it starts). The runners still alive started long before, and nothing more comes for an actor whose function's
 * end it has just forwarded, so its end never went, and its caller waited for ever. Now a runner that takes shards over
 * wakes the stored actors of those shards whose outboxes hold sends.
 *
 * A real cluster: two runner processes (`ticket27-runner.ts`) and one in this process, on one SQLite file in a
 * temporary directory. One child (`r1`) refuses to save an actor's end to its caller (as a storage refusing it would)
 * and dies 1.5 s after the first refusal (`T27_KILL_AFTER_REPLY=1`). Many calls of an actor's method that forwards a
 * function's stream start at once from this process, and every call must end (a result, or interruption) by its
 * deadline (`ticket27-diagnose.ts` prints a late call's state). Prints `ok - <name>` or `not ok - <name>`; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import { Sharding } from "effect/cluster"
import { DatabaseSync } from "node:sqlite"
import * as Ch from "effect/Channel"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { COUNT, Fwd, fwd, stream } from "./ticket27-app.js"
import { DEADLINE, type Heard, watch } from "./ticket27-diagnose.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { forwardedSafety } from "./forwarded-safety.js"
import { endOf, K_ALL, K_CALL, K_SHARE, probe, report, runsSafety, unanswered, within } from "./gates.js"

const CALLS = 24
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket30-"))
const sqlite = join(dir, "t27.db")
const gauge = probe(sqlite)
const heard: Array<Heard> = []
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const env = { ...process.env, T27_NAME: name, ...(name === "r1" ? { T27_KILL_AFTER_REPLY: "1" } : {}) }
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}
const victim = children[0]!
const died = new Promise<string | null>((resolve) => victim.proc.once("exit", (_code, signal) => resolve(signal)))


const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the three runners share the shards)
  // (the harness, ticket 310: the control needs r1 to host an actor whose end it refuses, so at least one call's actor
  // is on a shard r1 holds, checked once the shards are shared, before any call; none is a harness error, named, never
  // the control's pass or failure by the luck of routing)
  const onR1 = yield* Effect.provide(Effect.gen(function* () {
    const sh = yield* Sharding.Sharding
    const db = new DatabaseSync(sqlite)
    try {
      db.exec("pragma busy_timeout = 5000")
      const owner = new Map((db.prepare("select shard_id as s, address as a from cluster_locks").all() as Array<{ s: string; a: string }>).map((r) => [r.s, r.a]))
      return Array.from({ length: CALLS }, (_, i) => i).filter((i) => owner.get(sh.getShardId(`arg:{"k":"e${i}"}` as never, "default").toString()) === `localhost:${base + 1}`)
    } finally { db.close() }
  }), hosted as never) as Effect.Effect<Array<number>>
  assert.ok(onR1.length > 0, `the harness: none of the ${CALLS} calls' actors is on a shard r1 (localhost:${base + 1}) holds, so r1 can refuse no actor's end`)
  console.log(`# ${onR1.length} of the ${CALLS} calls' actors are on r1's shards: ${onR1.map((i) => `e${i}`).join(", ")}`)
  const fibers: Array<Fiber.Fiber<void>> = []
  for (let i = 0; i < CALLS; i++) {
    const h: Heard = { what: `Fwd e${i}.relay`, elements: [] }
    heard.push(h)
    watch(h, [`arg:{"k":"e${i}"}`], sqlite, children, () => gauge.gate(DEADLINE, K_CALL))
    const call = Actor.client(Fwd)({ k: `e${i}` }).relay({ call: `e${i}` }) as unknown as Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(within(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), () => gauge.gate(120_000, K_CALL))),
      (x) => Effect.sync(() => { h.end = endOf(x) })), hosted as never) as Effect.Effect<void>))
  }
  // (the control: `r1` refused an actor's end and died)
  // (waited on its gate, as every other step: on a slow storage the call r1 dies in takes as long as a call does)
  const signal = yield* within(Effect.promise(() => died), () => gauge.gate(60_000, K_CALL))
  assert.equal(signal, "SIGKILL", `the control: r1 did not die after refusing an actor's end (${signal})`)
  for (const f of fibers) yield* Fiber.await(f)
  yield* Scope.close(scope, Exit.void)
  const cut = heard.filter((h) => h.elements[0]?.startsWith("r1:"))
  console.log(`# ${victim.name} died after refusing an actor's end, with ${cut.length} call(s) running there: ${cut.map((h) => h.what).join(", ")}`)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  assert.ok(readFileSync(victim.log, "utf8").includes("failing a call's end"), "the control: r1 refused no actor's end")
  // (liveness: every call answered within its gate)
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  // (safety, over what was heard, is checked after the run, whatever it did: `runsSafety`; here, its liveness)
  for (const h of heard) if (unanswered(h.end)) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(180_000, K_ALL))))
const name = "ticket 30: an actor whose runner dies after its turn was saved and answered, its end not yet sent, still sends it: every forwarded call ends (one run's elements, then its end, or interruption) by its deadline"
// (safety over everything heard, whatever the run did; then its liveness, against gates from its storage's latency)
// (the actor's forwarded calls by the contract: `forwardedSafety`)
if (report(name, [...runsSafety(heard.filter((h) => !h.what.startsWith("Fwd ")), COUNT), ...forwardedSafety(sqlite, heard.filter((h) => h.what.startsWith("Fwd ")), COUNT)], exit, gauge)) failed = true
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-12).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)

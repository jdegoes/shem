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
import * as Ch from "effect/Channel"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { COUNT, Fwd, fwd, stream } from "./ticket27-app.js"
import { DEADLINE, type Heard, watch } from "./ticket27-diagnose.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const CALLS = 24
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket30-"))
const sqlite = join(dir, "t27.db")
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

const runOf = (e: string) => e.split(":").slice(0, 2).join(":")

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  yield* Effect.sleep("6 seconds")   // (the three runners share the shards)
  const heard: Array<Heard> = []
  const fibers: Array<Fiber.Fiber<void>> = []
  for (let i = 0; i < CALLS; i++) {
    const h: Heard = { what: `Fwd e${i}.relay`, elements: [] }
    heard.push(h)
    watch(h, [`arg:{"k":"e${i}"}`], sqlite, children)
    const call = Actor.client(Fwd)({ k: `e${i}` }).relay({ call: `e${i}` }) as unknown as Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(Effect.timeout(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), "120 seconds")),
      (x) => Effect.sync(() => { h.end = Exit.isSuccess(x) ? `result ${String(x.value)}` : Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}` })), hosted as never) as Effect.Effect<void>))
  }
  // (the control: `r1` refused an actor's end and died)
  const signal = yield* Effect.promise(() => Promise.race([died, new Promise<string>((r) => setTimeout(() => r("still running"), 60_000))]))
  assert.equal(signal, "SIGKILL", `the control: r1 did not die after refusing an actor's end (${signal})`)
  for (const f of fibers) yield* Fiber.await(f)
  yield* Scope.close(scope, Exit.void)
  const cut = heard.filter((h) => h.elements[0]?.startsWith("r1:"))
  console.log(`# ${victim.name} died after refusing an actor's end, with ${cut.length} call(s) running there: ${cut.map((h) => h.what).join(", ")}`)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  assert.ok(readFileSync(victim.log, "utf8").includes("failing a call's end"), "the control: r1 refused no actor's end")
  // every answer holds one run's elements, each once, in order; an end that is a result is that run's
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended ${DEADLINE / 1000} s after it began (it ended ${h.end}): see its DEADLINE report above`)
  for (const h of heard) {
    const runs = [...new Set(h.elements.map(runOf))]
    if (runs.length > 1) { wrong.push(`${h.what} spliced runs ${runs.join(" and ")}: ${h.elements.join(" ")}`); continue }
    const want = h.elements.map((_, i) => `${runs[0]}:${i + 1}`)
    if (h.elements.join(" ") !== want.join(" ")) wrong.push(`${h.what} heard ${h.elements.join(" ")}, not one run's elements in order, each once`)
    if (h.end?.startsWith("result ")) {
      if (h.end !== `result ${runs[0]}` || h.elements.length !== COUNT) wrong.push(`${h.what} ended ${h.end} after ${h.elements.join(" ")}`)
    } else if (h.end !== "interrupted") wrong.push(`${h.what} ended ${h.end}`)
  }
  assert.deepEqual(wrong, [], wrong.join("\n"))
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "180 seconds")))
const name = "ticket 30: an actor whose runner dies after its turn was saved and answered, its end not yet sent, still sends it: every forwarded call ends (one run's elements, then its end, or interruption) by its deadline"
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
}
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-12).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)

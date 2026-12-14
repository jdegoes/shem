/**
 * Ticket 27, its second audit: a function call's runner that dies after its run's last element and before its end is
 * persisted. The run's number must not repeat when the call runs again: before this fix the count of runs (`~fnrun/`)
 * was removed as the end was made, before the end was handed to the message storage, so the run again was numbered
 * `r1` once more and answered under the first run's ids. The storage dropped as many of its elements as the first run
 * had delivered (all of them) and passed its end, which the receiver took as the end of the run it was hearing: the
 * first run's elements, then the second run's result, two runs spliced into one answer.
 *
 * A real cluster: two runner processes (`ticket27-runner.ts`) and one in this process, on one SQLite file in a
 * temporary directory. One child (`r1`) kills itself (SIGKILL) as it is about to persist the end of a function call's
 * run (`T27_KILL_AT_END=1`). Many calls of an actor's method that forwards the function's stream start at once from
 * this process (the actor's turns hear the function's runs; Effect code's own calls of the function run in its process,
 * not on a runner), and every call is awaited. The function's elements name their run (`<runner>:<run>:<i>`), so an
 * answer holding two runs shows. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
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
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket27-end-"))
const sqlite = join(dir, "t27.db")
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const env = { ...process.env, T27_NAME: name, ...(name === "r1" ? { T27_KILL_AT_END: "1" } : {}) }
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
  // (the control: `r1` ran a call to its last element and died persisting its end)
  const signal = yield* Effect.promise(() => Promise.race([died, new Promise<string>((r) => setTimeout(() => r("still running"), 60_000))]))
  assert.equal(signal, "SIGKILL", `the control: r1 did not die at a run's end (${signal}); calls: ${heard.map((h) => h.elements[0]).join(", ")}`)
  console.log(`# ${new Date().toISOString()} r1 died; waiting for every call to end`)
  for (const f of fibers) yield* Fiber.await(f)
  console.log(`# ${new Date().toISOString()} every call ended; closing this process's runner`)
  yield* Scope.close(scope, Exit.void)
  console.log(`# ${new Date().toISOString()} closed`)
  const cut = heard.filter((h) => h.elements[0]?.startsWith("r1:"))
  console.log(`# ${victim.name} died at a run's end with ${cut.length} call(s) running there: ${cut.map((h) => h.what).join(", ")}`)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
  assert.ok(cut.some((h) => h.elements.length === COUNT && h.elements.every((e) => e.startsWith("r1:"))),
    "the control: no call heard every element of its run on r1 before r1 died at a run's end")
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
  // (the rest, not on r1, ended well)
  for (const h of heard) if (!cut.includes(h)) assert.ok(h.end?.startsWith("result "), `${h.what}, not on r1, ended ${h.end}`)
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "180 seconds")))
const name = "ticket 27: a function call's runner dying after the run's last element, before its end is persisted, does not number the run again the same: the caller hears one run (each element once, then its end) or interruption, never the first run's elements and the second's result"
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
}
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-12).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)

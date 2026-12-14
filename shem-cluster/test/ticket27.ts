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
 * (`<runner>:<run>:<i>`), so an answer holding two runs shows. Prints `ok - <name>` or `not ok - <name>`; any failure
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
import { DEADLINE, type Heard, watch } from "./ticket27-diagnose.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket27-"))
const sqlite = join(dir, "t27.db")
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env: { ...process.env, T27_NAME: name }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}

const runOf = (e: string) => e.split(":").slice(0, 2).join(":")

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite, runner: { port: base } }) as never, scope)
  // (Effect code here calls the function through the cluster: its implementation, built over the runner's provider)
  const ctx = yield* Layer.buildWithScope((stream as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(Layer.succeedContext(hosted as never))) as never, scope)
  yield* Effect.sleep("6 seconds")   // (the three runners share the shards)
  const heard: Array<Heard> = []
  const fibers: Array<Fiber.Fiber<void>> = []
  const listen = (what: string, needles: ReadonlyArray<string>, call: Ch.Channel<string, unknown, string, unknown, unknown, unknown, any>) => {
    const h: Heard = { what, elements: [] }
    heard.push(h)
    watch(h, needles, sqlite, children)
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(Effect.timeout(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { h.elements.push(e) })), "120 seconds")),
      (x) => Effect.sync(() => { h.end = Exit.isSuccess(x) ? `result ${String(x.value)}` : Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}` })), ctx as never) as Effect.Effect<void>))
  }
  for (let i = 0; i < 8; i++) listen(`Fn.client(Stream) c${i}`, [`"call":"c${i}"`], Fn.client(Stream)({ call: `c${i}` }) as never)
  for (let i = 0; i < 8; i++) listen(`Fwd a${i}.relay`, [`arg:{"k":"a${i}"}`], Actor.client(Fwd)({ k: `a${i}` }).relay({ call: `a${i}` }) as never)
  // (once every call has an element, the child runner running most of them dies)
  for (let i = 0; i < 200 && heard.some((h) => h.elements.length === 0 && h.end === undefined); i++) yield* Effect.sleep(50)
  assert.ok(!heard.some((h) => h.elements.length === 0 && h.end === undefined), `the control: some calls had no element 10 s after they began (${heard.filter((h) => h.elements.length === 0 && h.end === undefined).map((h) => h.what).join(", ")})`)
  const running = (name: string) => heard.filter((h) => h.elements[0]?.startsWith(`${name}:`)).length
  const victim = running("r1") >= running("r2") ? children[0]! : children[1]!
  const cut = heard.filter((h) => h.elements[0]?.startsWith(`${victim.name}:`)).map((h) => h.what)
  assert.ok(cut.length > 0, `the control: no call ran on a child runner (${heard.map((h) => h.elements[0]).join(", ")})`)
  victim.proc.kill("SIGKILL")
  for (const f of fibers) yield* Fiber.await(f)
  yield* Scope.close(scope, Exit.void)
  console.log(`# killed ${victim.name} with ${cut.length} call(s) running there: ${cut.join(", ")}`)
  for (const h of heard) console.log(`# ${h.what}: ${h.elements.join(" ")} -> ${h.end}`)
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
  // (the control: the calls the killed runner was running were run again, or heard interruption; the rest ended well)
  for (const h of heard) if (!cut.includes(h.what)) assert.ok(h.end?.startsWith("result "), `${h.what}, not on ${victim.name}, ended ${h.end}`)
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "180 seconds")))
const name = "ticket 27: a streaming call whose runner dies mid-stream is heard as one run (each element once, then its end) or as interruption, never two runs spliced (a function's caller, and an actor forwarding it)"
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
  for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").slice(-15).join("\n")}`) } catch { /* none */ } }
}
process.exit(failed ? 1 : 0)

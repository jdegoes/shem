/**
 * The fourth audit's finding 3, on a real cluster: a function call's runner that dies after the run's fiber ended (its
 * end made, and what the end let go answered) but before the end is saved. Under ticket 28's fix each element was
 * answered once the run's fiber ended, before its end was handed over: the message storage then held the elements
 * processed and the `Run` not, so the `Run` was delivered again with none of its input, and the run again waited for
 * it for ever. The input is now kept in the store until the `Run` has its reply.
 *
 * Ticket 28's cluster (`ticket28.ts`): two runner processes (`ticket27-runner.ts`, hosting `ticket28-app.ts`) and one in
 * this process, on one SQLite file. Many actors each call a function that receives (`t28recv`) with eight words and
 * ".". Both children refuse to save a run's end (`T27_KILL_BEFORE_END=1`: its insert fails, and is tried again) and
 * die 1.5 s after the first refusal. Every call must answer all eight words, in order, each once, by its deadline.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { recv, Sender, sender } from "./ticket28-app.js"
import { DEADLINE, type Heard, watch } from "./ticket27-diagnose.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const CALLS = 12
const WORDS = ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8"]
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-audit4-end-"))
const sqlite = join(dir, "a4.db")
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env: { ...process.env, T27_NAME: name, T27_APP: "t28", T27_KILL_BEFORE_END: "1" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [sender], functions: recv, sqlite, runner: { port: base } }) as never, scope)
  yield* Effect.sleep("6 seconds")   // (the three runners share the shards)
  const heard: Array<Heard> = []
  const fibers: Array<Fiber.Fiber<void>> = []
  for (let i = 0; i < CALLS; i++) {
    const h: Heard = { what: `Sender s${i}.send`, elements: [] }
    heard.push(h)
    watch(h, [`arg:{"k":"s${i}"}`], sqlite, children)
    const call = Actor.client(Sender)({ k: `s${i}` }).send({ words: WORDS }) as unknown as Effect.Effect<string>
    fibers.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(Effect.timeout(call, "90 seconds")),
      (x) => Effect.sync(() => { h.end = Exit.isSuccess(x) ? `result ${x.value}` : Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}` })), hosted as never) as Effect.Effect<void>))
  }
  for (const f of fibers) yield* Fiber.await(f)
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what} -> ${h.end}`)
  // (the control: a child refused a run's end, and died)
  const refused = children.filter((c) => readFileSync(c.log, "utf8").includes("refusing a run's end"))
  assert.ok(refused.length > 0, "the control: no child refused a run's end")
  console.log(`# ${refused.map((c) => c.name).join(" and ")} refused a run's end and died`)
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended ${DEADLINE / 1000} s after it began (it ended ${h.end}): see its DEADLINE report above`)
  for (const h of heard) {
    const m = /^result (\S+)\|(.*)$/.exec(h.end ?? "")
    if (m === null) { wrong.push(`${h.what} ended ${h.end}`); continue }
    if (m[2] !== WORDS.join(",")) wrong.push(`${h.what}'s run ${m[1]} got ${m[2] || "nothing"}, not ${WORDS.join(",")}`)
  }
  assert.deepEqual(wrong, [], wrong.join("\n"))
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "180 seconds")))
const name = "audit 4 (Cluster): a function call's runner that dies after its run's end is made and before it is saved leaves a run again its whole input"
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
}
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-12).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)

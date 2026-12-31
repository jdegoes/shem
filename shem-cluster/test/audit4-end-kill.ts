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
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_SHARE, probe, report, within, wordsSafety } from "./gates.js"

const CALLS = 12
const WORDS = ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8"]
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-audit4-end-"))
const sqlite = join(dir, "a4.db")
const gauge = probe(sqlite)
const heard: Array<Heard> = []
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
  yield* shardsShared(sqlite, [0, 1, 2].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the three runners share the shards)
  // (the calls, each heard and judged; \`issue(tag)\` makes CALLS of them, keyed \`<tag><i>\`)
  const issue = (tag: string) => {
    const made: Array<Fiber.Fiber<void>> = []
    for (let i = 0; i < CALLS; i++) {
      const h: Heard = { what: `Sender ${tag}${i}.send`, elements: [] }
      heard.push(h)
      watch(h, [`arg:{"k":"${tag}${i}"}`], sqlite, children, () => gauge.gate(DEADLINE, K_CALL))
      const call = Actor.client(Sender)({ k: `${tag}${i}` }).send({ words: WORDS }) as unknown as Effect.Effect<string>
      made.push(Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(within(call, () => gauge.gate(90_000, K_CALL))),
        (x) => Effect.sync(() => { h.end = endOf(x) })), hosted as never) as Effect.Effect<void>))
    }
    return made
  }
  const fibers: Array<Fiber.Fiber<void>> = issue("s")
  for (const f of fibers) yield* Fiber.await(f)
  // (too sparse for a verdict: more of the same calls, no kill, while it is and under its cap, ticket 313)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { for (const f of issue(`x${n}-`)) yield* Fiber.await(f) }))
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what} -> ${h.end}`)
  // (the control: a child refused a run's end, and died)
  const refused = children.filter((c) => readFileSync(c.log, "utf8").includes("refusing a run's end"))
  assert.ok(refused.length > 0, "the control: no child refused a run's end")
  console.log(`# ${refused.map((c) => c.name).join(" and ")} refused a run's end and died`)
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  // (safety, over what was heard, is checked after the run, whatever it did: `wordsSafety`; here, its liveness)
  for (const h of heard) if (!h.end?.startsWith("result ")) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  assert.deepEqual(wrong, [], wrong.join("\n"))
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(180_000, K_ALL))))
const name = "audit 4 (Cluster): a function call's runner that dies after its run's end is made and before it is saved leaves a run again its whole input"
// (safety over everything heard, whatever the run did; then its liveness, against gates from its storage's latency)
if (report(name, wordsSafety(heard, WORDS), exit, gauge, "every result its run's whole input, each element once, in order")) failed = true
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-12).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)

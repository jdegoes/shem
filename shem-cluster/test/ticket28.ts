/**
 * Ticket 28: a function that receives, its runner killed after it took some of what it was sent, runs again on another
 * runner; the run again must get its whole input, each element once, from the first, as on memory and SQLite. Before
 * the fix, an element was answered as soon as it reached the call's entity (kept in that runner's memory only), so the
 * message storage held it processed and a run again was never sent it: here, every word reaches the first runner at
 * once, so the run again got none of them, not even the "." that ends its input, and its caller waited for ever.
 *
 * A real cluster: two runner processes (`ticket27-runner.ts`, hosting `ticket28-app.ts`) and one in this process, on
 * one SQLite file in a temporary directory. Many actors each call a function that receives (`t28recv`), sending it eight
 * words then "."; it takes one word every 400 ms, logging each, and answers its run and every word it got. Once a
 * child runner's runs have taken three words, that runner is killed (SIGKILL); every call must then answer all eight
 * words, in order, each once, by its deadline (`ticket27-diagnose.ts` prints a late call's state). Prints
 * `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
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
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_FIRST, K_SHARE, probe, report, until, within, wordsSafety } from "./gates.js"

const CALLS = 12
const WORDS = ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8"]
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket28-"))
const sqlite = join(dir, "t28.db")
const gauge = probe(sqlite)
const heard: Array<Heard> = []
const base = await portBlock(20)
const children: Array<{ name: string; proc: ChildProcess; log: string }> = []
process.on("exit", () => { for (const c of children) if (c.proc.exitCode === null && c.proc.signalCode === null) c.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const here = dirname(fileURLToPath(import.meta.url))
for (const [i, name] of ["r1", "r2"].entries()) {
  const log = join(dir, `${name}.log`)
  const proc = spawn(process.execPath, [join(here, "ticket27-runner.js"), sqlite, String(base + 1 + i)], { env: { ...process.env, T27_NAME: name, T27_APP: "t28" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push({ name, proc, log })
}

/** The words each run of `t28recv` on a child took so far, by run, from its log. */
const taken = (log: string): Map<string, Array<string>> => {
  const runs = new Map<string, Array<string>>()
  for (const line of readFileSync(log, "utf8").split("\n")) {
    const m = /^t28got (\S+) (\S+)$/.exec(line)
    if (m) runs.set(m[1]!, [...(runs.get(m[1]!) ?? []), m[2]!])
  }
  return runs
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
  // (once a child's runs have taken three words, and none has taken them all, the child with the most such runs dies)
  const partway = (name: string) => [...taken(children.find((c) => c.name === name)!.log).values()].filter((w) => w.length >= 3 && w.length < WORDS.length).length
  const first = yield* until(() => partway("r1") + partway("r2") > 0, () => gauge.gate(4000, K_FIRST))
  assert.ok(first.done, `the control: no run on a child had taken three words, and not all, in ${Math.round(first.ms)} ms`)
  const victim = partway("r1") >= partway("r2") ? children[0]! : children[1]!
  victim.proc.kill("SIGKILL")
  const cut = [...taken(victim.log).entries()].filter(([, w]) => w.length < WORDS.length)
  assert.ok(cut.length > 0, "the control: no run on a child had taken some words, and not all, when it was killed")
  console.log(`# killed ${victim.name} with ${cut.length} run(s) partway: ${cut.map(([r, w]) => `${r} took ${w.join(",")}`).join("; ")}`)
  for (const f of fibers) yield* Fiber.await(f)
  // (too sparse for a verdict: more of the same calls, no kill, while it is and under its cap, ticket 313)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { for (const f of issue(`x${n}-`)) yield* Fiber.await(f) }))
  yield* Scope.close(scope, Exit.void)
  for (const h of heard) console.log(`# ${h.what} -> ${h.end}`)
  const wrong: Array<string> = []
  for (const h of heard) if (h.late) wrong.push(`${h.what} had not ended within its deadline (${Math.round(gauge.gate(DEADLINE, K_CALL) / 1000)} s) after it began (it ended ${h.end}): see its DEADLINE report above`)
  // (safety, over what was heard, is checked after the run, whatever it did: `wordsSafety`; here, its liveness)
  for (const h of heard) if (!h.end?.startsWith("result ")) wrong.push(`${h.what} was not answered: ${h.end ?? "no end"}`)
  // (every call answered: those whose run was cut off, which never ended, were answered by a run again)
  assert.deepEqual(wrong, [], wrong.join("\n"))
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(180_000, K_ALL))))
const name = "ticket 28: a function that receives, run again after its runner is killed partway through its input, gets its whole input again, from the first element, each once"
// (safety over everything heard, whatever the run did; then its liveness, against gates from its storage's latency)
if (report(name, wordsSafety(heard, WORDS), exit, gauge, "every result its run's whole input, each element once, in order")) failed = true
for (const c of children) { try { console.log(`# ${c.name}'s log:\n${readFileSync(c.log, "utf8").split("\n").filter((l) => l !== "").slice(-12).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ } }
process.exit(failed ? 1 : 0)

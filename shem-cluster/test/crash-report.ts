/**
 * Ticket 173 on Effect Cluster: a function's crash, in a call an actor made (run by the function's entity through
 * core's executor, `executeCall`, over the wire), is reported once, in `defectReport`'s wording, `<function>: a
 * defect; its call ends interrupted: <defect>`, as core's test/crash-report.ts has it on memory (decision 391); before,
 * it was the Cause's bare text, the function unnamed. The actor hears the call interrupted. A real socket runner
 * (`host`) in this process, on a SQLite file in a temporary directory; the actor asked through its HTTP port. Prints
 * `ok - <name>` or `not ok - <name>`; any failure exits non-zero. Its mutant batch is test/crash-report-mutants.mjs.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-crashreport-"))
const base = await portBlock(2)

const Crash = Fn.define("crashrep173cl", { argument: { n: Schema.Number }, result: Schema.String })
const crash = Fn.implement(Crash)(() => Effect.die(new Error("crash on purpose 173cl")))
const Caller = Actor.define("crashcaller173cl", { make: { n: Schema.Number }, methods: { go: { result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: {
    go: Method.implement(Caller.methods.go)({
      calls: { f: Call.one(Crash) },
      on: {
        start: ({ request }) => [request.f({ n: 1 })],
        response: { f: ({ response, succeed }) => [succeed(Exit.isFailure(response) && Cause.hasInterruptsOnly(response.cause) ? "interrupted" : JSON.stringify(response).slice(0, 300))] }
      }
    })
  }
})

const crashLines = (logged: ReadonlyArray<string>) => logged.filter((l) => l.includes("crash on purpose 173cl"))

const cr1 = check("CR-CL1 Cluster: a function's crash in a call an actor made is reported once, as defectReport says it, and the actor hears the call interrupted", Effect.scoped(Effect.gen(function* () {
  const http = base + 1
  // (the runner's defects are logged; captured here, and restored when the scope closes)
  const logged: Array<string> = []
  const orig = { error: console.error, log: console.log }
  yield* Effect.addFinalizer(() => Effect.sync(() => { Object.assign(console, orig) }))
  console.error = console.log = (...x: Array<unknown>) => { logged.push(x.map(String).join(" ")) }
  yield* Layer.build(ShemCluster.host({ actors: [caller], functions: crash, sqlite: join(dir, "cr.db"), runner: { port: base }, http: { port: http } }) as never)
  const got = yield* Effect.promise(async () => {
    const r = await fetch(`http://127.0.0.1:${http}/crashcaller173cl/${encodeURIComponent(`arg:${JSON.stringify({ n: 1 })}`)}/go`, { method: "POST", signal: AbortSignal.timeout(60_000) })
    return { status: r.status, text: await r.text() }
  })
  assert.deepEqual([got.status, got.text], [200, JSON.stringify("interrupted")], `the actor's answer: ${got.status} ${got.text.slice(0, 300)}`)
  // (reported before the call's end was answered, so before the actor heard it; its log line forked then: waited for,
  // not for a fixed time)
  while (crashLines(logged).length === 0) yield* Effect.sleep("5 millis")
  const lines = crashLines(logged)
  assert.equal(lines.length, 1, `the crash was reported ${lines.length} times, not once: ${JSON.stringify(lines).slice(0, 600)}`)
  assert.ok(lines[0]!.includes("crashrep173cl: a defect; its call ends interrupted: Error: crash on purpose 173cl"),
    `the crash was reported in other words than defectReport's (bare): ${JSON.stringify(lines[0]).slice(0, 400)}`)
})) as never)

Effect.runPromise(cr1 as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

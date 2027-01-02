/**
 * One runner process of ticket 27's tests (`ticket27.ts` and `ticket27-end.ts` spawn it, and kill it with SIGKILL
 * mid-stream):
 *
 *     T27_NAME=r1 node dist/test/ticket27-runner.js <sqlite> <port>
 *
 * With `T27_KILL_AT_END=1` it kills itself (SIGKILL) the moment it is about to persist the end of a function call's run
 * (an answer whose id carries `#r<run>#<n>` and whose wire is an end), before the message storage holds it: the runner
 * dies with every element of that run delivered and its end lost (`ticket27-end.ts`).
 *
 * With `T27_KILL_AFTER_REPLY=1` it refuses to save an actor's end to a caller from Effect code, and kills itself 1.5 s
 * after the first refusal: the actor's turn is saved and answered, its end still in its outbox (`ticket30.ts`).
 *
 * With `T27_APP=t28` it hosts ticket 28's application (`ticket28-app.ts`) instead of ticket 27's.
 *
 * With `T27_KILL_AFTER_LOST=1` it kills itself right after a receiver that heard a later run of a call saves its turn
 * (the interruption it heard, and the stop of that run in its outbox), before the stop is handed over (`ticket31.ts`).
 * (Ticket 31's window, between a run mark's removal and that save, is gone: the run heard is kept in the turn's own
 * snapshot.)
 *
 * With `T27_KILL_AFTER_END=1` it kills itself right after the commit that saves the end of a function call's run: the
 * caller hears the end, and the call's `Run`, unanswered, is delivered again (`run-after-end.ts`, ticket 477).
 *
 * With `T27_REFUSE_ENDED=1` it refuses every write of a function's table that records a call one per key's end
 * (`refuse-ended.ts`, `run-after-refused-end.ts`, ticket 505).
 *
 * With `T27_LOG_KEYED=1` it logs how each claim of a call one per key is answered (`keyed <how> <entity>`, the
 * provider's `fnKeyed` hook, `run-after-end-keyed.ts`, ticket 500).
 *
 * With `T27_KILL_BEFORE_END=1` it refuses to save a function call's run's end, and kills itself 1.5 s after the first
 * refusal: the run's fiber has ended, and its end is never saved (`audit4-end-kill.ts`).
 */
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { accountLoops } from "./gates.js"
import { logAnswers } from "./ticket27-answers.js"
import { fwd, stream } from "./ticket27-app.js"
import { recv, sender } from "./ticket28-app.js"
import { runChild } from "./child-runner.js"
import { refuseEnded } from "./refuse-ended.js"

/** Every statement the provider makes on its file, with its parameters, as it is about to be made (the provider's test
 *  hook `statement`; a throw refuses it, as `node:sqlite` would). The provider's calls into `node:sqlite` were made in
 *  this thread, and patched on its prototypes, before its connection moved into a worker (ticket 443). */
const watchStatements = (watch: (sql: string, params: ReadonlyArray<unknown>) => void): void => {
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { statement?: (c: { kind: string; sql: string; params: ReadonlyArray<unknown> }) => void | (() => void) }
  const before = hooks.statement
  hooks.statement = (c) => { const also = before?.(c); if (c.kind !== "exec") watch(c.sql, c.params); return also }
}

if (process.env.T27_KILL_AT_END === "1") {
  // (the runner's SQL client, `sqliteClient`, runs its statements through `node:sqlite`: a message is inserted into the cluster's
  // messages table with its payload, the envelope's JSON, as one parameter)
  const runEnd = (sql: string, params: ReadonlyArray<unknown>) => /^\s*insert\b[^(]*\binto\b/i.test(sql) && /_messages/.test(sql)
    && params.some((p) => typeof p === "string" && /#r\d+#\d+"/.test(p) && p.includes(String.raw`\"t\":\"end\"`))
  watchStatements((sql, params) => {
    if (runEnd(sql, params)) {
      console.log(`killed at a run's end: ${String(params.find((p) => typeof p === "string" && p.includes("#r"))).slice(0, 300)}`)
      process.kill(process.pid, "SIGKILL")
    }
  })
}

if (process.env.T27_KILL_BEFORE_END === "1") {
  // (the end of a function call's run is refused by the message storage (its insert fails, as a storage refusing it
  // would), so its send is tried again and again, and the runner dies 1.5 s after the first refusal: long after the run's
  // fiber ended and what that lets go was answered, with the end never saved: `audit4-end-kill.ts`)
  const runEnd = (sql: string, params: ReadonlyArray<unknown>) => /^\s*insert\b[^(]*\binto\b/i.test(sql) && /_messages/.test(sql)
    && params.some((p) => typeof p === "string" && /#r\d+#\d+"/.test(p) && p.includes(String.raw`\"t\":\"end\"`))
  let dying = false
  watchStatements((sql, params) => {
    if (runEnd(sql, params)) {
      if (!dying) {
        dying = true
        console.log(`refusing a run's end, and dying in 1.5 s: ${String(params.find((p) => typeof p === "string" && p.includes("#r"))).slice(0, 200)}`)
        setTimeout(() => process.kill(process.pid, "SIGKILL"), 1500)
      }
      throw new Error("refused (audit 4's test)")
    }
  })
}

if (process.env.T27_KILL_AFTER_REPLY === "1") {
  // (an actor's end to its caller from Effect code is a `Complete` to the call's record, `ShemCall`: its insert fails
  // here, as a storage refusing it would, so its send is tried again and again, and the runner dies 1.5 s after the
  // first: long after the actor's turn was saved and the message that made it was answered, with the end still unsent)
  const callEnd = (sql: string, params: ReadonlyArray<unknown>) => /^\s*insert\b[^(]*\binto\b/i.test(sql) && /_messages/.test(sql)
    && params.some((p) => p === "ShemCall") && params.some((p) => typeof p === "string" && p.includes(String.raw`\"t\":\"end\"`))
  let dying = false
  watchStatements((sql, params) => {
    if (callEnd(sql, params)) {
      if (!dying) {
        dying = true
        console.log(`failing a call's end, and dying in 1.5 s: ${String(params.find((p) => typeof p === "string" && p.includes(String.raw`\"t\":\"end\"`))).slice(0, 200)}`)
        setTimeout(() => process.kill(process.pid, "SIGKILL"), 1500)
      }
      throw new Error("refused (ticket 27's test)")
    }
  })
}

if (process.env.T27_KILL_AFTER_LOST === "1") {
  // (a receiver that hears a later run of a call saves its turn, the interruption it heard, with the stop of that later
  // run in its outbox, and then hands the stop over. The runner dies right after the save, the stop not handed over: the
  // runner that holds the actor next must send it, and the caller still hears one run or interruption.)
  // (the save is a statement in its transaction: the runner dies once that transaction's commit has landed, ticket 443)
  let saved: string | undefined
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { statement?: (c: { kind: string; sql: string; params: ReadonlyArray<unknown> }) => void | (() => void) }
  const before = hooks.statement
  hooks.statement = (c) => {
    const also = before?.(c)
    if (c.kind !== "exec" && /shem_actors/.test(c.sql) && /^\s*insert\b/i.test(c.sql) && c.params.some((p) => typeof p === "string" && /"t":"end","handle":"[^"]*","toCaller":false/.test(p))) saved = String(c.params[0])
    if (c.kind === "exec" && saved !== undefined && /^\s*commit\b/i.test(c.sql)) {
      const what = saved
      return () => { also?.(); console.log(`killed after saving a turn that stops a later run: ${what.slice(0, 160)}`); process.kill(process.pid, "SIGKILL") }
    }
    return also
  }
}

if (process.env.T27_KILL_AFTER_END === "1") {
  // (the end of a function call's run is saved, and the runner dies right after that transaction's commit lands: its
  // caller hears the end, and the call's `Run`, not yet answered, is delivered again to the runner that takes its
  // shard, `run-after-end.ts`, ticket 477)
  let saved: string | undefined
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { statement?: (c: { kind: string; sql: string; params: ReadonlyArray<unknown> }) => void | (() => void) }
  const before = hooks.statement
  hooks.statement = (c) => {
    const also = before?.(c)
    if (c.kind !== "exec" && /^\s*insert\b[^(]*\binto\b/i.test(c.sql) && /_messages/.test(c.sql)
      && c.params.some((p) => typeof p === "string" && /#r\d+#\d+"/.test(p) && p.includes(String.raw`\"t\":\"end\"`))) {
      // (and the run whose end it is, its result: `(run <runner>:<id>)`)
      const end = c.params.find((p) => typeof p === "string" && p.includes(String.raw`\"t\":\"end\"`)) as string
      const ran = /(r\d+:[0-9a-f]{8})(?![:0-9a-f])/.exec(end)?.[1]
      saved = `${String(c.params.find((p) => typeof p === "string" && p.includes("#r")))}${ran === undefined ? "" : ` (run ${ran})`}`
    }
    if (c.kind === "exec" && saved !== undefined && /^\s*commit\b/i.test(c.sql)) {
      const what = saved
      return () => { also?.(); console.log(`killed after saving a run's end: ${what.slice(0, 240)}`); process.kill(process.pid, "SIGKILL") }
    }
    return also
  }
}

if (process.env.T27_REFUSE_ENDED === "1") refuseEnded()
if (process.env.T27_LOG_KEYED === "1") {
  // (how each claim of a call one per key's key is answered, logged as it is: `run-after-end-keyed.ts`, ticket 500)
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { fnKeyed?: (entity: string, how: string) => void }
  const before = hooks.fnKeyed
  hooks.fnKeyed = (entity, how) => { before?.(entity, how); console.log(`keyed ${how} ${entity}`) }
}

const [sqlite, port] = process.argv.slice(2)
// (its read loops' reads, accounted beside the file for the gates' probe: gates.ts, accountLoops)
accountLoops(sqlite!)
// (with `T27_ANSWERS=1`, ticket 27's test: each write naming a run's element, as it is answered, `ticket27-answers.ts`)
if (process.env.T27_ANSWERS === "1") logAnswers(sqlite!, process.env.T27_NAME ?? "r0")
runChild(process.env.T27_NAME ?? `on ${port}`, { sqlite: sqlite!, port: port! }, Layer.launch((process.env.T27_APP === "t28"
  ? ShemCluster.host({ actors: [sender], functions: recv, sqlite: sqlite!, runner: { port: Number(port) } })
  : ShemCluster.host({ actors: [fwd], functions: stream, sqlite: sqlite!, runner: { port: Number(port) } })) as never) as Effect.Effect<never>)
console.log(`runner ${process.env.T27_NAME} on ${port}`)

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
 * With `T27_KILL_BEFORE_END=1` it refuses to save a function call's run's end, and kills itself 1.5 s after the first
 * refusal: the run's fiber has ended, and its end is never saved (`audit4-end-kill.ts`).
 */
import { StatementSync } from "node:sqlite"
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { accountLoops } from "./gates.js"
import { logAnswers } from "./ticket27-answers.js"
import { fwd, stream } from "./ticket27-app.js"
import { recv, sender } from "./ticket28-app.js"
import { runChild } from "./child-runner.js"

if (process.env.T27_KILL_AT_END === "1") {
  // (the runner's SQL client, `sqliteClient`, runs its statements through `node:sqlite`: a message is inserted into the cluster's
  // messages table with its payload, the envelope's JSON, as one parameter)
  const runEnd = (sql: string, params: ReadonlyArray<unknown>) => /^\s*insert\b[^(]*\binto\b/i.test(sql) && /_messages/.test(sql)
    && params.some((p) => typeof p === "string" && /#r\d+#\d+"/.test(p) && p.includes(String.raw`\"t\":\"end\"`))
  const proto = StatementSync.prototype as unknown as Record<"run" | "all" | "get", (...params: Array<unknown>) => unknown>
  for (const method of ["run", "all", "get"] as const) {
    const original = proto[method]!
    proto[method] = function (this: StatementSync, ...params: Array<unknown>) {
      if (runEnd(this.sourceSQL, params)) {
        console.log(`killed at a run's end: ${String(params.find((p) => typeof p === "string" && p.includes("#r"))).slice(0, 300)}`)
        process.kill(process.pid, "SIGKILL")
      }
      return original.apply(this, params)
    }
  }
}

if (process.env.T27_KILL_BEFORE_END === "1") {
  // (the end of a function call's run is refused by the message storage (its insert fails, as a storage refusing it
  // would), so its send is tried again and again, and the runner dies 1.5 s after the first refusal: long after the run's
  // fiber ended and what that lets go was answered, with the end never saved: `audit4-end-kill.ts`)
  const runEnd = (sql: string, params: ReadonlyArray<unknown>) => /^\s*insert\b[^(]*\binto\b/i.test(sql) && /_messages/.test(sql)
    && params.some((p) => typeof p === "string" && /#r\d+#\d+"/.test(p) && p.includes(String.raw`\"t\":\"end\"`))
  let dying = false
  const proto = StatementSync.prototype as unknown as Record<"run" | "all" | "get", (...params: Array<unknown>) => unknown>
  for (const method of ["run", "all", "get"] as const) {
    const original = proto[method]!
    proto[method] = function (this: StatementSync, ...params: Array<unknown>) {
      if (runEnd(this.sourceSQL, params)) {
        if (!dying) {
          dying = true
          console.log(`refusing a run's end, and dying in 1.5 s: ${String(params.find((p) => typeof p === "string" && p.includes("#r"))).slice(0, 200)}`)
          setTimeout(() => process.kill(process.pid, "SIGKILL"), 1500)
        }
        throw new Error("refused (audit 4's test)")
      }
      return original.apply(this, params)
    }
  }
}

if (process.env.T27_KILL_AFTER_REPLY === "1") {
  // (an actor's end to its caller from Effect code is a `Complete` to the call's record, `ShemCall`: its insert fails
  // here, as a storage refusing it would, so its send is tried again and again, and the runner dies 1.5 s after the
  // first: long after the actor's turn was saved and the message that made it was answered, with the end still unsent)
  const callEnd = (sql: string, params: ReadonlyArray<unknown>) => /^\s*insert\b[^(]*\binto\b/i.test(sql) && /_messages/.test(sql)
    && params.some((p) => p === "ShemCall") && params.some((p) => typeof p === "string" && p.includes(String.raw`\"t\":\"end\"`))
  let dying = false
  const proto = StatementSync.prototype as unknown as Record<"run" | "all" | "get", (...params: Array<unknown>) => unknown>
  for (const method of ["run", "all", "get"] as const) {
    const original = proto[method]!
    proto[method] = function (this: StatementSync, ...params: Array<unknown>) {
      if (callEnd(this.sourceSQL, params)) {
        if (!dying) {
          dying = true
          console.log(`failing a call's end, and dying in 1.5 s: ${String(params.find((p) => typeof p === "string" && p.includes(String.raw`\"t\":\"end\"`))).slice(0, 200)}`)
          setTimeout(() => process.kill(process.pid, "SIGKILL"), 1500)
        }
        throw new Error("refused (ticket 27's test)")
      }
      return original.apply(this, params)
    }
  }
}

if (process.env.T27_KILL_AFTER_LOST === "1") {
  // (a receiver that hears a later run of a call saves its turn, the interruption it heard, with the stop of that later
  // run in its outbox, and then hands the stop over. The runner dies right after the save, the stop not handed over: the
  // runner that holds the actor next must send it, and the caller still hears one run or interruption.)
  const proto = StatementSync.prototype as unknown as Record<"run" | "all" | "get", (...params: Array<unknown>) => unknown>
  for (const method of ["run", "all", "get"] as const) {
    const original = proto[method]!
    proto[method] = function (this: StatementSync, ...params: Array<unknown>) {
      const result = original.apply(this, params)
      if (/shem_actors/.test(this.sourceSQL) && /^\s*insert\b/i.test(this.sourceSQL) && params.some((p) => typeof p === "string" && /"t":"end","handle":"[^"]*","toCaller":false/.test(p))) {
        console.log(`killed after saving a turn that stops a later run: ${String(params[0]).slice(0, 160)}`)
        process.kill(process.pid, "SIGKILL")
      }
      return result
    }
  }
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

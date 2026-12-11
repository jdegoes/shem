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
 * With `T27_KILL_AT_MARK=1` it kills itself between a receiver's two writes on hearing a later run of a call: its run
 * mark's removal and the save of the interruption it heard (`ticket31.ts`).
 */
import { StatementSync } from "node:sqlite"
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { fwd, stream } from "./ticket27-app.js"
import { recv, sender } from "./ticket28-app.js"

if (process.env.T27_KILL_AT_END === "1") {
  // (`@effect/sql-sqlite-node` runs its statements through `node:sqlite`: a message is inserted into the cluster's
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

if (process.env.T27_KILL_AT_MARK === "1") {
  // (a receiver that hears a later run of a call writes two things in one go: its run mark goes, and its turn (or its
  // record's head) is saved with the interruption it heard instead. The runner dies between the two, whichever comes
  // first: at the second of the pair within one task.)
  let last: "mark" | "interruption" | undefined
  let clearing = false
  const kindOf = (sql: string, params: ReadonlyArray<unknown>): "mark" | "interruption" | "other" | undefined => {
    if (!/shem_actors/.test(sql) || !/^\s*(insert|delete)\b/i.test(sql)) return undefined
    const id = params[0]
    if (/^\s*delete\b/i.test(sql)) return typeof id === "string" && id.startsWith("~run/") ? "mark" : "other"
    if (typeof id === "string" && id.startsWith("~run/")) return "other"
    return params.some((p) => typeof p === "string" && p.includes(`"_tag":"Interrupt"`)) ? "interruption" : "other"
  }
  const proto = StatementSync.prototype as unknown as Record<"run" | "all" | "get", (...params: Array<unknown>) => unknown>
  for (const method of ["run", "all", "get"] as const) {
    const original = proto[method]!
    proto[method] = function (this: StatementSync, ...params: Array<unknown>) {
      const kind = kindOf(this.sourceSQL, params)
      if (kind !== undefined) {
        if ((kind === "mark" && last === "interruption") || (kind === "interruption" && last === "mark")) {
          console.log(`killed between a run's mark and the interruption it heard (${kind} second): ${String(params[0]).slice(0, 160)}`)
          process.kill(process.pid, "SIGKILL")
        }
        last = kind === "other" ? undefined : kind
        if (!clearing) { clearing = true; setImmediate(() => { last = undefined; clearing = false }) }
      }
      return original.apply(this, params)
    }
  }
}

const [sqlite, port] = process.argv.slice(2)
Effect.runFork(Layer.launch((process.env.T27_APP === "t28"
  ? ShemCluster.host({ actors: [sender], functions: recv, sqlite: sqlite!, runner: { port: Number(port) } })
  : ShemCluster.host({ actors: [fwd], functions: stream, sqlite: sqlite!, runner: { port: Number(port) } })) as never) as Effect.Effect<never>)
console.log(`runner ${process.env.T27_NAME} on ${port}`)

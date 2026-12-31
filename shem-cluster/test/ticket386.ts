/**
 * Ticket 386: a call from Effect code whose start its caller had not heard, past its first-call bound. Its record was
 * opened (the call started), but no poll answer has told the caller so, so its polls went out unbounded, each waiting
 * for its give-up (`POLL_GIVE_UP`, 15 s). At the first-call bound (`startBoundOf`, 37 s by default) the fence that
 * would have kept it from opening is refused (the record is there), and the call counts as started: the mid-call bound,
 * counted from its first poll's send, holds from then. The loss was answered only when the poll then in flight gave
 * up; now when the bound passes, at once if it has.
 *
 * The caller's polls are held for ever (the test hook `holdPoll`), so the caller never hears the start, whatever the
 * timing: without the fix the call never ends; with it, it ends by the bounds alone.
 *
 * - T386-1: one runner, holding every shard, opens `sbrun.hang` (which never answers); with the mid-call bound (6 s)
 *   long past at the first-call bound, the call ends at the fence's refusal, `Unavailable` (`Unconfirmed`, `ran:
 *   true`, its detail naming the mid-call bound), not before the first-call bound.
 * - T386-2: the same with a mid-call bound longer than the first-call bound (45 s): refused at the first-call bound, the
 *   call ends when the mid-call bound passes, not before it, `Unconfirmed` again.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Fiber, Layer, Scope } from "effect"
import { Actor } from "shem"
import { unavailableIn } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { Run, run } from "./start-bound-app.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-ticket386-"))
const base = await portBlock(2)
const bound = ShemCluster.startBoundOf(undefined)
// (every poll of an external call held while `holding`: the caller never hears its call's start)
let holding = false
let held = 0
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  holdPoll: (_handle: string) => { if (!holding) return undefined; held++; return Effect.never }
}

let failed = false
const check = (name: string, body: Effect.Effect<string, unknown, any>, limit: number) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(body as Effect.Effect<string, unknown, Scope.Scope>, limit)))
  holding = false
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
/** Whether the call record of a `sbrun.hang` call is in `file` (`~call/<handle>`): it was opened. */
const opened = (file: string): boolean => {
  const db = new DatabaseSync(file)
  try {
    db.exec("pragma busy_timeout = 5000")
    return (db.prepare("select id, snapshot from shem_actors where id like '~call/%'").all() as Array<{ id: string; snapshot: string }>)
      .some((r) => !r.id.slice(6).includes("/") && !(JSON.parse(r.snapshot) as { closed?: boolean }).closed)
  } catch { return false } finally { db.close() }
}

/** A runner on `file` and `port`, holding every shard, its mid-call bound `mid`; then `sbrun.hang` called with every
 *  poll held: how long it took, its exit, and whether its record was opened. */
const hung = (file: string, port: number, mid: `${number} seconds`) => Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.host({ actors: [run], sqlite: file, runner: { port }, midCallBound: mid }) as never)
  yield* shardsShared(file, [`localhost:${port}`])
  holding = true
  const began = Date.now()
  const call = yield* Effect.forkScoped(Effect.exit(Effect.provide(Actor.client(Run)({ k: "h" }).hang({}), ctx as never) as unknown as Effect.Effect<string, unknown>))
  // (the control: the record opens, so the call started, while every poll of it is held)
  for (let i = 0; i < 300 && !opened(file); i++) yield* Effect.sleep("100 millis")
  assert.ok(opened(file), "the control: the call's record never opened")
  assert.ok(held > 0, "the control: no poll was held")
  // (a deadline well past both bounds, so the failure names what it waited on, never a bare timeout)
  const deadline = Math.max(bound, Number(mid.split(" ")[0]) * 1000) + 30_000
  const ended = yield* Effect.timeoutOption(Fiber.join(call), deadline)
  assert.ok(ended._tag === "Some", `the call had not ended ${Math.round((Date.now() - began) / 1000)} s after it began, its start never heard by its caller (${held} polls held), past its first-call bound (${bound} ms) and its mid-call bound (${mid})`)
  const exit = ended.value
  return { took: Date.now() - began, exit }
})
const unconfirmed = (exit: Exit.Exit<string, unknown>, mid: number) => {
  const u = unavailableIn(exit)
  assert.ok(u !== undefined, `the call ended ${Exit.isSuccess(exit) ? `with ${exit.value}` : Cause.pretty(exit.cause).split("\n")[0]}, not Unavailable`)
  assert.equal(u.reason._tag, "Unconfirmed", `its reason: ${JSON.stringify(u.reason)}`)
  assert.equal(u.ran, true)
  assert.match(u.why, new RegExp(`its mid-call bound \\(${mid} s\\)`), `its detail: ${u.why}`)
}

await Effect.runPromise(Effect.gen(function* () {
  yield* check("T386-1 a call whose start its caller never heard ends at the first-call bound's refused fence, its mid-call bound past", Effect.gen(function* () {
    const { took, exit } = yield* hung(join(dir, "t1.db"), base, "6 seconds")
    unconfirmed(exit, 6)
    assert.ok(took >= bound - 1000, `it ended after ${took} ms, before the first-call bound (${bound} ms)`)
    return `Unconfirmed after ${took} ms, the first-call bound ${bound} ms`
  }), bound + 60_000)
  yield* check("T386-2 refused at the first-call bound, a call whose start its caller never heard ends when its longer mid-call bound passes", Effect.gen(function* () {
    const { took, exit } = yield* hung(join(dir, "t2.db"), base + 1, "45 seconds")
    unconfirmed(exit, 45)
    assert.ok(took >= 45_000 - 1000, `it ended after ${took} ms, before its mid-call bound (45 s)`)
    return `Unconfirmed after ${took} ms, the mid-call bound 45000 ms`
  }), 45_000 + 60_000)
}) as Effect.Effect<void>)

process.exit(failed ? 1 : 0)

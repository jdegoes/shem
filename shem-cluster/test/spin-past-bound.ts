/**
 * Ticket 392's law on Effect Cluster: a turn that runs without awaiting for longer than its provider's mid-call bound
 * is taken as gone, and its caller hears `Unavailable` naming the bound. A runner process runs its actors' turns on its
 * one event loop, so a turn that never awaits keeps its runner from answering anything, a caller's polls included: to
 * its caller the runner is gone; a call whose turns each await within the bound answers however long it runs.
 *
 * Each check: on a file of its own, a child runner (`start-bound-runner.ts`) holds every shard and this process's
 * runner none (so the call cannot move here), the caller's mid-call bound set to BOUND.
 *
 * - SPB1: `sbrun.steps`, one call of turns (the first FIRST, the rest STEP, each ended by the clock, each after the
 *   first begun by a timer's answer) for CALL in all, four bounds: it answers, never `Unavailable`. Its result is its
 *   longest turn as it measured it, which past the bound fails by name as the check's own overrun. A known fault,
 *   ticket 384 (the turns back to back are taken as gone): while 384 is open, a failure in its exact words (KNOWN_384)
 *   prints `not ok - ... # TODO known: ticket 384`, which the runner counts and does not fail; any other failure
 *   fails, and a pass says the mark is to be removed, so 384's fix flips it.
 * - SPB2: `sbrun.spinTo`, one turn that never awaits, ended by the clock SPIN (a bound past GONE_BY) after its start, so
 *   no load stretches or shortens it (a spin sized by calibrated rounds ran 14.6 s of 70 s under the suite's load,
 *   s392b): the caller hears `Unavailable` (`Unconfirmed`, `ran: true`), its detail naming the mid-call bound set, by
 *   GONE_BY of the turn's start (below), before the turn's end, never a hang.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cause, Effect, Exit, Layer, Scope } from "effect"
import { Actor } from "shem"
import { unavailableIn } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { Run, run } from "./start-bound-app.js"

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-spin-past-bound-"))
const base = await portBlock(4)
const children: Array<ChildProcess> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })
const here = dirname(fileURLToPath(import.meta.url))

/** The polls' longest wait for news (src/shem-cluster.ts's POLL_WAIT), and the caller's mid-call bound (ms): past
 *  POLL_WAIT, as a poll of a live call with no news waits that long (a bound under it takes a quiet live call for
 *  lost), and short of the default (`midCallBoundOf(undefined)`, 47 s) to keep the check short. */
const POLL_WAIT = 10_000, BOUND = POLL_WAIT + 5_000
/** The latest its caller hears the loss, the later of two ways (SLACK: the caller's own poll and timer lag): its
 *  start heard, a poll in flight when the turn began answers nothing, and the bound counts from its send, so by
 *  POLL_WAIT + BOUND; its start not heard (the turn begun before a poll said the record open), the first-call bound
 *  (`startBoundOf(undefined)`) holds first, its fence then refused (the record is there), and the bound counts from
 *  its first poll's send, sent then, so by the first-call bound plus BOUND (ticket 386; before it, the poll then in
 *  flight ended only at its give-up, seen 42.2 s in). The turn outlasts it, so the loss is heard before its end. */
const SLACK = 3_000
const GONE_BY = Math.max(POLL_WAIT + BOUND, ShemCluster.startBoundOf(undefined) + BOUND) + SLACK
const SPIN = GONE_BY + BOUND
/** SPB1's turns: the first and the rest, each well under the bound, and the call, four bounds. */
const FIRST = BOUND / 2, STEP = BOUND / 3, CALL = 4 * BOUND
/** Ticket 384's words, exactly: the call of turns ended `Unavailable` at the mid-call bound set, its runner live. */
const KNOWN_384 = new RegExp(`^AssertionError: the call ended sbrun: Unavailable: the actor sbrun \\(no runner answered the call for \\d+ s, its mid-call bound \\(${BOUND / 1000} s\\): no runner holds its shard: `)

const check = (name: string, body: Effect.Effect<string, unknown, any>, limit: number, known?: { readonly ticket: number; readonly words: RegExp }) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body as Effect.Effect<string, unknown, never>, limit))
  if (Exit.isSuccess(exit)) { console.log(`ok - ${name} (${exit.value})${known ? ` # TODO known: ticket ${known.ticket}, not met in this run (once fixed, remove the mark)` : ""}`); return }
  const text = Cause.pretty(exit.cause).split("\n")
  if (known !== undefined && known.words.test(text[0]!)) { console.log(`not ok - ${name} # TODO known: ticket ${known.ticket}\n  ${text.slice(0, 4).join("\n  ")}`); return }
  failed = true
  console.log(`not ok - ${name}\n  ${text.slice(0, 16).join("\n  ")}`)
})
const child = (file: string, port: number): ChildProcess => {
  const proc = spawn(process.execPath, [join(here, "start-bound-runner.js"), file, String(port)], { stdio: ["ignore", openSync(join(dir, `runner-${port}.log`), "a"), openSync(join(dir, `runner-${port}.log`), "a")] })
  children.push(proc)
  return proc
}
/** A caller runner holding no shard and a child holding them all, on `file`. */
const pair = (file: string, at: number) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const caller = yield* Layer.buildWithScope(ShemCluster.host({ actors: [run], sqlite: file, runner: { port: at }, sharding: { assignedShardGroups: [] }, midCallBound: `${BOUND / 1000} seconds` }) as never, scope)
  child(file, at + 1)
  yield* shardsShared(file, [`localhost:${at + 1}`])
  return { scope, call: <A>(e: Effect.Effect<A, unknown, unknown>) => Effect.exit(Effect.provide(e, caller as never) as Effect.Effect<A, unknown>) }
})
const shown = (x: Exit.Exit<unknown, unknown>) => Exit.isSuccess(x) ? `with ${String(x.value)}` : Cause.pretty(x.cause).split("\n")[0]

const body = Effect.gen(function* () {
  yield* check(`SPB1 a call of turns each awaiting within the mid-call bound (${BOUND} ms), ${CALL} ms in all, answers, never Unavailable`, Effect.gen(function* () {
    const { scope, call } = yield* pair(join(dir, "spb1.db"), base)
    const start = Date.now()
    const x = yield* call(Actor.client(Run)({ k: "spb1" }).steps({ start, first: FIRST, step: STEP, steps: 1 + Math.ceil((CALL - FIRST) / STEP) }))
    const took = Date.now() - start
    yield* Scope.close(scope, Exit.void)
    assert.ok(Exit.isSuccess(x), `the call ended ${shown(x)} after ${took} ms, not with its result`)
    const longest = x.value as number
    assert.ok(longest < BOUND, `the check's own turn ran ${longest} ms, past the mid-call bound (${BOUND} ms): its overrun, not the provider's fault`)
    assert.ok(took >= CALL, `the call took ${took} ms, not its ${CALL} ms: the premise`)
    return `answered after ${took} ms, its longest turn ${longest} ms`
  }), CALL + 60_000, { ticket: 384, words: KNOWN_384 })

  yield* check(`SPB2 a turn that never awaits, past the mid-call bound (${BOUND} ms), is taken as gone: Unavailable Unconfirmed ran naming the bound, by ${GONE_BY} ms of its start, never a hang`, Effect.gen(function* () {
    const { scope, call } = yield* pair(join(dir, "spb2.db"), base + 2)
    const c = Actor.client(Run)({ k: "spb2" })
    // (the actor made and its first call answered first, so neither's cost falls in the turn)
    const warm = yield* call(c.spin({ rounds: 1 }))
    assert.ok(Exit.isSuccess(warm), `the first spin ended ${shown(warm)}`)
    const start = Date.now()
    const x = yield* call(c.spinTo({ until: start + SPIN }))
    const ended = Date.now() - start
    yield* Scope.close(scope, Exit.void)
    const u = unavailableIn(x)
    assert.ok(u !== undefined, `the turn's call ended ${shown(x)} ${ended} ms in, not Unavailable`)
    assert.equal(u.reason._tag, "Unconfirmed", `its reason: ${JSON.stringify(u.reason)}`)
    assert.equal(u.ran, true, "ran: the call had started")
    assert.ok(String((u.reason as { detail?: string }).detail).includes(`mid-call bound (${BOUND / 1000} s)`), `its detail: ${JSON.stringify(u.reason)}`)
    assert.ok(ended <= GONE_BY, `the loss was heard ${ended} ms into the turn, past ${GONE_BY} ms: the bound not kept`)
    return `Unavailable Unconfirmed, ran, ${ended} ms into a turn of ${SPIN} ms by the clock`
  }), SPIN + 60_000)
})

await Effect.runPromise(body as Effect.Effect<void>)
process.exit(failed ? 1 : 0)

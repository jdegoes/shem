/**
 * The mid-call bound on Effect Cluster (`midCallBoundOf`, `RunnerOptions.midCallBound`): a call from Effect code that
 * has started, and then cannot reach its runner (killed, no runner holding its shard), ends at its bound: its caller
 * hears interruption if it had elements of the call, or `Unavailable` (`Unconfirmed`, `ran: true`, decision 596) if it had none, as on
 * Cloudflare (`code/shem-cloudflare/test/stream-bounds.mjs` SB-CF7, `reconnect-bounds.mjs`). Before, it waited for ever.
 *
 * - MCB1: on a file of its own, a child runner (`ticket27-runner.ts`) holds every shard and this process's runner
 *   none; a call of `t27fwd.relay` (an actor streaming a function's elements, 3 s apart) hears an element, then the
 *   child is killed (SIGKILL) and no runner comes back. The call ends interrupted, no sooner than the bound (the default,
 *   `midCallBoundOf(undefined)`) after its last element: the bound counts from the send of the first poll that went
 *   unanswered, made after that element came. How long past the bound it ended is said.
 * - MCB2: the same with a call that never answers (`sbrun.hang`, on `start-bound-runner.ts`) and a bound set on the
 *   caller's runner (`midCallBound: "6 seconds"`): once its record is opened (the call started) and a call of `go`
 *   made after it has had its answer through the same runners (so the caller has heard the start, which a poll
 *   waiting on the call answers at once), the child is killed, and the call ends `Unavailable` (`Unconfirmed`,
 *   `ran: true`), its detail naming the bound set, after the kill and before the first-call bound would have
 *   ended it (`startBoundOf(undefined)`, 37 s): the mid-call bound ended it.
 * - MCB3: a `midCallBound` that is not a duration greater than zero and at most 15 minutes is refused, naming it.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { openSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cause, Effect, Exit, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor } from "shem"
import { unavailableIn } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { Run, run } from "./start-bound-app.js"
import { Fwd, fwd, stream } from "./ticket27-app.js"
import { endOf } from "./gates.js"

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-mid-call-bound-"))
const base = await portBlock(4)
const children: Array<ChildProcess> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })
const here = dirname(fileURLToPath(import.meta.url))
const mid = ShemCluster.midCallBoundOf(undefined)

const check = (name: string, body: Effect.Effect<string, unknown, any>, limit: number) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body as Effect.Effect<string, unknown, never>, limit))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
/** A child runner on `file`: its script, its port, its log. */
const child = (script: string, file: string, port: number, env: Record<string, string> = {}): ChildProcess => {
  const log = join(dir, `${script}-${port}.log`)
  const proc = spawn(process.execPath, [join(here, script), file, String(port)], { env: { ...process.env, ...env }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  children.push(proc)
  return proc
}
const killed = (proc: ChildProcess) => Effect.promise(() => new Promise<void>((r) => { proc.kill("SIGKILL"); if (proc.exitCode !== null || proc.signalCode !== null) r(); else proc.once("exit", () => r()) }))
/** Whether `file` holds a call record that is opened (not a tombstone). */
const opened = (file: string): boolean => {
  const db = new DatabaseSync(file)
  try {
    db.exec("pragma busy_timeout = 5000")
    const rows = db.prepare("select id, snapshot from shem_actors where id like '~call/%'").all() as Array<{ id: string; snapshot: string }>
    return rows.some((r) => !r.id.slice(6).includes("/") && !(JSON.parse(r.snapshot) as { closed?: boolean }).closed)
  } catch { return false } finally { db.close() }
}

const body = Effect.gen(function* () {
  yield* check("MCB1 a call that has had elements, its runner then gone with no runner holding its shard, hears interruption at its mid-call bound, not before", Effect.gen(function* () {
    const file = join(dir, "mcb1.db")
    const scope = yield* Scope.make()
    const caller = yield* Layer.buildWithScope(ShemCluster.host({ actors: [fwd], functions: stream, sqlite: file, runner: { port: base }, sharding: { assignedShardGroups: [] } }) as never, scope)
    const proc = child("ticket27-runner.js", file, base + 1, { T27_NAME: "r1", T27_GAP: "3000" })
    yield* shardsShared(file, [`localhost:${base + 1}`])
    const elements: Array<string> = []
    let end: string | undefined, endedAt = 0, lastAt = 0
    Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(Ch.runForEach(Actor.client(Fwd)({ k: "mcb1" }).relay({ call: "mcb1" }) as never, (e: string) => Effect.sync(() => { elements.push(e); lastAt = Date.now() }))),
      (x) => Effect.sync(() => { end = Exit.isFailure(x) && unavailableIn(x) !== undefined ? `Unavailable ${unavailableIn(x)!.reason._tag}` : endOf(x); endedAt = Date.now() })), caller as never) as Effect.Effect<void>)
    const heard = (): number => elements.length
    const ended = (): string | undefined => end
    for (let i = 0; i < 300 && heard() === 0 && ended() === undefined; i++) yield* Effect.sleep(100)
    assert.ok(heard() > 0, `the control: the call had no element in 30 s (it ended ${ended()})`)
    yield* killed(proc)
    const killedAt = Date.now()
    while (ended() === undefined) yield* Effect.sleep(100)
    const last = ended()!
    yield* Scope.close(scope, Exit.void)
    assert.equal(last, "interrupted", `the call ended ${last} after ${heard()} element(s)`)
    // (Node's timers fire up to 1 ms early, by their rounding)
    assert.ok(endedAt - lastAt >= mid - 1, `it ended ${endedAt - lastAt} ms after its last element, before its mid-call bound of ${mid} ms`)
    return `${heard()} element(s), the child killed ${Math.round((killedAt - lastAt) / 1000)} s after the last; interrupted ${endedAt - lastAt} ms after it, ${endedAt - lastAt - mid} ms past the bound of ${mid} ms`
  }), mid + 90_000)

  yield* check("MCB2 a started call with no element, its runner then gone with no runner holding its shard, hears Unavailable Unconfirmed ran at the mid-call bound its runner set", Effect.gen(function* () {
    const file = join(dir, "mcb2.db")
    const scope = yield* Scope.make()
    const caller = yield* Layer.buildWithScope(ShemCluster.host({ actors: [run], sqlite: file, runner: { port: base + 2 }, sharding: { assignedShardGroups: [] }, midCallBound: "6 seconds" }) as never, scope)
    const proc = child("start-bound-runner.js", file, base + 3)
    yield* shardsShared(file, [`localhost:${base + 3}`])
    let exit: Exit.Exit<unknown, unknown> | undefined, endedAt = 0
    Effect.runFork(Effect.flatMap(Effect.exit(Effect.provide(Actor.client(Run)({ k: "mcb2" }).hang({}), caller as never) as unknown as Effect.Effect<unknown, unknown>),
      (x) => Effect.sync(() => { exit = x; endedAt = Date.now() })))
    const done = (): Exit.Exit<unknown, unknown> | undefined => exit
    for (let i = 0; i < 300 && !opened(file) && done() === undefined; i++) yield* Effect.sleep(100)
    assert.ok(opened(file), `the control: the call's record was not opened in 30 s (it ended ${done() === undefined ? "not" : Exit.isSuccess(done()!) ? "well" : Cause.pretty((done() as Exit.Failure<unknown, unknown>).cause).split("\n")[0]})`)
    // (the lag through the runners, measured: a call made now and answered has gone the way the start's news went)
    const probed = Date.now()
    assert.equal(yield* Effect.provide(Actor.client(Run)({ k: "mcb2-probe" }).go({ tag: "probe" }), caller as never) as unknown as Effect.Effect<string>, "probe")
    const lag = Date.now() - probed
    yield* killed(proc)
    const killedAt = Date.now()
    while (done() === undefined) yield* Effect.sleep(100)
    const x = done()!
    yield* Scope.close(scope, Exit.void)
    const u = unavailableIn(x)
    assert.ok(u !== undefined, `the call ended ${Exit.isSuccess(x) ? `with ${String(x.value)}` : Cause.pretty(x.cause).split("\n")[0]}, not Unavailable`)
    assert.equal(u.reason._tag, "Unconfirmed", `its reason: ${JSON.stringify(u.reason)}`)
    assert.equal(u.ran, true, "ran: the call had started")
    assert.ok(String((u.reason as { detail?: string }).detail).includes("mid-call bound (6 s)"), `its detail: ${JSON.stringify(u.reason)}`)
    assert.ok(endedAt >= killedAt, "it ended before its runner was killed")
    const first = ShemCluster.startBoundOf(undefined)
    assert.ok(endedAt - killedAt < first, `it ended ${endedAt - killedAt} ms after the kill, not before the first-call bound of ${first} ms`)
    return `Unavailable Unconfirmed, ran, ${endedAt - killedAt} ms after the kill, the probe's lag ${lag} ms`
  }), 90_000)

  yield* check("MCB3 a midCallBound that is not a duration greater than zero and at most 15 minutes is refused, naming it", Effect.sync(() => {
    for (const v of [0, -1, "soon", Number.NaN, "16 minutes"]) assert.throws(() => ShemCluster.host({ actors: [run], sqlite: join(dir, "mcb3.db"), runner: { port: base }, midCallBound: v as never }), (e: Error) => e.message.includes("midCallBound") && e.message.includes("at most 15 minutes"), `midCallBound ${String(v)} was taken`)
    return "0, -1, \"soon\", NaN and 16 minutes refused"
  }), 10_000)
})

await Effect.runPromise(body as Effect.Effect<void>)
process.exit(failed ? 1 : 0)

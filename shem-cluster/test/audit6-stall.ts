/**
 * The sixth audit's Cluster finding, on a real cluster: a caller from Effect code whose call ended while its process
 * was stalled (here SIGSTOP; a long GC pause, blocking work or a laptop's sleep alike) past its lease's time to live.
 * The call's record took the caller as gone and fenced the call (decision 414), collecting the record at once though
 * the call had ended: the caller, resumed, heard interruption of an invocation that had completed, the
 * retry-runs-it-twice hazard the fence is there to prevent. On memory and SQLite such a caller hears the end. Now an
 * ended call's record is not interrupted and is kept for a hold (15 minutes; shortened here through the provider's
 * test hook) after the fence, so a resumed caller hears the end; a caller that never resumes leaves the record
 * collected once the hold is over.
 *
 * A real cluster on one SQLite file: this process's runner holds every shard (the actor, the function call and the
 * call's record), and a caller process (`audit6-caller.ts`), a runner holding none, calls `a6work.go`, which calls the
 * function `a6gate`, answering only once this test opens its gate. Each case, by handshakes:
 *
 * 1. the call's record and the caller's lease are saved, and the function runs;
 * 2. the caller is held from polling (`audit6-caller.ts`: it sends no poll while the hold file exists, and says how
 *    many it sent before), every poll it sent has been answered at the record (its runner counts them, `testing.polls`,
 *    and answers each within 500 ms, `testing.pollWait`, rather than 10 s, which is as long as the lease lives), and the
 *    caller is stopped (SIGSTOP), outside the file's write lock (probed, `stop-outside-lock.ts`; ticket 159): no poll can
 *    carry the end to it, by numbers, not a sample (ticket 185: a count of waiting polls read zero while a poll sent
 *    before the stop was still on its way, and that poll carried the end);
 * 3. the gate is opened: the call ends, its end in the record;
 * 4. the record takes the caller as gone (its lease removed) and fences the call (the record marked `fenced`, or, on
 *    the code before, collected).
 *
 * Then: (resumed) the caller hears the end, `done:a`, not interruption, the function ran once, and the record and lease
 * are collected once it has; (killed instead) the record is kept, its end in it, until the hold is over, then
 * collected, and no lease is left. Prints `ok - <name>` or `not ok - <name>` per case; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { gate, gates, log as ran, work } from "./audit6-app.js"
import { portBlock } from "./ports.js"
import { stopOutsideWriteLock } from "./stop-outside-lock.js"
import { tempDir } from "./temp.js"

/** The hold of the killed case (the provider's own is 15 minutes). */
const HOLD = 4_000
/** How long a poll waits for news at the record here (the provider's own is 10 s). */
const POLL_WAIT = 500
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-audit6-stall-"))
const sqlite = join(dir, "a6.db")
const base = await portBlock(20)
const children: Array<ChildProcess> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })
const logOf = (tag: string) => join(dir, `caller-${tag}.log`)
const holdOf = (tag: string) => join(dir, `hold-${tag}`)
const text = (tag: string) => { try { return readFileSync(logOf(tag), "utf8") } catch { return "" } }

/** The store's keys that start with `prefix` (call records: their heads only). */
const keys = (prefix: string): Array<string> => {
  const db = new DatabaseSync(sqlite, { readOnly: true })
  try {
    db.exec("pragma busy_timeout = 5000")
    return (db.prepare("select id from shem_actors where id like ?").all(`${prefix}%`) as Array<{ id: string }>).map((r) => r.id)
      .filter((k) => !(k.startsWith("~call/") && k.slice("~call/".length).includes("/")))
  } catch { return [] } finally { db.close() }
}
type Head = { readonly end?: unknown; readonly closed?: true; readonly fenced?: number }
/** A call's record (its head), if kept. */
const headOf = (key: string): Head | undefined => {
  const db = new DatabaseSync(sqlite, { readOnly: true })
  try {
    db.exec("pragma busy_timeout = 5000")
    const row = db.prepare("select snapshot from shem_actors where id = ?").get(key) as { snapshot?: string } | undefined
    return row?.snapshot === undefined ? undefined : JSON.parse(row.snapshot) as Head
  } catch { return undefined } finally { db.close() }
}
type Testing = { hold: number; pollWait: number; polls?: Map<string, { waiting: number; answered: number; ended: number }> }

/** Waits, a poll at a time, for `ok` (up to `limit` ms): true once it holds. */
const until = (ok: () => boolean, limit: number) => Effect.gen(function* () {
  const by = Date.now() + limit
  while (!ok() && Date.now() < by) yield* Effect.sleep(50)
  return ok()
})

/** Steps 1 to 4 for a caller of `tag`: returns the record's key and the caller, stopped, its call ended and fenced. */
const stalledAfterItsEnd = (testing: Testing, tag: string) => Effect.gen(function* () {
  const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "audit6-caller.js"), sqlite, String(base + children.length + 1)], { env: { ...process.env, A6_TAG: tag, A6_HOLD: holdOf(tag) }, stdio: ["ignore", openSync(logOf(tag), "a"), openSync(logOf(tag), "a")] })
  children.push(child)
  // 1. (the call's record, opened, the caller's lease, and the function running)
  assert.ok(yield* until(() => keys("~call/").length === 1 && keys("~owner/").length === 1 && gates.has(tag), 30_000),
    `the control: the record, lease or function run of call ${tag} never came (${keys("~call/").join(", ")}; ${keys("~owner/").join(", ")}): ${text(tag).slice(-400)}`)
  const key = keys("~call/")[0]!
  const handle = key.slice("~call/".length)
  // 2. (held from polling, every poll it sent answered, then stopped: none can carry the end to it)
  const polls = () => testing.polls!.get(handle) ?? { waiting: 0, answered: 0, ended: 0 }
  writeFileSync(holdOf(tag), "held")
  const sentBefore = () => { const m = /held after (\d+) polls/.exec(text(tag)); return m === null ? undefined : Number(m[1]) }
  assert.ok(yield* until(() => sentBefore() !== undefined, 30_000), `the control: call ${tag}'s caller never came to its next poll, held: ${text(tag).slice(-400)}`)
  assert.ok(yield* until(() => polls().waiting === 0 && polls().answered === sentBefore(), 30_000),
    `the control: the record answered ${polls().answered} polls of call ${tag} (${polls().waiting} waiting), not the ${sentBefore()} its caller sent before its hold`)
  // (stopped outside the file's write lock, `stop-outside-lock.ts`: stopped holding it, the caller would freeze every
  // writer on the file, this runner's heartbeat among them, and its shards would lapse, ticket 159)
  const retries = yield* stopOutsideWriteLock(child, sqlite)
  console.log(`# call ${tag}'s caller held after ${sentBefore()} polls, each answered, and stopped outside the file's write lock, after ${retries} stop(s) retried`)
  // 3. (the call ends, its end in the record)
  gates.get(tag)!()
  assert.ok(yield* until(() => headOf(key)?.end !== undefined, 30_000), `the control: call ${tag}'s end never reached its record (${JSON.stringify(headOf(key))})`)
  assert.equal(polls().ended, 0, `the control: a poll carried call ${tag}'s end to its stopped caller`)
  // 4. (the caller taken as gone: the call fenced, its record marked, or collected on the code before)
  assert.ok(yield* until(() => keys("~owner/").length === 0 && (headOf(key) === undefined || headOf(key)!.closed === true || headOf(key)!.fenced !== undefined), 30_000),
    `the control: call ${tag}'s caller was never taken as gone (${keys("~owner/").join(", ")}; ${JSON.stringify(headOf(key))})`)
  console.log(`# call ${tag} ended while its caller was stopped, and was fenced: ${JSON.stringify(headOf(key) ?? "record collected")}`)
  return { key, child }
})

const cases: Array<readonly [string, (testing: Testing) => Effect.Effect<void, unknown>]> = [
  ["audit 6 (Cluster): a caller stalled past its lease after its call ended hears the end when it resumes, not interruption, and the record is collected once it has", (testing) => Effect.gen(function* () {
    const { key, child } = yield* stalledAfterItsEnd(testing, "a")
    const held = headOf(key)
    // (its hold lifted first: resumed, it polls again, and hears the end)
    unlinkSync(holdOf("a"))
    child.kill("SIGCONT")
    yield* until(() => text("a").includes("answered"), 30_000)
    const answer = /answered (.*)/.exec(text("a"))?.[1]
    assert.equal(answer, "done:a", `the resumed caller heard ${answer ?? "no answer"} of a call that had ended (its record at the fence: ${JSON.stringify(held ?? "collected")})`)
    assert.deepEqual(ran.ended, ["a"], "the function ran more than once, or never ended")
    assert.ok(yield* until(() => keys("~call/").length + keys("~owner/").length === 0, 30_000), `the store keeps ${[...keys("~call/"), ...keys("~owner/")].join(", ")}`)
    child.kill("SIGKILL")
  })],
  ["audit 6 (Cluster): a caller that never resumes after its call ended leaves the record kept, its end in it, for the hold, then collected", (testing) => Effect.gen(function* () {
    testing.hold = HOLD
    const { key, child } = yield* stalledAfterItsEnd(testing, "b")
    const held = headOf(key)
    assert.ok(held !== undefined && held.closed !== true && held.end !== undefined && held.fenced !== undefined, `the ended call's record was not kept past the fence (${JSON.stringify(held ?? "collected")})`)
    child.kill("SIGKILL")
    assert.ok(yield* until(() => keys("~call/").length + keys("~owner/").length === 0, HOLD + 30_000), `past the hold, the store keeps ${[...keys("~call/"), ...keys("~owner/")].join(", ")}`)
    assert.ok(Date.now() - held.fenced! >= HOLD, `the record was collected ${Date.now() - held.fenced!} ms after the fence, before the hold of ${HOLD} ms was over`)
  })]
]

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [work], functions: gate, sqlite, runner: { port: base } }) as never, scope)
  const testing = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: Testing }>)[Symbol.for("shem/internal/system")]!.testing
  testing.polls = new Map()
  // (a poll left waiting by a stopped caller is answered within POLL_WAIT, 10 s, as long as its lease lives: shortened,
  // it is answered well before the lease lapses, and the call can end while none waits)
  testing.pollWait = POLL_WAIT
  for (const [name, check] of cases) {
    const exit = yield* Effect.exit(check(testing))
    if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
    else {
      failed = true
      console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
      break
    }
  }
  yield* Scope.close(scope, Exit.void)
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "180 seconds")))
if (!Exit.isSuccess(exit)) { failed = true; console.log(`not ok - audit 6 (Cluster): the test did not end\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`) }
for (const tag of ["a", "b"]) console.log(`# caller ${tag}'s log:\n${text(tag).split("\n").filter((l) => l !== "").slice(-6).map((l) => `#   ${l}`).join("\n")}`)
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)

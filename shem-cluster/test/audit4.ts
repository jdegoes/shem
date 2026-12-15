/**
 * The fourth audit's findings on Cluster, each checked in-process (`audit4-world.ts`: the TestRunner's Sharding over a
 * memory message storage and Shem's memory store, a restart being a provider stopped and another built over the same
 * storage):
 *
 * 1. A function sent more elements than an entity's mailbox holds (Effect Cluster refuses a message once an entity has
 *    4,096 unanswered ones) gets them all: each `Input` was kept unanswered until the run ended (ticket 28's fix), so
 *    5,000 elements waited for ever.
 * 2. A function run again after a restart part-way through 5,000 elements gets its whole input, from the first.
 * 3. A later run of a function call, heard by its caller as interruption, is stopped, and nothing of the call stays in
 *    the store: before, it ran on, here waiting for input for ever.
 * 4. A store whose sequence of run numbers is set back (another process sharing a store with no atomic increment) still
 *    numbers a run again past the first: before, the run again took the first's number, and its element passed as the
 *    first run's (two runs spliced).
 * 5. A runner that stops after a run's end is made and before it is saved (the call's elements answered already, under
 *    ticket 28's fix): the run again gets its whole input. Before, it got none, and waited for ever.
 * 6. An actor that interrupts a function call whose elements are still arriving leaves no run mark (`~run/`): late
 *    elements wrote one nothing removed.
 * 7. A caller from Effect code that interrupts its call and stops before telling the call's record (every `Done` held,
 *    its stop's too): the record still goes. Before, it stayed, and with it one key per call. (Its interruption never
 *    reached the actor, so the call ran to its end: an ended call fenced keeps its record for a hold, 15 minutes,
 *    audit 6, shortened here to 2 s through the provider's test hook.)
 *
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Context, Effect, Exit, Fiber, Scope } from "effect"
import { Actor, ShemProvider } from "shem"
import { Cut, Hear, log, pace, Sender, Slow } from "./audit4-app.js"
import { hold, until, world } from "./audit4-world.js"

let failed = false
const check = (name: string, body: Effect.Effect<ReadonlyArray<string>, unknown>, limit: string) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  const wrong = Exit.isSuccess(exit) ? exit.value : [`did not end well: ${String(exit.cause).split("\n").slice(0, 6).join(" | ")}`]
  if (wrong.length === 0) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`) }
})
/** The keys a function call keeps while it is under way (its input, tombstone and count of runs) and the run marks of
 *  an earlier version: none once the call is over. */
const CALL_KEYS = ["~in/", "~fnend/", "~fnrun/", "~run/"]
const runs = () => [...log.recv.values()]

const mailbox = Effect.gen(function* () {
  const w = yield* world
  const wrong: Array<string> = []
  const scope = yield* Scope.make()
  const ctx = yield* w.start(scope)
  pace.ms = 0
  const t0 = Date.now()
  const x = yield* Effect.exit(Effect.timeout(Effect.provide(Actor.client(Sender)({ k: "m1" }).send({ n: 5000 }), ctx) as unknown as Effect.Effect<string, unknown>, "120 seconds"))
  if (Exit.isFailure(x)) wrong.push(`the call of 5,000 elements ended ${String(x.cause).split("\n")[0]} after ${Date.now() - t0} ms`)
  else if (!/\|5000\|w0\|w4999$/.test(x.value)) wrong.push(`the function answered ${x.value}`)
  else console.log(`# 5,000 elements in ${Date.now() - t0} ms`)
  if (!(yield* until(() => w.keys(...CALL_KEYS).length === 0, 10_000))) wrong.push(`the store keeps ${w.keys(...CALL_KEYS).slice(0, 5).join(", ")}...`)
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "10 seconds"))
  yield* w.close
  return wrong
})

const rerunLarge = Effect.gen(function* () {
  const w = yield* world
  const wrong: Array<string> = []
  log.recv.clear()
  pace.ms = 2
  let scope = yield* Scope.make()
  const ctx = yield* w.start(scope)
  yield* Effect.forkDetach(Effect.provide(Actor.client(Sender)({ k: "m2" }).send({ n: 5000 }), ctx) as unknown as Effect.Effect<string, unknown>)
  // (the restart, once the first run has taken a thousand words)
  if (!(yield* until(() => runs().some((r) => r.got.length >= 1000), 60_000))) wrong.push("the control: the first run never took 1,000 words")
  const first = runs().length
  yield* Scope.close(scope, Exit.void)
  scope = yield* Scope.make()
  yield* w.start(scope)
  const ended = () => runs().slice(first).find((r) => r.end !== undefined)
  if (!(yield* until(() => ended() !== undefined, 90_000))) wrong.push(`no run again ended: the runs after the restart took ${runs().slice(first).map((r) => r.got.length).join(", ") || "nothing"}`)
  else if (!/\|5000\|w0\|w4999$/.test(ended()!.end!)) wrong.push(`the run again answered ${ended()!.end}`)
  if (!(yield* until(() => w.keys(...CALL_KEYS).length === 0, 10_000))) wrong.push(`the store keeps ${w.keys(...CALL_KEYS).slice(0, 5).join(", ")}...`)
  pace.ms = 0
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "10 seconds"))
  yield* w.close
  return wrong
})

/** `a4hear` hears `a4once`'s first run; the provider restarts, so the call runs again; `"setBack"`: the store's
 *  old sequence of run numbers is set back before the restart; `"legacy"`: an earlier version's run mark (`~run/`) for
 *  the first run is written before it, so the mark, not the actor's request, finds the run again later. */
const laterRun = (mode: "restart" | "setBack" | "legacy") => Effect.gen(function* () {
  const w = yield* world
  const wrong: Array<string> = []
  log.started.length = 0; log.interrupted.length = 0; log.heard.length = 0
  let scope = yield* Scope.make()
  const ctx = yield* w.start(scope)
  yield* Effect.forkDetach(Effect.provide(Actor.client(Hear)({ k: mode }).go(), ctx) as unknown as Effect.Effect<string, unknown>)
  if (!(yield* until(() => log.heard.length >= 1, 10_000))) wrong.push("the control: the first run's element was never heard")
  if (mode === "setBack") yield* w.store.save("~fnruns", "0")
  if (mode === "legacy") for (const k of w.keys("~fnrun/")) yield* w.store.save(`~run/${k.slice("~fnrun/".length)}`, "1")
  if (mode === "legacy" && w.keys("~run/").length !== 1) wrong.push(`the control: no run mark was written (${w.keys("~fnrun/").join(", ")})`)
  yield* Scope.close(scope, Exit.void)
  scope = yield* Scope.make()
  yield* w.start(scope)
  if (!(yield* until(() => log.started.length >= 2, 10_000))) wrong.push("the control: the call never ran again")
  const again = log.started[1]
  // (what the actor heard, each once: a handler may be applied more than once for one turn)
  const heard = () => [...new Set(log.heard)]
  if (!(yield* until(() => heard().length >= 2, 10_000))) wrong.push(`the caller heard only ${heard().join(", ")}`)
  else if (heard()[1] !== "interrupted") wrong.push(`the caller heard ${heard().join(", ")}: the run again passed as the first (two runs spliced)`)
  if (again !== undefined && !(yield* until(() => log.interrupted.includes(again), 10_000))) wrong.push(`the run again (${again}) was never stopped (interrupted: ${log.interrupted.join(", ") || "none"})`)
  if (!(yield* until(() => w.keys(...CALL_KEYS).length === 0, 10_000))) wrong.push(`the store keeps ${w.keys(...CALL_KEYS).join(", ")}`)
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "10 seconds"))
  yield* w.close
  return wrong
})

const endUnsaved = Effect.gen(function* () {
  const w = yield* world
  const wrong: Array<string> = []
  log.recv.clear()
  pace.ms = 0
  // (the end of a function call's run, on its way to the actor, is never saved)
  hold.what = (type, tag, payload) => type === "Shem/a4sender" && tag === "Deliver" && /#r\d+#\d+$/.test((payload as { id: string }).id) && (payload as { wire: string }).wire.includes(`"t":"end"`)
  let scope = yield* Scope.make()
  const ctx = yield* w.start(scope)
  yield* Effect.forkDetach(Effect.provide(Actor.client(Sender)({ k: "e1" }).send({ n: 5 }), ctx) as unknown as Effect.Effect<string, unknown>)
  if (!(yield* until(() => runs().some((r) => r.end !== undefined) && hold.held > 0, 10_000))) wrong.push("the control: the run never ended, or its end was not held")
  yield* Effect.sleep(500)   // (what the run's end lets go, answered as it went)
  const first = runs().length
  yield* Scope.close(scope, Exit.void)
  hold.what = () => false
  scope = yield* Scope.make()
  yield* w.start(scope)
  const ended = () => runs().slice(first).find((r) => r.end !== undefined)
  if (!(yield* until(() => ended() !== undefined, 15_000))) wrong.push(`the run again never ended: it took ${runs().slice(first).map((r) => r.got.join(",")).join("; ") || "nothing (it never began)"}`)
  else if (!/\|5\|w0\|w4$/.test(ended()!.end!)) wrong.push(`the run again answered ${ended()!.end}`)
  if (!(yield* until(() => w.keys(...CALL_KEYS).length === 0, 10_000))) wrong.push(`the store keeps ${w.keys(...CALL_KEYS).join(", ")}`)
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "10 seconds"))
  yield* w.close
  return wrong
})

const marks = Effect.gen(function* () {
  const w = yield* world
  const wrong: Array<string> = []
  pace.burst = 400
  const scope = yield* Scope.make()
  const ctx = yield* w.start(scope)
  for (let i = 0; i < 5; i++) {
    const answer = yield* (Effect.provide(Actor.client(Cut)({ k: `c${i}` }).go(), ctx) as unknown as Effect.Effect<string, unknown>)
    if (answer !== "cut") wrong.push(`the actor answered ${answer}`)
  }
  yield* Effect.sleep(2_000)
  if (!(yield* until(() => w.keys(...CALL_KEYS).length === 0, 10_000))) wrong.push(`the store keeps ${w.keys(...CALL_KEYS).join(", ")}`)
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "10 seconds"))
  yield* w.close
  return wrong
})

const ownerGone = Effect.gen(function* () {
  const w = yield* world
  const wrong: Array<string> = []
  // (no `Done` is ever saved: the caller's, nor its stop's)
  hold.what = (type, tag) => type === "ShemCall" && tag === "Done"
  let scope = yield* Scope.make()
  const ctx = yield* w.start(scope)
  const callers: Array<Fiber.Fiber<unknown, unknown>> = []
  for (let i = 0; i < 3; i++) callers.push(yield* Effect.forkDetach(Effect.provide(Actor.client(Slow)().go({ millis: 600 }), ctx) as unknown as Effect.Effect<string, unknown>))
  yield* Effect.sleep(250)
  for (const c of callers) yield* Fiber.interrupt(c)
  yield* Effect.sleep(100)
  if (w.keys("~call/").length === 0) wrong.push("the control: no record was there when the caller interrupted")
  yield* Scope.close(scope, Exit.void)
  if (hold.held === 0) wrong.push("the control: no Done was held")
  hold.what = () => false
  scope = yield* Scope.make()
  const next = yield* w.start(scope)
  const internals = (Context.get(next as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: { hold: number } }>)[Symbol.for("shem/internal/system")]!
  internals.testing.hold = 2_000
  if (!(yield* until(() => w.keys("~call/", "~owner/").length === 0, 30_000))) wrong.push(`the store keeps ${w.keys("~call/", "~owner/").join(", ")}`)
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "10 seconds"))
  yield* w.close
  return wrong
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("audit 4 (Cluster): a function sent 5,000 elements (more than an entity's mailbox holds) gets them all, and its call keeps nothing after", mailbox, "150 seconds")
  yield* check("audit 4 (Cluster): a function run again after a restart part-way through 5,000 elements gets its whole input, from the first", rerunLarge, "170 seconds")
  yield* check("audit 4 (Cluster): a later run its caller hears as interruption is stopped, and its call keeps nothing after", laterRun("restart"), "60 seconds")
  yield* check("audit 4 (Cluster): a store whose sequence of run numbers is set back still numbers a run again past the first (heard as interruption, not spliced)", laterRun("setBack"), "60 seconds")
  yield* check("audit 4 (Cluster): a run mark an earlier version left still makes a later run heard as interruption, and that run is stopped", laterRun("legacy"), "60 seconds")
  yield* check("audit 4 (Cluster): a run whose end is made but not saved when its runner stops runs again with its whole input", endUnsaved, "60 seconds")
  yield* check("audit 4 (Cluster): an actor that interrupts a function call whose elements are still arriving leaves no run mark", marks, "60 seconds")
  yield* check("audit 4 (Cluster): a caller that interrupts its call and stops before any Done is saved leaves no record and no lease", ownerGone, "60 seconds")
}) as Effect.Effect<void>)
process.exit(failed ? 1 : 0)

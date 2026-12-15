/**
 * Adversarial regressions, pass 90: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Harness, Model, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** A store shared by two "processes" (providers), whose snapshots a test can rewrite between them. */
const sharedStore = () => {
  const m = new Map<string, string>()
  const layer = Layer.succeed(ShemProvider.Store, { save: (id: string, s: string) => Effect.sync(() => { m.set(id, s) }), load: (id: string) => m.get(id), ids: () => [...m.keys()], saveClients: () => Effect.void, loadClients: () => undefined } as never)
  /** Rewrite every stored actor snapshot's JSON (`f` mutates each object in it). */
  const rewrite = (f: (o: Record<string, unknown>) => void): void => {
    for (const [k, v] of m) {
      if (k.startsWith("claude.session/")) continue
      const j = JSON.parse(v) as unknown
      const walk = (o: unknown): void => { if (o !== null && typeof o === "object") { f(o as Record<string, unknown>); for (const x of Object.values(o)) walk(x) } }
      walk(j)
      m.set(k, JSON.stringify(j))
    }
  }
  return { layer, rewrite }
}
/** Gates: each waits until the test releases it by name. */
const gates = () => {
  const open = new Map<string, () => void>()
  const wait = (who: string) => new Promise<void>((resolve) => { open.set(who, resolve) })
  const release = (who: string) => Effect.promise(async () => {
    for (let i = 0; i < 1000 && !open.has(who); i++) await new Promise((r) => setTimeout(r, 2))
    const r = open.get(who)
    if (!r) throw new Error(`nothing waits at ${who}`)
    open.delete(who); r()
  })
  return { open, wait, release }
}

// ---------------------------------------------------------------- ADV90-1
// Decision 184: steering no step took survives the end of its prompt and reaches the next prompt. Decision 271 says a
// state stored before pass 88 decodes, a prompt's missing `from` read as 0 (Harness.ts: `from: s.from ?? 0` in the
// reply; ClaudeAgent.ts the same). A prompt that started while another ran began past the steering given so far
// (decision 186), not at 0: its reply then marks `[0, seen)` taken, steering it never had included, and once the last
// prompt ends that steering is dropped though no step ever saw it. Here: P1 is in its one (last) step when `a` is
// given; P2 starts while P1 runs (past `a`); the state is stored (as before pass 88: no `from`, no `starts`/`took`,
// `taken: 0`); after the restart P2 and P1 end, and P3's first step does not get `a` (with the state as stored now, it
// does: the control below).
const adv1 = (old: boolean) => Effect.gen(function* () {
  const g = gates()
  const seen: Array<{ readonly who: string; readonly steering: ReadonlyArray<string> }> = []
  const model = Model.scripted((a) => {
    let at = a.messages.length - 1
    while (at >= 0 && !(a.messages[at]!.role === "user" && /^P\d+$/.test((a.messages[at] as { text: string }).text))) at--
    const who = (a.messages[at] as { text: string }).text
    seen.push({ who, steering: a.messages.slice(at + 1).flatMap((m) => m.role === "user" ? [m.text] : []) })
    return Effect.as(Effect.promise(() => g.wait(who)), { text: `R${who}` })
  })
  const store = sharedStore()
  const boot = () => ShemProvider.host(Harness.loop()).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store.layer))
  const id = yield* Effect.scoped(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P1" })))
    yield* Effect.sleep("30 millis")
    yield* h.steer({ text: "a" })                                      // during P1's one (last) step
    yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P2" })))    // starts while P1 runs: past `a`
    yield* Effect.sleep("30 millis")
    return Actor.idOf(h)
  }).pipe(Effect.provide(boot() as never)))
  if (old) store.rewrite((o) => {
    if ("entries" in o && "seen" in o) delete o["from"]
    if ("steers" in o && "history" in o) { delete o["starts"]; delete o["took"]; o["taken"] = 0 }
  })
  g.open.clear()
  yield* Effect.scoped(Effect.gen(function* () {
    const h = Actor.fromId(Harness.Harness)(id)
    yield* Effect.sleep("50 millis")                                   // their model steps are sent again
    yield* g.release("P2")
    yield* Effect.sleep("30 millis")
    yield* g.release("P1")
    yield* Effect.sleep("30 millis")
    const p3 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P3" })))
    yield* g.release("P3")
    yield* Fiber.join(p3)
  }).pipe(Effect.provide(boot() as never)))
  assert.ok(seen.some((t) => t.steering.includes("[steering] a")), `no model step saw the steering a: ${JSON.stringify(seen)}`)
})
// ADV90-1 in `ClaudeAgent.harness` (its prompt state's missing `from` read as 0 too): P3's prompt text lacks `a`.
const adv1Claude = (old: boolean) => Effect.gen(function* () {
  const g = gates()
  const texts: Array<string> = []
  let next = 0
  const query: ClaudeAgent.QueryFunction = ({ prompt, options = {} }) => {
    const input = prompt[Symbol.asyncIterator]()
    async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
      const first = await input.next()
      if (first.done) return
      const text = first.value.message.content
      texts.push(text)
      const who = text.split("\n\n")[0]!
      await g.wait(who)
      yield { type: "result", subtype: "success", session_id: (options.resume as string | undefined) ?? `s${++next}`, num_turns: 1, user_message_uuids: [first.value.uuid], result: `R${who}` }
    }
    return Object.assign(run(), { interrupt: async () => undefined })
  }
  const store = sharedStore()
  const boot = () => ShemProvider.host(ClaudeAgent.harness()).pipe(Layer.provide(ClaudeAgent.run),
    Layer.provide(Layer.merge(ClaudeAgent.layer(query), ClaudeAgent.storeSessions)), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store.layer))
  const id = yield* Effect.scoped(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P1" })))
    yield* Effect.sleep("30 millis")
    yield* h.steer({ text: "a" })                                      // P1's run yields nothing after it: not taken
    yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P2" })))    // starts while P1 runs: past `a`
    yield* Effect.sleep("30 millis")
    return Actor.idOf(h)
  }).pipe(Effect.provide(boot() as never)))
  if (old) store.rewrite((o) => {
    if ("sent" in o && "started" in o) delete o["from"]
    if ("steers" in o && "history" in o) { delete o["starts"]; delete o["took"]; o["taken"] = 0 }
  })
  g.open.clear()
  yield* Effect.scoped(Effect.gen(function* () {
    const h = Actor.fromId(Harness.Harness)(id)
    yield* Effect.sleep("50 millis")                                   // their runs are sent again
    yield* g.release("P2")
    yield* Effect.sleep("30 millis")
    yield* g.release("P1")
    yield* Effect.sleep("30 millis")
    const p3 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P3" })))
    yield* g.release("P3")
    yield* Fiber.join(p3)
  }).pipe(Effect.provide(boot() as never)))
  assert.ok(texts.some((t) => t.includes("[steering] a")), `no run was given the steering a: ${JSON.stringify(texts)}`)
})
const adv1c = check("ADV90-1 (control) ClaudeAgent: steering no run took reaches the next prompt across a restart", adv1Claude(false) as Effect.Effect<void, unknown, never>)
const adv1d = check("ADV90-1 ClaudeAgent: a prompt stored before pass 88 that started while another ran does not drop steering it never had", adv1Claude(true) as Effect.Effect<void, unknown, never>)
const adv1a = check("ADV90-1 (control) steering no step took reaches the next prompt across a restart", adv1(false) as Effect.Effect<void, unknown, never>)
const adv1b = check("ADV90-1 a prompt stored before pass 88 that started while another ran does not drop steering it never had", adv1(true) as Effect.Effect<void, unknown, never>)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1a
  yield* adv1b
  yield* adv1c
  yield* adv1d
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

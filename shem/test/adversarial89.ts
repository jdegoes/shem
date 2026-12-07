/**
 * Adversarial regressions, pass 89: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Harness, Model, ShemProvider } from "../src/shem/index.js"
import * as Bookkeeping from "../src/shem/internal/bookkeeping.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV89-1
// Decision 184: steering no turn took survives the end of its prompt and joins the next prompt's first turn; a failed
// prompt's steering goes with it. Decision 186: a prompt that starts while others run starts past the steering given
// so far. `Harness.servedPrompt` (now internal/bookkeeping.ts) marked a failed prompt's steering as `[0, steers.length)` (`from` is 0 for a failure:
// the failure carries no reply), so it also marks steering given BEFORE the failed prompt started, which it never had.
// P1 is in its one (last) model turn when `s1` arrives (no turn of P1 takes it); P2 starts while P1 runs, so it starts
// past `s1`; P2's model fails: `s1` is marked taken. P1 ends last, and `s1` is dropped: no model turn ever sees it
// (without P2, P3's first turn gets it). Found by the new property suite `test/properties/harness.ts`, shrunk to
// `prompt steer prompt turn(1,fail)`.
const turns1: Array<{ readonly prompt: string | undefined; readonly steering: ReadonlyArray<string> }> = []
const model1 = Model.scripted((a) => {
  const last = a.messages.filter((m) => m.role === "user" && !m.text.startsWith("[steering]")).at(-1)
  const prompt = last && last.role === "user" ? last.text : undefined
  turns1.push({ prompt, steering: a.messages.flatMap((m) => m.role === "user" && m.text.startsWith("[steering]") ? [m.text] : []) })
  if (prompt === "P2") return Effect.fail("model failed" as const)
  return Effect.as(Effect.sleep(prompt === "P1" ? "100 millis" : "1 millis"), { text: prompt ?? "" })
})
const adv1 = check("ADV89-1 a failed prompt does not drop steering given before it started", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const p1 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P1" })))
  yield* Effect.sleep("30 millis")
  yield* h.steer({ text: "s1" })                                         // during P1's one (last) turn
  yield* Effect.sleep("10 millis")
  const p2 = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "P2" })))  // starts while P1 runs (past s1), and fails
  assert.ok(Exit.isFailure(p2), "P2 fails")
  yield* Fiber.join(p1)
  yield* Ch.runDrain(h.prompt({ text: "P3" }))
  const given = turns1.filter((t) => t.steering.includes("[steering] s1")).length
  assert.ok(given >= 1, `no model turn saw the steering s1: ${JSON.stringify(turns1)}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.native()).pipe(Layer.provide(model1), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV89-2
// ADV89-1 in `ClaudeAgent.harness`, which shares the bookkeeping (`Harness.servedPrompt`): P1's run yields no event
// after `s1` arrives, so it does not take it; P2 starts past it, and its run fails (an error result); `s1` is marked
// taken by P2's failure and dropped when P1 ends: P3's prompt text does not carry it.
const prompts2: Array<string> = []
let sessions2 = 0
const query2: ClaudeAgent.QueryFunction = ({ prompt, options = {} }) => {
  const session = (options.resume as string | undefined) ?? `s-${++sessions2}`
  const input = prompt[Symbol.asyncIterator]()
  async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
    const next = await input.next()
    if (next.done) return
    const text = next.value.message.content
    prompts2.push(text)
    if (text.startsWith("P2")) { yield { type: "result", subtype: "error_during_execution", session_id: session, user_message_uuids: [next.value.uuid] }; return }
    await new Promise((resolve) => setTimeout(resolve, text.startsWith("P1") ? 100 : 1))
    yield { type: "result", subtype: "success", session_id: session, num_turns: 1, user_message_uuids: [next.value.uuid], result: text }
  }
  return Object.assign(run(), { interrupt: async () => undefined })
}
const adv2 = check("ADV89-2 ClaudeAgent: a failed prompt does not drop steering given before it started", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const p1 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P1" })))
  yield* Effect.sleep("30 millis")
  yield* h.steer({ text: "s1" })
  yield* Effect.sleep("10 millis")
  const p2 = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "P2" })))
  assert.ok(Exit.isFailure(p2), "P2 fails")
  yield* Fiber.join(p1)
  yield* Ch.runDrain(h.prompt({ text: "P3" }))
  assert.ok(prompts2.some((t) => t.includes("[steering] s1")), `no run was given the steering s1: ${JSON.stringify(prompts2)}`)
}).pipe(Effect.provide(ShemProvider.host(ClaudeAgent.harness()).pipe(Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.merge(ClaudeAgent.layer(query2), ClaudeAgent.memorySessions)), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV89-3
// Decision 271: a state stored before pass 88 keeps one `sinceCompact`, "read as each open compaction's own". It was
// read lazily, by key, at the next `served` turn, so it was also given to a compaction that started AFTER the state
// was stored (and before anything was served since): C1 runs when the old state is stored (`sinceCompact: [kept]`,
// the exchange added while C1 ran, already in the history); after the upgrade C2 starts and summarizes the history
// as the root provides it; C1 ends (`servedCompact` kept for C2 the old list, by `compactLists`' fallback); C2 ends
// and writes `[S2, kept]`: `kept` was both summarized and kept after the summary (ADV88-2's duplicate, again). Fixed
// (pass 89): the old list is migrated once, as each compaction's open at the root's next turn, and a compaction that
// starts before then summarizes the history without its tail (`summarized`), so the list is its own too.
const adv3 = check("ADV89-3 an old state's compaction list is not given to a compaction that started after it was stored", Effect.sync(() => {
  const Old = Schema.Struct({ instructions: Schema.String, ...Bookkeeping.bookkeepingFields })
  // stored before pass 88, while C1 ran: "kept" ended during C1, so it is in the history and C1's list
  const stored = Schema.decodeUnknownSync(Old)({ instructions: "x", history: [{ role: "user", text: "h" }, { role: "user", text: "kept" }], steers: [], sinceCompact: [{ role: "user", text: "kept" }] })
  // after the upgrade, C2 starts: it summarizes what the native harness's compaction summarizes of the provided state
  const summarizedByC2 = Bookkeeping.summarized(stored).map((e) => ("text" in e ? e.text : ""))
  const afterC1 = Bookkeeping.servedCompact(stored, { ok: true, key: "c1", result: "S1" }, { prompt: {}, compact: { c2: 1 } })
  const afterC2 = Bookkeeping.servedCompact(afterC1, { ok: true, key: "c2", result: "S2" }, { prompt: {}, compact: {} })
  const keptAfter = afterC2.history.slice(1).map((e) => ("text" in e ? e.text : ""))
  assert.ok(!keptAfter.some((t) => summarizedByC2.includes(t)), `C2 summarized ${JSON.stringify(summarizedByC2)} and the history keeps after its summary ${JSON.stringify(afterC2.history)}`)
  // and nothing is lost: what C2 did not summarize is kept after its summary
  assert.deepEqual(afterC2.history, [{ role: "summary", text: "S2" }, { role: "user", text: "kept" }])
  assert.equal("sinceCompact" in afterC1 || "sinceCompact" in afterC2, false, `the old list goes once migrated: ${JSON.stringify(afterC1)}`)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })

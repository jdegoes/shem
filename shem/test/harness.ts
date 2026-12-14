// Flue's lead use case in Shem: configure a harness (instructions, a
// workspace with initial files, tools, a model), start it, observe it,
// steer it mid-run, wait for completion, and take its results and files.
// The loop harness is an actor; the model is scripted (no network).
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number })
// (slow, to steer meanwhile: it answers once the check has sent its steering, so the steering comes mid-run by
// construction; a 40 ms sleep was outrun on a loaded machine, the steering coming after the run's last step)
let steered: Promise<void> = Promise.resolve()
let steeredNow = () => {}
const price = Fn.implement(Price)(({ item }) => Effect.as(Effect.promise(() => steered), item.length))

// A scripted model: read README, then edit it and price tea, then answer
// (mentioning any steering it saw).
const last = (a: Model.StepArgument) => a.messages[a.messages.length - 1]!
const model = Model.scripted((a) => {
  const l = last(a)
  // Structured output: answer without finishing, then finish with an empty note (refused), then a good one.
  if (a.tools.some((t) => t.name === "finish")) {
    if (l.role === "user" && !l.text.startsWith("Call the")) return { text: "Here is my review." }
    if (l.role === "user") return { text: "", calls: [{ id: "f1", name: "finish", params: { risk: "high", notes: [""] } }] }
    return { text: "", calls: [{ id: "f2", name: "finish", params: { risk: "high", notes: ["clause 7"] } }] }
  }
  if (l.role === "user" && !l.text.startsWith("[steering]") && a.messages.filter((m) => m.role === "tool").length === 0)
    return { text: "Let me look.", calls: [{ id: "c1", name: "read", params: { path: "README.md" } }] }
  if (l.role === "tool" && l.name === "read")
    return { text: "Fixing.", calls: [{ id: "c2", name: "edit", params: { path: "README.md", old: "Demo", new: "Shem" } }, { id: "c3", name: "price", params: { item: "tea" } }] }
  const steered = a.messages.some((m) => m.role === "user" && m.text.startsWith("[steering]"))
  return { text: steered ? "Done, briefly." : "Done." }
})

const env = Layer.mergeAll(
  ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
  ShemProvider.host(Harness.loop({ tools: [Price] })).pipe(Layer.provide(Layer.mergeAll(model, price)))
).pipe(Layer.provideMerge(ShemProvider.memory))

/** Run a prompt's Channel: its events and its end; `on` reacts to events as they arrive. */
const run = <E, R, Env>(ch: Channel.Channel<Harness.Event, E, R, unknown, unknown, unknown, Env>, on: (e: Harness.Event) => Effect.Effect<unknown, never, Env> = () => Effect.void) => Effect.gen(function* () {
  const events: Harness.Event[] = []
  const exit = yield* Effect.exit(Ch.runForEach(ch, (e) => Effect.andThen(Effect.sync(() => { events.push(e) }), on(e))))
  return { events, exit }
})

const program = Effect.gen(function* () {
  // H1. Configure and start: a workspace with initial files, a harness on it.
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "repo" })
  yield* ws.upload({ files: { "README.md": "# Demo\n" } })
  const h = yield* Actor.create(Harness.Harness)({ instructions: "You fix files.", workspace: Actor.idOf(ws) })

  // H2. Observe and steer: steer when the slow price tool starts.
  steered = new Promise((resolve) => { steeredNow = resolve })
  const { events, exit } = yield* run(h.prompt({ text: "Fix the README title." }),
    (e) => (e.type === "tool" && e.name === "price" ? Effect.andThen(h.steer.trigger({ text: "Be brief." }), Effect.sync(() => steeredNow())) : Effect.void))
  assert.ok(Exit.isSuccess(exit))
  const reply = (exit as Exit.Success<{ text: string; steps: number; transcript: ReadonlyArray<Model.Entry> }>).value
  assert.equal(reply.text, "Done, briefly.")
  assert.equal(reply.steps, 3)
  assert.deepEqual(events.map((e) => e.type === "text" ? `text:${e.text}` : e.type === "tool" ? `tool:${e.name}` : `result:${e.name}`),
    ["text:Let me look.", "tool:read", "result:read", "text:Fixing.", "tool:edit", "tool:price", "result:edit", "result:price", "text:Done, briefly."])
  ok("H1-H2 a harness on a workspace: observe events, parallel tool calls, steer mid-run")

  // H3. Extract: the files it changed, and the conversation it kept.
  assert.equal(yield* ws.read({ path: "README.md" }), "# Shem\n")
  const history = yield* h.history()
  assert.equal(history.length, reply.transcript.length)
  assert.deepEqual(history.filter((e) => e.role === "tool").map((e) => e.role === "tool" ? [e.name, e.failed] : []), [["read", false], ["edit", false], ["price", false]])
  ok("H3 results: the reply, the files in the workspace, the conversation")

  // H4. Compact: the conversation becomes a summary.
  const summary = yield* h.compact()
  assert.equal(summary, "Done, briefly.") // the scripted answer, given the steered history
  assert.deepEqual((yield* h.history()).map((e) => e.role), ["summary"])
  ok("H4 compaction rewrites the conversation")

  // H5. Interrupt: interrupting stops the exchange in flight.
  yield* ws.write({ path: "README.md", content: "# Demo\n" })
  const h2 = yield* Actor.create(Harness.Harness)({ instructions: "You fix files.", workspace: Actor.idOf(ws) })
  // (the price tool held until the end of this check: the exchange is still in flight when the interruption comes)
  steered = new Promise(() => {})
  const interrupted = yield* run(h2.prompt({ text: "Fix the README title." }),
    (e) => (e.type === "tool" ? h2.interrupt.trigger() : Effect.void))
  steered = Promise.resolve()
  assert.ok(Exit.hasInterrupts(interrupted.exit))
  ok("H5 interrupt interrupts the exchange")

  // H7. Structured output: described with Effect Schema; the harness insists
  //     until the model's finish call decodes.
  // refinements (NonEmptyString) survive the trip as a representation and are enforced
  const Report = Schema.Struct({ risk: Schema.Literals(["low", "high"]), notes: Schema.Array(Schema.NonEmptyString) })
  const h3 = yield* Actor.create(Harness.Harness)({ instructions: "Review.", workspace: null })
  const { data, reply: r3 } = yield* Harness.structured(h3, Report)("Review the contract.")
  assert.deepEqual(data, { risk: "high", notes: ["clause 7"] })
  assert.equal(r3.steps, 3)
  assert.ok(r3.transcript.some((e) => e.role === "tool" && e.name === "finish" && e.failed))
  ok("H7 structured output: an Effect Schema, enforced through a finish tool")
})

// H6. Budget: a model that never stops is cut off at the step limit.
const loop = Model.scripted(() => ({ text: "again", calls: [{ id: "x", name: "list", params: { path: "/" } }] }))
const budgetEnv = Layer.mergeAll(
  ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
  ShemProvider.host(Harness.loop({ maxSteps: 3 })).pipe(Layer.provide(loop))
).pipe(Layer.provideMerge(ShemProvider.memory))
const budget = Effect.gen(function* () {
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "w" })
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Loop.", workspace: Actor.idOf(ws) })
  const { exit } = yield* run(h.prompt({ text: "go" }))
  assert.ok(Exit.isFailure(exit) && JSON.stringify(exit).includes("step limit"))
  ok("H6 the step limit ends a runaway exchange with an error")
})

Effect.runPromise(program.pipe(Effect.provide(env), Effect.andThen(budget.pipe(Effect.provide(budgetEnv)))))
  .catch((e) => { console.error(e); process.exit(1) })

// ---- Type-only (never run): the loop harness's requirements are computed.
export const typeOnly = () => {
  // @ts-expect-error the harness needs Model.Step and its price tool
  Effect.runPromise(Actor.create(Harness.Harness)({ instructions: "", workspace: null }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [Price] })).pipe(Layer.provideMerge(ShemProvider.memory)))))
}

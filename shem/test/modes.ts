// Modes: what a mode reads of its actor (`uses`, as Schemas), what the actor reads of its mode (`mode.state`), the
// `next` table of default transitions, and four modal use cases written with them (research/shem-modes-semantics.md):
// an agent loop (U1), a circuit breaker (U3), a human handoff (U8) and a document review (U10).
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { isDeepStrictEqual } from "node:util"
import { Actor, Call, Fn, Mode, ShemProvider, TestRuntime, Timer } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("modes")

const ok = (name: string) => console.log(`ok - ${name}`)
// Each check waits for the state it reads, not a fixed time (60 to 200 ms here once, which a loaded machine outran):
// `eventually` reads until it sees what it wants, for at most 10 s; a step, a reply or a review the check needs in
// flight waits at a gate (`held`) the check opens, or never opens, so it is in flight for as long as the check needs.
const eventually = <A, E, R>(read: Effect.Effect<A, E, R>, want: A) => Effect.gen(function* () {
  let got = yield* read
  for (const until = Date.now() + 10_000; !isDeepStrictEqual(got, want) && Date.now() < until;) { yield* Effect.sleep("10 millis"); got = yield* read }
  assert.deepEqual(got, want)
})
/** A gate: `wait` ends once `open` is called (an Effect.promise, so interruptible); `interrupted` counts the waits
 *  interrupted. */
const held = () => {
  let open = () => {}
  const opened = new Promise<void>((resolve) => { open = resolve })
  const gate = { interrupted: 0, open, wait: Effect.onInterrupt(Effect.promise(() => opened), () => Effect.sync(() => { gate.interrupted++ })) }
  return gate
}
const Lines = Schema.Array(Schema.String)

// ---------------------------------------------------------------- U1: an agent loop

// A model step decides: answer, or ask for a tool (which a human approves first).
const Decision = Schema.Union([
  Schema.TaggedStruct("answer", { text: Schema.String }),
  Schema.TaggedStruct("tool", { tool: Schema.String })])
const Step = Fn.define("modes.step", { argument: { transcript: Lines }, result: Decision })
const Approve = Fn.define("modes.approve", { argument: { tool: Schema.String }, result: Schema.Boolean })
const Log = Fn.define("modes.log", { argument: { line: Schema.String } })

const Agent = Actor.define("modes.agent", { methods: {
  prompt: { argument: { text: Schema.String } },
  steer: { argument: { text: Schema.String } },
  cancel: {},
  status: { result: Schema.String },
  transcript: { result: Lines } } })

const agent = Actor.implement(Agent)({
  state: Schema.Struct({ transcript: Lines }),
  calls: { log: Call.many(Log) },
  provides: ({ state }) => ({ transcript: state.transcript }),
  modes: {
    idle: Schema.Void,
    // thinking reads the transcript as it is at each of its turns, steering included
    thinking: Mode.make({
      uses: { transcript: Lines },
      result: Decision,
      emit: Schema.String,
      calls: { step: Call.one(Step) },
      on: {
        start: ({ provided, request }) => [request.step({ transcript: provided.transcript })],
        response: { step: ({ provided, response, emit, succeed }) => Exit.isSuccess(response)
          ? [emit(`step over ${provided.transcript.length} lines`), succeed(response.value)] : [] }
      }
    }),
    awaiting: Mode.make({
      argument: Schema.Struct({ tool: Schema.String }),
      calls: { approve: Call.one(Approve) },
      on: {
        start: ({ argument, request }) => [request.approve({ tool: argument.tool })],
        response: { approve: ({ succeed }) => [succeed()] }
      }
    })
  },
  // the graph in one place: thinking ends in an answer (idle) or a tool (awaiting); awaiting thinks again
  next: { thinking: { answer: "idle", tool: "awaiting" }, awaiting: "thinking" },
  on: {
    start: ({ enter }) => ({ state: { transcript: [] }, do: [enter("idle")] }),
    // a mode cannot request the actor's calls; it emits, and the actor calls
    emitted: { thinking: ({ element, request }) => [request.log({ line: element }, { key: element })] },
    response: {
      thinking: ({ state, response }) => Exit.isSuccess(response)
        ? { state: { transcript: [...state.transcript, response.value._tag === "answer" ? response.value.text : `tool ${response.value.tool}`] } }
        : undefined
    }
  },
  methods: {
    prompt: ({ state, argument, enter }) => ({ state: { transcript: [...state.transcript, argument.text] }, do: [enter("thinking")] }),
    steer: ({ state, argument }) => ({ state: { transcript: [...state.transcript, `steer: ${argument.text}`] } }),
    cancel: ({ enter }) => [enter("idle")],                                   // leaving thinking interrupts its step
    status: ({ mode, succeed }) => [succeed(mode === undefined ? "none" : mode.mode === "awaiting" ? `awaiting ${mode.state.tool}` : mode.mode)],
    transcript: ({ state, succeed }) => [succeed(state.transcript)]
  }
})
const logged: string[] = []
let stepGate: ReturnType<typeof held> | undefined
const step = Fn.implement(Step)(({ transcript }) => Effect.as(Effect.suspend(() => stepGate?.wait ?? Effect.void),
  transcript.some((l) => l.startsWith("tool ")) || !transcript.some((l) => l.includes("delete"))
    ? { _tag: "answer" as const, text: `answer after ${transcript.length}` } : { _tag: "tool" as const, tool: "rm" }))
const approve = Fn.implement(Approve)(() => Effect.succeed(true))
const log = Fn.implement(Log)(({ line }) => Effect.sync(() => { logged.push(line) }))

// ---------------------------------------------------------------- U3: a circuit breaker around a tool

const Flaky = Fn.define("modes.flaky", { argument: { fail: Schema.Boolean }, result: Schema.String, error: Schema.Literal("down") })
const Breaker = Actor.define("modes.breaker", { methods: {
  call: { argument: { fail: Schema.Boolean }, result: Schema.String, error: Schema.Literals(["down", "open"]) },
  status: { result: Schema.String } } })
const breaker = Actor.implement(Breaker)({
  state: Schema.Struct({ failures: Schema.Number, probing: Schema.Boolean }),
  // the tool calls are the actor's, not a mode's: one in flight when the breaker opens still counts
  calls: { flaky: Call.many(Flaky) },
  modes: {
    closed: Schema.Void,
    open: Timer.Sleep,                                    // a mode that is a call: it ends when the time is up
    halfOpen: Schema.Void
  },
  next: { open: "halfOpen" },
  on: {
    start: ({ enter }) => ({ state: { failures: 0, probing: false }, do: [enter("closed")] }),
    response: {
      flaky: ({ state, response, key, serving, succeedFor, failFor, mode, enter }) => {
        const h = serving.call[key]
        const answer = h === undefined ? [] : [Exit.isSuccess(response) ? succeedFor(h, response.value) : failFor(h, "down")]
        if (Exit.isSuccess(response)) return { state: { failures: 0, probing: false }, do: [...answer, ...(mode?.mode === "halfOpen" ? [enter("closed")] : [])] }
        const failures = state.failures + 1
        const trip = mode?.mode === "halfOpen" || (mode?.mode === "closed" && failures >= 2)
        return { state: { failures, probing: false }, do: [...answer, ...(trip ? [enter("open", { millis: 1000 })] : [])] }
      }
    }
  },
  methods: {
    call: ({ state, argument, caller, mode, request, park, fail }) => {
      if (mode?.mode === "open" || (mode?.mode === "halfOpen" && state.probing)) return [fail("open")]
      return { state: { ...state, probing: mode?.mode === "halfOpen" }, do: [request.flaky({ fail: argument.fail }, { key: caller.id }), park()] }
    },
    status: ({ state, mode, succeed }) => [succeed(`${mode?.mode ?? "none"} ${state.failures}`)]
  }
})
const flaky = Fn.implement(Flaky)(({ fail }) => fail ? Effect.fail("down" as const) : Effect.succeed("fine"))

// ---------------------------------------------------------------- U8: a human handoff

const Reply = Fn.define("modes.reply", { argument: { text: Schema.String }, result: Schema.String })
const Chat = Actor.define("modes.chat", { methods: {
  say: { argument: { text: Schema.String } },
  handoff: { argument: { agent: Schema.String } },
  agentSays: { argument: { text: Schema.String } },
  close: {},
  status: { result: Schema.String },
  sent: { result: Lines } } })
const chat = Actor.implement(Chat)({
  state: Schema.Struct({ sent: Lines }),
  modes: {
    bot: Schema.Void,
    human: Schema.Struct({ agent: Schema.String }),
    closed: Schema.Void,
    // a bot turn: one question, answered by the bot's reply, its own call: on handoff it is interrupted, so it never
    // reaches the user
    answering: Mode.make({
      argument: Schema.Struct({ text: Schema.String }),
      result: Schema.String,
      calls: { reply: Call.one(Reply) },
      on: {
        start: ({ argument, request }) => [request.reply({ text: argument.text })],
        response: { reply: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
      }
    })
  },
  next: { answering: "bot" },
  on: {
    start: ({ enter }) => ({ state: { sent: [] }, do: [enter("bot")] }),
    response: { answering: ({ state, response }) => Exit.isSuccess(response) ? { state: { sent: [...state.sent, `bot: ${response.value}`] } } : undefined }
  },
  methods: {
    say: ({ argument, mode, enter }) => mode?.mode === "bot" ? [enter("answering", { text: argument.text })] : [],
    handoff: ({ argument, enter }) => [enter("human", { agent: argument.agent })],
    agentSays: ({ state, argument, mode }) => mode?.mode === "human" ? { state: { sent: [...state.sent, `${mode.state.agent}: ${argument.text}`] } } : [],
    close: ({ enter }) => [enter("closed")],
    status: ({ mode, succeed }) => [succeed(mode?.mode === "human" ? `human ${mode.state.agent}` : mode?.mode ?? "none")],
    sent: ({ state, succeed }) => [succeed(state.sent)]
  }
})
let replyGate: ReturnType<typeof held> | undefined
const reply = Fn.implement(Reply)(({ text }) => Effect.as(Effect.suspend(() => replyGate?.wait ?? Effect.void), `re: ${text}`))

// ---------------------------------------------------------------- U10: a document review

const Review = Fn.define("modes.review", { argument: { reviewer: Schema.String, doc: Schema.String }, result: Schema.Boolean })
const Doc = Actor.define("modes.doc", { methods: {
  edit: { argument: { text: Schema.String } },
  submit: { argument: { reviewers: Lines } },
  withdraw: {},
  status: { result: Schema.String } } })
const doc = Actor.implement(Doc)({
  state: Schema.Struct({ text: Schema.String, published: Schema.Number }),
  provides: ({ state }) => ({ text: state.text }),
  modes: {
    draft: Schema.Void,
    inReview: Mode.make({
      argument: Schema.Struct({ reviewers: Lines }),
      state: Schema.Struct({ pending: Lines, approved: Lines }),
      uses: { text: Schema.String },
      result: Schema.TaggedUnion({ accepted: {}, rejected: { by: Schema.String } }),
      calls: { review: Call.many(Review) },
      on: {
        start: ({ argument, provided, request }) => ({ state: { pending: argument.reviewers, approved: [] },
          do: argument.reviewers.map((r) => request.review({ reviewer: r, doc: provided.text }, { key: r })) }),
        response: { review: ({ state, key, response, succeed }) => {
          if (state === null) return undefined
          if (!Exit.isSuccess(response) || !response.value) return [succeed({ _tag: "rejected", by: key })]
          const pending = state.pending.filter((p) => p !== key), approved = [...state.approved, key]
          return { state: { pending, approved }, do: pending.length === 0 ? [succeed({ _tag: "accepted" })] : [] }
        } }
      }
    }),
    published: Schema.Void
  },
  // accepted: published; rejected: back to draft (a rejection's `by` is dropped, as draft takes nothing)
  next: { inReview: { accepted: "published", rejected: "draft" } },
  on: {
    start: ({ enter }) => ({ state: { text: "", published: 0 }, do: [enter("draft")] }),
    response: { inReview: ({ state, response }) =>
      Exit.isSuccess(response) && response.value._tag === "accepted" ? { state: { ...state, published: state.published + 1 } } : undefined }
  },
  methods: {
    edit: ({ state, argument, mode, enter }) => ({ state: { ...state, text: argument.text }, do: mode?.mode === "draft" ? [] : [enter("draft")] }),
    submit: ({ argument, enter }) => [enter("inReview", { reviewers: argument.reviewers })],
    withdraw: ({ enter }) => [enter("draft")],                                // leaving the review cancels its reviews
    status: ({ state, mode, succeed }) => [succeed(mode?.mode === "inReview"
      ? `inReview pending ${mode.state?.pending.join("+") ?? "?"}` : `${mode?.mode ?? "none"} ${state.published}`)]
  }
})
const reviewed: string[] = []
// (the "slow" reviewer waits at its gate)
const slowGate = held()
const review = Fn.implement(Review)(({ reviewer, doc: d }) => Effect.as(reviewer === "slow" ? slowGate.wait : Effect.void,
  !d.includes("typo")).pipe(Effect.tap(() => Effect.sync(() => { reviewed.push(reviewer) }))))

// ---------------------------------------------------------------- next beside handlers

// `next` is the default: a response handler that enters a mode wins; a failure moves nowhere; a mode with a state and
// no argument is entered with nothing
const Gate = Fn.define("modes.gate", { argument: { pass: Schema.Boolean }, result: Schema.String, error: Schema.Literal("shut") })
const Desk = Actor.define("modes.desk", { methods: { run: { argument: { pass: Schema.Boolean, override: Schema.Boolean } }, status: { result: Schema.String } } })
const desk = Actor.implement(Desk)({
  state: Schema.Struct({ override: Schema.Boolean }),
  modes: {
    idle: Schema.Void,
    gate: Gate,
    done: Mode.make({ state: Schema.Struct({ n: Schema.Number }), on: { start: () => ({ state: { n: 1 } }) } }),
    special: Schema.Void
  },
  next: { gate: "done" },
  on: {
    start: ({ enter }) => ({ state: { override: false }, do: [enter("idle")] }),
    response: { gate: ({ state, enter }) => state.override ? [enter("special")] : undefined }
  },
  methods: {
    run: ({ argument, enter }) => ({ state: { override: argument.override }, do: [enter("gate", { pass: argument.pass })] }),
    status: ({ mode, succeed }) => [succeed(mode?.mode === "done" ? `done ${mode.state.n}` : mode?.mode ?? "none")]
  }
})
const gate = Fn.implement(Gate)(({ pass }) => pass ? Effect.succeed("open") : Effect.fail("shut" as const))

// a chain of modes moved by next alone, replayed from the log (TestRuntime): the same state
const Chain = Actor.define("modes.chain", { methods: { go: { argument: { n: Schema.Number } }, where: { result: Schema.String } } })
const chain = Actor.implement(Chain)({
  modes: {
    idle: Schema.Void,
    pick: Mode.make({ argument: Schema.Number, result: Schema.TaggedUnion({ small: { n: Schema.Number }, big: {} }),
      on: { start: ({ argument, succeed }) => [succeed(argument < 10 ? { _tag: "small", n: argument } : { _tag: "big" })] } }),
    small: Schema.Struct({ n: Schema.Number }),
    big: Schema.Void
  },
  next: { pick: { small: "small", big: "big" } },
  on: { start: ({ enter }) => [enter("idle")] },
  methods: {
    go: ({ argument, enter }) => [enter("pick", argument.n)],
    where: ({ mode, succeed }) => [succeed(mode?.mode === "small" ? `small ${mode.state.n}` : mode?.mode ?? "none")]
  }
})

// a regression (found building the above): a machine with a state and no argument, entered with nothing, crashed with
// "Expected null" (its argument was remembered as undefined); it remembers null
const Holder = Actor.define("modes.holder", { methods: { status: { result: Schema.String } } })
const holder = Actor.implement(Holder)({
  modes: { m: Mode.make({ state: Schema.Struct({ n: Schema.Number }), on: { start: () => ({ state: { n: 7 } }) } }) },
  on: { start: ({ enter }) => [enter("m")] },
  methods: { status: ({ mode, succeed }) => [succeed(mode === undefined ? "none" : `${mode.mode} ${mode.state.n}`)] }
})

// ---------------------------------------------------------------- next, refused when built

const NoOp = Actor.define("modes.noop", { methods: { go: {} } })
// (each `cfg` below is refused by the types too, in modes-types.ts (nextNoModes, nextNotMode, nextSchemaMode,
// nextNoMode, nextTagToNoMode); the cast reaches the
// run-time refusal a JavaScript caller, or a config built at run time, meets)
const refused = (name: string, cfg: unknown, why: RegExp) =>
  assert.throws(() => Actor.implement(NoOp)(cfg as never), why, name)

const app = ShemProvider.host(agent, breaker, chat, doc, desk, holder).pipe(
  Layer.provide(Layer.mergeAll(step, approve, log, flaky, reply, review, gate)),
  Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  // MO1: U1, the agent loop
  const a = Actor.client(Agent)()
  yield* a.prompt({ text: "hello" })
  yield* eventually(a.status(), "idle")
  assert.deepEqual(yield* a.transcript(), ["hello", "answer after 1"])
  yield* a.prompt({ text: "delete the logs" })
  yield* eventually(a.status(), "idle")
  assert.deepEqual(yield* a.transcript(), ["hello", "answer after 1", "delete the logs", "tool rm", "answer after 4"])
  assert.deepEqual(logged, ["step over 1 lines", "step over 3 lines", "step over 4 lines"])
  ok("MO1 U1 agent loop: next routes answer to idle and tool to awaiting, which thinks again; a mode emits, the actor logs")
  // MO2: steering joins the step in flight (read through uses when it answers); cancel interrupts it
  // (the step held in flight while the steering comes, then let go)
  stepGate = held()
  yield* a.prompt({ text: "slow" }); yield* a.steer({ text: "be brief" }); stepGate.open()
  yield* eventually(a.status(), "idle")
  assert.deepEqual(logged.at(-1), "step over 7 lines")   // started over 6: the steering joined
  // (the step held in flight, never let go: cancelling interrupts it)
  stepGate = held()
  yield* a.prompt({ text: "never mind" }); yield* a.cancel()
  yield* eventually(a.status(), "idle")
  yield* eventually(Effect.sync(() => stepGate!.interrupted), 1)
  assert.equal((yield* a.transcript()).at(-1), "never mind")
  stepGate = undefined
  ok("MO2 U1 steering is read through uses when the step answers; cancel interrupts the step, whose answer never comes")

  // MO3: U3, the circuit breaker
  const b = Actor.client(Breaker)()
  assert.equal(yield* b.call({ fail: false }), "fine")
  assert.equal(Exit.isFailure(yield* Effect.exit(b.call({ fail: true }))), true)
  assert.equal(Exit.isFailure(yield* Effect.exit(b.call({ fail: true }))), true)
  assert.equal(yield* b.status(), "open 2")
  assert.deepEqual(yield* Effect.flip(b.call({ fail: false })), "open")
  yield* eventually(b.status(), "halfOpen 2")
  assert.equal(yield* b.call({ fail: false }), "fine")
  assert.equal(yield* b.status(), "closed 0")
  ok("MO3 U3 circuit breaker: two failures open it, open is a timer mode, half-open lets one probe through and closes")

  // MO4: U8, the human handoff
  const c = Actor.client(Chat)()
  yield* c.say({ text: "hi" })
  yield* eventually(c.sent(), ["bot: re: hi"])
  // (the bot's reply held in flight: the handoff interrupts it)
  replyGate = held()
  yield* c.say({ text: "refund?" }); yield* c.handoff({ agent: "ana" })
  yield* eventually(c.status(), "human ana")
  yield* eventually(Effect.sync(() => replyGate!.interrupted), 1)
  yield* c.agentSays({ text: "I can help" })
  assert.deepEqual(yield* c.sent(), ["bot: re: hi", "ana: I can help"])
  yield* c.close()
  assert.equal(yield* c.status(), "closed")
  replyGate = undefined
  ok("MO4 U8 handoff: the bot's reply in flight is interrupted on handoff and never reaches the user; the human mode holds its agent")

  // MO5: U10, the document review
  const d = Actor.client(Doc)()
  yield* d.edit({ text: "a fine doc" }); yield* d.submit({ reviewers: ["ann", "bob"] })
  yield* eventually(d.status(), "published 1")
  yield* d.edit({ text: "a typo doc" }); yield* d.submit({ reviewers: ["ann"] })
  yield* eventually(d.status(), "draft 1")
  yield* d.edit({ text: "a fixed doc" }); yield* d.submit({ reviewers: ["ann", "slow"] })
  yield* eventually(d.status(), "inReview pending slow")
  const before = reviewed.length
  // (the slow review, held in flight: withdrawing interrupts it, and it records nothing)
  yield* d.withdraw()
  yield* eventually(d.status(), "draft 1")
  yield* eventually(Effect.sync(() => slowGate.interrupted), 1)
  assert.equal(reviewed.length, before)
  ok("MO5 U10 review: all accept, published; one rejects, draft; status reads the mode's pending reviewers; withdrawing cancels the review")

  // MO6: next beside handlers
  const k = Actor.client(Desk)()
  yield* k.run({ pass: true, override: false })
  yield* eventually(k.status(), "done 1")
  yield* k.run({ pass: true, override: true })
  yield* eventually(k.status(), "special")
  yield* k.run({ pass: false, override: false })
  yield* eventually(k.status(), "none")
  ok("MO6 next is the default: a handler's enter wins, a failure moves nowhere, and a stateful mode without an argument is entered with nothing")

  const rt = new TestRuntime().register(chain)
  const id = Actor.idFor(Chain)()
  rt.invoke(id, Chain.methods.go, { n: 3 }); rt.run()
  rt.invoke(id, Chain.methods.go, { n: 30 }); rt.run()
  rt.invoke(id, Chain.methods.go, { n: 4 }); rt.run()
  assert.ok(isDeepStrictEqual(rt.state(id), rt.replay(id)), "next's transitions replay to the same state")
  assert.deepEqual(Object.keys((rt.state(id) as { children: Record<string, Record<string, unknown>> }).children["~modes"] ?? {}), ["small"])
  ok("MO6b next's transitions are logged as their handler runs, and replay to the same state")

  assert.equal(yield* Actor.client(Holder)().status(), "m 7")
  ok("MO6c a mode with a state and no argument, entered with nothing, starts (it crashed: Expected null)")

  // MO7: next, refused when built
  const noop = { methods: { go: () => [] } }
  refused("no modes", { ...noop, next: { a: "b" } }, /next names modes, but this machine has none/)
  refused("not a mode", { ...noop, modes: { a: Schema.Void, b: Mode.make({ on: { start: () => [] } }) }, next: { c: "a" } }, /next\.c is not a mode/)
  refused("a Schema mode", { ...noop, modes: { a: Schema.Void, b: Mode.make({ on: { start: () => [] } }) }, next: { a: "b" } }, /next\.a would never apply/)
  refused("a target that is no mode", { ...noop, modes: { a: Schema.Void, b: Mode.make({ on: { start: () => [] } }) }, next: { b: "c" } }, /moves to c, which is not a mode/)
  refused("a tag's target that is no mode", { ...noop, modes: { a: Schema.Void, b: Mode.make({ on: { start: () => [] } }) }, next: { b: { x: "c" } } }, /next\.b\.x moves to c/)
  ok("MO7 next is refused when built for a machine without modes, a key or target that is no mode, or a Schema mode")
})
Effect.runPromise(program.pipe(Effect.provide(app)) as Effect.Effect<void>).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })

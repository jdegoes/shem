// Shem's scenarios in the actor / function model: actor definitions (a
// constructor and methods), implementations (one-turn methods and
// invocation child actors), functions with implementations, actor-to-actor
// invocations by actor id, invocations ending with an Exit. Every replay
// decodes the actor's Schema-encoded log.
import assert from "node:assert/strict"
import { Schema } from "effect"
import { Actor, Child, Fn, TestRuntime, Timer } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const replays = (rt: TestRuntime, ids: Actor.Id<string>[]) => {
  for (const id of ids) assert.deepEqual(rt.replay(id), rt.state(id), `replay ${id.actor}`)
}

// ---- Definitions: what callers need.
const Lang = Schema.Struct({ lang: Schema.String })
const Chunk = Schema.Union([Schema.Struct({ op: Schema.Literal("write"), chunk: Schema.String }), Schema.Struct({ op: Schema.Literal("close") })])

export const Transcriber = Actor.define("transcriber", {
  make: Schema.Null,
  methods: { transcribe: { argument: Lang, receives: Chunk, yields: Schema.String, error: Schema.Literal("bad-audio") } }
})
export const Voice = Actor.define("voice", {
  make: Schema.Null,
  methods: { converse: { argument: Lang, receives: Chunk, yields: Schema.String, error: Schema.Literal("transcription failed") } }
})
export const Clock = Actor.define("clock", {
  make: Schema.Null,
  methods: {
    wait: { argument: Schema.Null, result: Schema.Literal("tock") },
    tick: { argument: Schema.Null }
  }
})
export const Bookings = Actor.define("bookings", {
  make: Schema.Null,
  methods: {
    book: { description: "Book an amount once the clock allows", argument: Schema.Number, result: Schema.Number, error: Schema.Literal("clock failed") },
    total: { argument: Schema.Null, result: Schema.Number }
  }
})
export const Approver = Actor.define("approver", {
  make: Schema.Null,
  methods: {
    approve: { argument: Schema.Number, result: Schema.Literal("granted"), error: Schema.Literal("denied") },
    rule: { argument: Schema.Literals(["grant", "deny", "leave"]) }
  }
})
export const Desk = Actor.define("desk", {
  make: Schema.Null,
  methods: { escalate: { argument: Schema.Number, result: Schema.String } }
})
export const Llm = Actor.define("llm", {
  make: Schema.Null,
  methods: {
    generate: { argument: Schema.Null, yields: Schema.Literal("token") },
    emitToken: { argument: Schema.Null }
  }
})
export const Agent = Actor.define("agent", {
  make: Schema.Null,
  methods: { run: { argument: Schema.Null, receives: Schema.Literal("act"), yields: Schema.Literal("token") } }
})
// Functions: computations outside actors.
// the core timer (decision 205: TestRuntime runs `Timer.Sleep`, as every provider does)
export const Sleep = Timer.Sleep
export const Price = Fn.define("price", { description: "Price an item", argument: Schema.String, result: Schema.Number, error: Schema.Literal("unknown item") })

// ---- Implementations.
const transcriber = Actor.implement(Transcriber)({
  methods: {
    transcribe: Child.invocation(Transcriber.methods.transcribe, {
      state: Schema.Struct({ words: Schema.Array(Schema.String) }),
      init: () => ({ words: [] }),
      on: {
        received: ({ state, input: { value: m }, emit, succeed, fail }) => {
          if (m.op === "close") return [...(state.words.length ? [emit(state.words.join(" "))] : []), succeed()]
          if (m.chunk === "%%%") return [fail("bad-audio")]
          return state.words.length === 1
            ? { state: { words: [] }, do: [emit(`${state.words[0]} ${m.chunk}`)] }
            : { state: { words: [m.chunk] } }
        }
      }
    })
  }
})

// Each conversation calls the singleton transcriber and relays it.
const voice = Actor.implement(Voice)({
  methods: {
    converse: Child.invocation(Voice.methods.converse, {
      state: Lang,
      init: (argument) => argument,
      children: { transcription: Child.one(Transcriber.methods.transcribe) },
      on: {
        start: ({ state, call }) => [call("transcription", state, Actor.upsert(Transcriber)(null))],
        received: ({ input, children, send }) => (children.transcription ? [send(children.transcription, input.value)] : []),
        yielded: { transcription: ({ input, emit }) => [emit(input.value)] },
        done: { transcription: ({ input, succeed, fail }) => [input.ok ? succeed() : fail("transcription failed")] }
      }
    })
  }
})

// The clock parks `wait` invocations until `tick` (a one-turn method) ends them.
const clock = Actor.implement(Clock)({
  methods: {
    wait: Child.invocation(Clock.methods.wait, {}),
    tick: ({ serving, succeedFor }) => Object.values(serving.wait).map((h) => succeedFor(h, "tock"))
  }
})

// Each booking waits on the clock; the actor totals what was booked.
const bookings = Actor.implement(Bookings)({
  state: Schema.Struct({ booked: Schema.Number }),
  init: () => ({ booked: 0 }),
  methods: {
    book: Child.invocation(Bookings.methods.book, {
      state: Schema.Struct({ amount: Schema.Number }),
      init: (amount) => ({ amount }),
      children: { wait: Child.one(Clock.methods.wait) },
      on: {
        start: ({ call }) => [call("wait", null, Actor.upsert(Clock)(null))],
        done: { wait: ({ input, state, succeed, fail }) => [input.ok ? succeed(state.amount) : fail("clock failed")] }
      }
    }),
    total: ({ state, succeed }) => [succeed(state.booked)]
  },
  on: { served: { book: ({ state, input }) => (input.ok ? { state: { booked: state.booked + input.result } } : undefined) } }
})

// The approver parks approvals until a ruling; the desk escalates with a timeout.
const approver = Actor.implement(Approver)({
  methods: {
    approve: Child.invocation(Approver.methods.approve, {}),
    rule: ({ argument, serving, succeedFor, failFor, interrupt }) => Object.values(serving.approve).map((h) =>
      argument === "grant" ? succeedFor(h, "granted") : argument === "deny" ? failFor(h, "denied") : interrupt(h))
  }
})
const desk = Actor.implement(Desk)({
  methods: {
    escalate: Child.invocation(Desk.methods.escalate, {
      state: Schema.Struct({ amount: Schema.Number }),
      init: (amount) => ({ amount }),
      children: { approval: Child.one(Approver.methods.approve), timeout: Child.one(Sleep) },
      on: {
        start: ({ state, call }) => [call("approval", state.amount, Actor.upsert(Approver)(null)), call("timeout", { millis: 10 })],
        done: {
          approval: ({ input, succeed }) => [succeed(input.ok ? "approved" : "error" in input ? `refused: ${input.error}` : "approver left")],
          timeout: ({ succeed }) => [succeed("timed out")]
        }
      }
    })
  }
})

// The agent thinks (holding a generation) until told to act; modes switch.
const llm = Actor.implement(Llm)({
  methods: {
    generate: Child.invocation(Llm.methods.generate, {}),
    emitToken: ({ serving, emitFor }) => Object.values(serving.generate).map((h) => emitFor(h, "token"))
  }
})
const agent = Actor.implement(Agent)({
  methods: {
    run: Child.invocation(Agent.methods.run, {
      state: Schema.Struct({ tokens: Schema.Number }),
      init: () => ({ tokens: 0 }),
      children: { mode: Child.modes({ thinking: Llm.methods.generate, acting: Schema.Struct({ step: Schema.Number }) }) },
      on: {
        start: ({ enter }) => [enter("mode", "thinking", null, Actor.upsert(Llm)(null))],
        received: ({ enter }) => [enter("mode", "acting", { step: 1 })],
        yielded: { mode: ({ state, input, emit }) => ({ state: { tokens: state.tokens + 1 }, do: [emit(input.value)] }) }
      }
    })
  }
})

const world = () => {
  const rt = new TestRuntime()
  for (const impl of [transcriber, voice, clock, bookings, approver, desk, llm, agent]) rt.register(impl)
  return rt
}

// A1. Voice: a conversation invokes the transcriber by actor id and relays
//     it; the transcriber's failure arrives as an error and becomes the
//     conversation's own error; interrupting a conversation interrupts its
//     transcription.
{
  const rt = world()
  const v = Actor.upsert(Voice)(null)
  const a = rt.invoke(v, Voice.methods.converse, { lang: "en" }), b = rt.invoke(v, Voice.methods.converse, { lang: "en" }), c = rt.invoke(v, Voice.methods.converse, { lang: "en" }); rt.run()
  rt.send(a, { op: "write", chunk: "hello" }); rt.send(a, { op: "write", chunk: "there" }); rt.send(a, { op: "close" }); rt.run()
  rt.send(b, { op: "write", chunk: "%%%" }); rt.run()
  rt.interrupt(c); rt.run()
  assert.deepEqual(rt.inbox, [`${a.id} "hello there"`, `${a.id} = undefined`, `${b.id} ! "transcription failed"`])
  const tx = Actor.upsert(Transcriber)(null)
  assert.deepEqual([rt.paths(v), rt.paths(tx), rt.defects], [[], [], []])
  replays(rt, [v, tx])
  ok("A1 voice: actor-to-actor by id; errors propagate as values; interruption cascades")
}

// A2. Booking: ending a booking interrupts its wait; the actor totals
//     results; a one-turn method reads the total.
{
  const rt = world()
  const bk = Actor.upsert(Bookings)(null), clk = Actor.upsert(Clock)(null)
  const r1 = rt.invoke(bk, Bookings.methods.book, 300), r2 = rt.invoke(bk, Bookings.methods.book, 200); rt.run()
  rt.interrupt(r2); rt.run()
  assert.equal(rt.paths(clk).length, 1)
  rt.invoke(clk, Clock.methods.tick, null); rt.run()
  const t = rt.invoke(bk, Bookings.methods.total, null); rt.run()
  assert.deepEqual(rt.inbox.filter((x) => !x.endsWith("= undefined")), [`${r1.id} = 300`, `${t.id} = 300`])
  assert.deepEqual([rt.paths(bk), rt.paths(clk), rt.defects], [[], [], []])
  replays(rt, [bk, clk])
  ok("A2 booking: results flow up; served totals; one-turn methods read state")
}

// A3. Human in the loop, four ways: granted, denied (an error), the approver
//     leaves (an interruption), or the timeout fires first.
{
  const run = (act: (rt: TestRuntime) => void) => {
    const rt = world()
    const d = Actor.upsert(Desk)(null)
    const q = rt.invoke(d, Desk.methods.escalate, 300); rt.run()
    act(rt)
    const ap = Actor.upsert(Approver)(null)
    assert.deepEqual([rt.paths(d), rt.paths(ap), rt.timers.size, rt.defects], [[], [], 0, []])
    replays(rt, [d, ap])
    return rt.inbox.filter((x) => x.startsWith(q.id + " ")).map((x) => x.slice(q.id.length + 1))
  }
  const rule = (r: "grant" | "deny" | "leave") => (rt: TestRuntime) => { rt.invoke(Actor.upsert(Approver)(null), Approver.methods.rule, r); rt.run() }
  assert.deepEqual(run(rule("grant")), ['= "approved"'])
  assert.deepEqual(run(rule("deny")), ['= "refused: denied"'])
  assert.deepEqual(run(rule("leave")), ['= "approver left"'])
  assert.deepEqual(run((rt) => rt.advance(20)), ['= "timed out"'])
  ok("A3 HITL: result, error and interruption are three outcomes; first one wins")
}

// A4. Modes: entering "acting" ends the generation; elements count tokens.
{
  const rt = world()
  const ag = Actor.upsert(Agent)(null), l = Actor.upsert(Llm)(null)
  const t = rt.invoke(ag, Agent.methods.run, null); rt.run()
  rt.invoke(l, Llm.methods.emitToken, null); rt.run()
  assert.deepEqual(rt.state(ag).children["run"]![t.id]!.state, { tokens: 1 })
  rt.send(t, "act"); rt.run()
  assert.deepEqual(rt.paths(ag), [`run/${t.id}`, `run/${t.id}/mode/acting`])
  assert.deepEqual([rt.paths(l), rt.inbox.filter((x) => x.startsWith(t.id + " "))], [[], [`${t.id} "token"`]])
  replays(rt, [ag, l])
  ok("A4 modes: leaving a mode ends its request; elements reach the caller")
}

// A5. Functions: a definition, an implementation supplied to the runtime;
//     an error is an outcome the caller handles.
{
  const Shop = Actor.define("shop", { make: Schema.Null, methods: { quote: { argument: Schema.String, result: Schema.String } } })
  const shop = Actor.implement(Shop)({
    methods: {
      quote: Child.invocation(Shop.methods.quote, {
        state: Schema.String,
        init: (item) => item,
        children: { price: Child.one(Price) },
        on: {
          start: ({ state, call }) => [call("price", state)],
          done: { price: ({ state, input, succeed }) => [succeed(input.ok ? `${state}: ${input.result}` : "error" in input ? `${state}: ${input.error}` : `${state}: ?`)] }
        }
      })
    }
  })
  const rt = new TestRuntime().register(shop).provide(Price, ((item) => {
    if (item === "tea") return { ok: true, result: 3 } as const
    return { ok: false, error: "unknown item" } as const
  }))
  const s = Actor.upsert(Shop)(null)
  const a = rt.invoke(s, Shop.methods.quote, "tea"), b = rt.invoke(s, Shop.methods.quote, "gold"); rt.run()
  assert.deepEqual(rt.inbox, [`${a.id} = "tea: 3"`, `${b.id} = "gold: unknown item"`])
  replays(rt, [s])
  ok("A5 functions: definition here, implementation in the runtime; errors are outcomes")
}

// A6. Actor ids: create gives distinct actors; upsert gives the one actor
//     for its constructor input; a request to an upsert id starts the actor.
{
  const Counter = Actor.define("counter", { make: Schema.Struct({ start: Schema.Number }), methods: { next: { argument: Schema.Null, result: Schema.Number } } })
  const counter = Actor.implement(Counter)({
    state: Schema.Number,
    init: ({ start }) => start,
    methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
  })
  const rt = new TestRuntime().register(counter)
  const a = rt.create(Counter)({ start: 0 }), b = rt.create(Counter)({ start: 0 }), u = Actor.upsert(Counter)({ start: 10 })
  assert.notDeepEqual(a, b)
  assert.deepEqual(u, Actor.upsert(Counter)({ start: 10 }))
  const r = [rt.invoke(a, Counter.methods.next, null), rt.invoke(a, Counter.methods.next, null), rt.invoke(b, Counter.methods.next, null), rt.invoke(u, Counter.methods.next, null)]; rt.run()
  assert.deepEqual(rt.inbox, r.map((h, i) => `${h.id} = ${[1, 2, 1, 11][i]}`))
  replays(rt, [a, b, u])

  // Inside an actor, creating is a request: its result is the new id, which
  // the invocation keeps in state (through the id Schema) and then calls.
  const Factory = Actor.define("factory", { make: Schema.Null, methods: { spawn: { argument: Schema.Number, result: Schema.Number } } })
  const factory = Actor.implement(Factory)({
    methods: {
      spawn: Child.invocation(Factory.methods.spawn, {
        state: Schema.Struct({ start: Schema.Number, made: Schema.NullOr(Actor.idSchema(Counter)) }),
        init: (start) => ({ start, made: null }),
        children: { make: Child.one(Actor.create(Counter)), next: Child.one(Counter.methods.next) },
        on: {
          start: ({ state, call }) => [call("make", { start: state.start })],
          done: {
            make: ({ state, input, call }) => input.ok ? { state: { ...state, made: input.result }, do: [call("next", null, input.result)] } : undefined,
            next: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)]
          }
        }
      })
    }
  })
  rt.register(factory)
  const f = Actor.upsert(Factory)(null)
  const s1 = rt.invoke(f, Factory.methods.spawn, 100), s2 = rt.invoke(f, Factory.methods.spawn, 100); rt.run()
  assert.deepEqual(rt.inbox.slice(-2), [`${s1.id} = 101`, `${s2.id} = 101`])
  replays(rt, [...rt.ids()])
  ok("A6 actor ids: create is fresh (by request inside actors); upsert is pure")
}

// A7. The foundation (decide / evolve / effects with a decision Schema); a
//     stopping child cannot call; a one-turn method with a result must end
//     its invocation.
{
  const Job = Actor.define("job", { make: Schema.Null, methods: { run: { argument: Schema.Null }, count: { argument: Schema.Null, result: Schema.Number }, forget: { argument: Schema.Null, result: Schema.Number } } })
  const stubborn = Core.invocation(Job.methods.run, {
    children: { x: Child.one(Llm.methods.generate) },
    decision: Schema.Literal("again"),
    decide: ({ input }) => (input._tag === "Stopping" ? "again" : undefined),
    effects: ({ call }) => [call("x", null, Actor.upsert(Llm)(null))]
  })
  const job = Actor.implement(Job)({
    methods: {
      run: stubborn,
      count: ({ serving, succeed }) => [succeed(Object.keys(serving.run).length)],
      forget: () => []
    }
  })
  const rt = new TestRuntime().register(job).register(llm)
  const j = Actor.upsert(Job)(null)
  const r = rt.invoke(j, Job.methods.run, null); rt.run()
  const c = rt.invoke(j, Job.methods.count, null); rt.run()
  rt.interrupt(r); rt.run()
  const f = rt.invoke(j, Job.methods.forget, null); rt.run()
  assert.deepEqual(rt.inbox, [`${c.id} = 1`, `${f.id} interrupted`])
  assert.deepEqual(rt.defects, [`job/upsert:null: Call while stopping at /run/${r.id}`, "job/upsert:null: method forget did not end its invocation"])
  assert.deepEqual(rt.paths(j), [])
  replays(rt, [j])
  ok("A7 foundation, stopping, and one-turn methods that must end")
}

// A8. Lexical scope and linked children: a request node deeper down emits
//     to the conversation's caller, using what the conversation provides;
//     when the linked request fails, the conversation ends (interrupted).
{
  const relay = Child.request(Transcriber.methods.transcribe, {
    uses: { caller: Fn.incoming(Voice.methods.converse) },
    on: { received: ({ input, scope, emitFor }) => [emitFor(scope.caller, input.value)] }
  })
  const voice2 = Actor.implement(Voice)({
    methods: {
      converse: Child.invocation(Voice.methods.converse, {
        state: Lang,
        init: (argument) => argument,
        children: { transcription: Child.linked(relay) },
        startWith: { transcription: (s) => ({ to: Actor.upsert(Transcriber)(null), argument: s }) },
        provides: ({ caller }) => ({ caller }),
        on: { received: ({ input, children, send }) => [send(children.transcription, input.value)] }
      })
    }
  })
  const rt = new TestRuntime().register(transcriber).register(voice2)
  const v = Actor.upsert(Voice)(null)
  const a = rt.invoke(v, Voice.methods.converse, { lang: "en" }); rt.run()
  rt.send(a, { op: "write", chunk: "hi" }); rt.send(a, { op: "write", chunk: "you" }); rt.run()
  rt.send(a, { op: "write", chunk: "%%%" }); rt.run()
  assert.deepEqual(rt.inbox, [`${a.id} "hi you"`, `${a.id} interrupted`])
  replays(rt, [v, Actor.upsert(Transcriber)(null)])
  ok("A8 scope and linked children: a linked request's end ends its parent")
}

// A9. The log really is Schema-encoded: a non-JSON state round-trips.
{
  const Stamp = Actor.define("stamp", { make: Schema.Null, methods: { at: { argument: Schema.Null, result: Schema.String } } })
  const stamp = Actor.implement(Stamp)({
    state: Schema.Struct({ at: Schema.DateTimeUtcFromString }),
    init: () => ({ at: Schema.decodeSync(Schema.DateTimeUtcFromString)("2026-12-01T00:00:00.000Z") }),
    methods: { at: ({ state, succeed }) => [succeed(String(state.at))] }
  })
  const rt = new TestRuntime().register(stamp)
  const s = Actor.upsert(Stamp)(null)
  rt.invoke(s, Stamp.methods.at, null); rt.run()
  assert.deepEqual(rt.replay(s), rt.state(s))
  ok("A9 non-JSON state round-trips through its Schema")
}

// Shem's option F scenarios (T1-T7, code/shem-invocations/test/tree.ts)
// rebuilt on effect-machine 0.32.1 (https://github.com/cevr/effect-machine).
//
// Mapping: a Shem node that holds a resource (session, stream, hold,
// question, task) is one machine actor; its children are child actors
// (`Machine.scoped(self.spawn(...))` in a state-scoped `.spawn`; see F1 for
// why `Machine.scoped` is needed) or scoped Effects (`.task`, `.spawn`,
// `.timeout`). Providers driven from outside (clock, human, llm)
// are Effect services whose resources are scoped, as the library's XState
// migration guide recommends for callback and promise actors.
import assert from "node:assert/strict"
import { Context, Data, Deferred, Effect, Queue, Schema, Stream, SubscriptionRef } from "effect"
import type { Scope } from "effect"
import { ActorSystemDefault, ActorSystemService, Event, Machine, State, collectingInspector } from "effect-machine"
import type { ActorRef, AnyInspectionEvent } from "effect-machine"

const ok = (name: string) => console.log(`ok - ${name}`)
const settle = Effect.sleep("20 millis")

// ---- Harness: the external client, a log of what providers observed, and
// sending to a named actor (the library's replacement for XState `sendTo`).
class Client extends Context.Service<Client, { readonly receive: (to: string, value: unknown) => Effect.Effect<void> }>()("Client") {}
class Log extends Context.Service<Log, { readonly note: (line: string) => Effect.Effect<void> }>()("Log") {}
const reply = (to: string, value: unknown) => Effect.flatMap(Client, (c) => c.receive(to, value))
const note = (line: string) => Effect.flatMap(Log, (l) => l.note(line))
const sendTo = <E>(id: string, event: E) =>
  Effect.flatMap(ActorSystemService, (sys) => sys.get(id)).pipe(
    Effect.flatMap((ref) => (ref._tag === "Some" ? (ref.value as ActorRef<any, E>).send(event) : Effect.void))
  )

// ---- The transcriber: one machine per stream. A write replies with a
// segment per two chunks; close flushes and ends; bad audio fails and ends.
// Replies go to whoever provided `TxOut` when the stream was spawned.
class TxOut extends Context.Service<TxOut, { readonly emit: (value: unknown) => Effect.Effect<void> }>()("TxOut") {}
const emit = (value: unknown) => Effect.flatMap(TxOut, (o) => o.emit(value))
const TxState = State({ Open: { words: Schema.Array(Schema.String) }, Done: {} })
const TxEvent = Event({ Write: { chunk: Schema.String }, Close: {} })
const transcriber = Machine.make({ state: TxState, event: TxEvent, initial: TxState.Open({ words: [] }) })
  .when(TxState.Open, TxEvent.Write, ({ event }) => event.chunk === "%%%", () => Effect.as(emit({ error: "bad-audio" }), TxState.Done))
  .on(TxState.Open, TxEvent.Write, ({ state, event }) => {
    const words = [...state.words, event.chunk]
    return words.length < 2 ? Effect.succeed(TxState.Open({ words })) : Effect.as(emit(words.join(" ")), TxState.Open({ words: [] }))
  })
  .on(TxState.Open, TxEvent.Close, ({ state }) => Effect.as(state.words.length > 0 ? emit(state.words.join(" ")) : Effect.void, TxState.Done))
  .background(({ self }) => Effect.addFinalizer(() => Effect.flatMap(SubscriptionRef.get(self.state), (s) =>
    s._tag === "Open" && s.words.length > 0 ? note(`tx discarded ${s.words.join(" ")}`) : Effect.void)))
  .final(TxState.Done)

// ---- The voice agent: one machine per session. Its live state owns a
// transcription child; it forwards writes to the child, relays the child's
// replies to its caller, and ends when the child ends.
const VoiceState = State({ Live: { id: Schema.String }, Ended: {} })
const VoiceEvent = Event({ Write: { chunk: Schema.String }, Close: {}, Segment: { value: Schema.Unknown }, StreamEnded: {} })
const voice = Machine.make({ state: VoiceState, event: VoiceEvent, initial: (id: string) => VoiceState.Live({ id }) })
  .spawn(VoiceState.Live, ({ self, state }) => Effect.gen(function* () {
    const tx = yield* Machine.scoped(self.spawn(`tx/${state.id}`, transcriber)).pipe(
      Effect.provideService(TxOut, { emit: (value) => self.send(VoiceEvent.Segment({ value })) }), Effect.orDie)
    yield* tx.awaitExit
    yield* self.send(VoiceEvent.StreamEnded)
  }))
  .on(VoiceState.Live, VoiceEvent.Write, ({ state, event }) => Effect.as(sendTo(`tx/${state.id}`, TxEvent.Write(event)), state))
  .on(VoiceState.Live, VoiceEvent.Close, ({ state }) => Effect.as(sendTo(`tx/${state.id}`, TxEvent.Close), state))
  .on(VoiceState.Live, VoiceEvent.Segment, ({ state, event }) => Effect.as(reply(state.id, event.value), state))
  .on(VoiceState.Live, VoiceEvent.StreamEnded, () => VoiceState.Ended)
  .final(VoiceState.Ended)

// ---- The clock: serves waits and answers all of them on a tick. A wait is
// a scoped Effect; interrupting it releases it at the clock.
class Clock extends Context.Service<Clock, { readonly wait: Effect.Effect<void>; readonly tick: Effect.Effect<void>; readonly live: () => number }>()("Clock") {}
const makeClock = () => {
  const waits = new Set<Deferred.Deferred<void>>()
  return Clock.of({
    wait: Effect.acquireUseRelease(Effect.tap(Deferred.make<void>(), (d) => Effect.sync(() => waits.add(d))),
      (d) => Deferred.await(d), (d) => Effect.sync(() => waits.delete(d))),
    tick: Effect.suspend(() => Effect.forEach([...waits], (d) => Deferred.succeed(d, undefined), { discard: true })),
    live: () => waits.size
  })
}

// ---- Booking: a hold per request waits on the clock; when the wait ends
// it replies, tells the root, and ends. The root counts bookings.
const BookState = State({ Running: { booked: Schema.Number } })
const BookEvent = Event({ Booked: { amount: Schema.Number } })
const booking = Machine.make({ state: BookState, event: BookEvent, initial: BookState.Running({ booked: 0 }) })
  .on(BookState.Running, BookEvent.Booked, ({ state, event }) => BookState.Running({ booked: state.booked + event.amount }))
const HoldState = State({ Waiting: { id: Schema.String, amount: Schema.Number }, Booked: { amount: Schema.Number } })
const HoldEvent = Event({ Tock: {} })
const hold = Machine.make({ state: HoldState, event: HoldEvent, initial: (i: { id: string; amount: number }) => HoldState.Waiting(i) })
  .task(HoldState.Waiting, () => Effect.flatMap(Clock, (c) => c.wait), { onSuccess: () => HoldEvent.Tock })
  .on(HoldState.Waiting, HoldEvent.Tock, ({ state }) => Effect.gen(function* () {
    yield* reply(state.id, `booked ${state.amount}`)
    yield* sendTo("booking", BookEvent.Booked({ amount: state.amount }))
    return HoldState.Booked({ amount: state.amount })
  }))
  .final(HoldState.Booked, ({ state }) => state.amount)

// ---- Human in the loop with a timeout: the question asks the human (a
// task) and races a state timeout. Whichever event comes first leaves the
// state, and leaving interrupts the other.
class HumanLeft extends Data.TaggedError("HumanLeft")<{}> {}
class Human extends Context.Service<Human, {
  readonly ask: (amount: number) => Effect.Effect<string, HumanLeft>
  readonly decide: Effect.Effect<void>; readonly leave: Effect.Effect<void>; readonly live: () => number
}>()("Human") {}
const makeHuman = () => {
  const pending = new Map<Deferred.Deferred<string, HumanLeft>, number>()
  return Human.of({
    ask: (amount) => Effect.acquireUseRelease(Effect.tap(Deferred.make<string, HumanLeft>(), (d) => Effect.sync(() => pending.set(d, amount))),
      (d) => Deferred.await(d), (d) => Effect.sync(() => pending.delete(d))),
    decide: Effect.suspend(() => Effect.forEach([...pending], ([d, amount]) => Deferred.succeed(d, amount <= 500 ? "granted" : "denied"), { discard: true })),
    leave: Effect.suspend(() => Effect.forEach([...pending.keys()], (d) => Deferred.fail(d, new HumanLeft()), { discard: true })),
    live: () => pending.size
  })
}
const AskState = State({ Asking: { id: Schema.String, amount: Schema.Number }, Done: {} })
const AskEvent = Event({ Answered: { verdict: Schema.String }, Left: {}, TimedOut: {} })
const finish = (id: string, text: string) => Effect.as(reply(id, text), AskState.Done)
const asker = Machine.make({ state: AskState, event: AskEvent, initial: (i: { id: string; amount: number }) => AskState.Asking(i) })
  .task(AskState.Asking, ({ state }) => Effect.flatMap(Human, (h) => h.ask(state.amount)),
    { name: "ask-human", onSuccess: (verdict) => AskEvent.Answered({ verdict }), onFailure: () => AskEvent.Left })
  .timeout(AskState.Asking, { duration: "50 millis", event: AskEvent.TimedOut })
  .on(AskState.Asking, AskEvent.Answered, ({ state, event }) => finish(state.id, `g1: ${event.verdict}`))
  .on(AskState.Asking, AskEvent.TimedOut, ({ state }) => finish(state.id, "timed out"))
  .on(AskState.Asking, AskEvent.Left, ({ state }) => finish(state.id, "human left"))
  .final(AskState.Done)

// ---- The LLM: serves token streams; a signal emits a token on every open
// stream. A stream is a scoped Effect resource.
class Llm extends Context.Service<Llm, { readonly stream: Stream.Stream<string>; readonly emit: Effect.Effect<void>; readonly live: () => number }>()("Llm") {}
const makeLlm = () => {
  const open = new Set<Queue.Queue<string, any>>()
  return Llm.of({
    stream: Stream.callback<string>((q) => Effect.acquireRelease(Effect.sync(() => open.add(q)), () => Effect.sync(() => open.delete(q)))),
    emit: Effect.sync(() => { for (const q of open) Queue.offerUnsafe(q, "token") }),
    live: () => open.size
  })
}

// ---- A union of stages: the task's state is a tagged union. Thinking owns
// an LLM stream; switching to Acting closes it.
const TaskState = State({ Thinking: { id: Schema.String }, Acting: { id: Schema.String, step: Schema.Number } })
const TaskEvent = Event({ Token: { value: Schema.String }, Act: {} })
const task = Machine.make({ state: TaskState, event: TaskEvent, initial: (id: string) => TaskState.Thinking({ id }) })
  .spawn(TaskState.Thinking, ({ self }) => Effect.flatMap(Llm, (l) => Stream.runForEach(l.stream, (value) => self.send(TaskEvent.Token({ value })))))
  .on(TaskState.Thinking, TaskEvent.Token, ({ state, event }) => Effect.as(reply(state.id, event.value), state))
  .on(TaskState.Thinking, TaskEvent.Act, ({ state }) => TaskState.Acting({ id: state.id, step: 1 }))

// ---- Running a scenario: an actor system, the client's inbox, the log,
// and the providers. `open` spawns one actor per request, as a client would,
// and reports `closed` to the client when the actor reaches a final state.
interface World {
  readonly inbox: string[]; readonly log: string[]
  readonly clock: Clock["Service"]; readonly human: Human["Service"]; readonly llm: Llm["Service"]
}
type Env = Client | Log | Clock | Human | Llm | ActorSystemService | Scope.Scope
const scenario = (body: (w: World) => Effect.Effect<void, any, Env>): Promise<void> => {
  const w: World = { inbox: [], log: [], clock: makeClock(), human: makeHuman(), llm: makeLlm() }
  return Effect.runPromise(body(w).pipe(
    Effect.scoped,
    Effect.provideService(Client, Client.of({ receive: (to, v) => Effect.sync(() => void w.inbox.push(`${to} ${JSON.stringify(v)}`)) })),
    Effect.provideService(Log, Log.of({ note: (line) => Effect.sync(() => void w.log.push(line)) })),
    Effect.provideService(Clock, w.clock), Effect.provideService(Human, w.human), Effect.provideService(Llm, w.llm),
    Effect.provide(ActorSystemDefault)
  ) as Effect.Effect<void>)
}
let n = 0
const open = <S extends { readonly _tag: string }, E extends { readonly _tag: string }, R, I>(
  w: World, prefix: string, machine: Machine.Machine<S, E, R, any, any, I, any>, input: (id: string) => I
) => Effect.gen(function* () {
  const id = `r${++n}`
  const sys = yield* ActorSystemService
  const ref = yield* sys.spawn(`${prefix}/${id}`, machine, { input: input(id) } as any)
  yield* Effect.forkDetach(Effect.tap(ref.awaitExit, (exit) => Effect.sync(() => { if (exit._tag === "Final") w.inbox.push(`${id} closed`) })))
  return { id, ref: ref as ActorRef<S, E> }
})
const live = (prefix: string) => Effect.map(ActorSystemService, (sys) => [...sys.actors.keys()].filter((k) => k.startsWith(prefix)))

const main = async () => {
  // T1. Closing a session closes the stream under it. The client stops its
  //     session actor; the state scope closes, which stops the child stream.
  await scenario((w) => Effect.gen(function* () {
    const s = yield* open(w, "voice", voice, (id) => id)
    yield* settle
    assert.deepEqual(yield* live("tx/"), [`tx/${s.id}`])
    yield* s.ref.send(VoiceEvent.Write({ chunk: "hello" })); yield* s.ref.send(VoiceEvent.Write({ chunk: "there" }))
    yield* s.ref.send(VoiceEvent.Write({ chunk: "again" })); yield* settle
    assert.deepEqual(w.inbox, [`${s.id} "hello there"`])
    yield* s.ref.stop
    assert.deepEqual([yield* live("voice/"), yield* live("tx/")], [[], []])
    assert.deepEqual(w.log, ["tx discarded again"])
    ok("T1 stopping a session stops the stream under it; the transcriber discards its buffer")
  }))

  // T2. Ending cascades up: bad audio ends the stream; the session hears
  //     the child's exit and ends; its caller sees the error, then the close.
  //     Graceful close flushes first, then ends the same way.
  await scenario((w) => Effect.gen(function* () {
    const a = yield* open(w, "voice", voice, (id) => id), b = yield* open(w, "voice", voice, (id) => id)
    yield* settle
    yield* a.ref.send(VoiceEvent.Write({ chunk: "%%%" })); yield* a.ref.awaitExit; yield* settle
    yield* b.ref.send(VoiceEvent.Write({ chunk: "fox" })); yield* b.ref.send(VoiceEvent.Close); yield* b.ref.awaitExit; yield* settle
    assert.deepEqual(w.inbox, [`${a.id} {"error":"bad-audio"}`, `${a.id} closed`, `${b.id} "fox"`, `${b.id} closed`])
    assert.deepEqual([yield* live("voice/"), yield* live("tx/")], [[], []])
    assert.deepEqual(w.log, []) // nothing was discarded: bad audio and close both end the stream
    ok("T2 a child's exit ends its parent; replies arrive before the close")
  }))

  // T3. Cancelling a booking stops its hold; the task waiting on the clock
  //     is interrupted, which releases the wait. The cancelled booking is
  //     never booked; the root counts the rest.
  await scenario((w) => Effect.gen(function* () {
    const sys = yield* ActorSystemService
    const commits: Array<typeof BookEvent.Type> = []
    const root = yield* sys.spawn("booking", booking, { lifecycle: { durability: { save: (c) => Effect.sync(() => void commits.push(c.event)) } } })
    const r1 = yield* open(w, "hold", hold, (id) => ({ id, amount: 300 })), r2 = yield* open(w, "hold", hold, (id) => ({ id, amount: 200 }))
    yield* settle
    assert.equal(w.clock.live(), 2)
    yield* r2.ref.stop
    assert.equal(w.clock.live(), 1)
    yield* w.clock.tick; yield* r1.ref.awaitExit; yield* settle
    assert.deepEqual(w.inbox, [`${r1.id} "booked 300"`, `${r1.id} closed`])
    assert.deepEqual(yield* root.snapshot, BookState.Running({ booked: 300 }))
    assert.deepEqual([yield* live("hold/"), w.clock.live()], [[], 0])
    // Replay: the root's committed events rebuild its state.
    assert.deepEqual(yield* Machine.replay(booking, commits), yield* root.snapshot)
    ok("T3 cancelling is stopping: the wait is interrupted with the hold; the root counts by message")
  }))

  // T4. Human in the loop, three ways.
  const hitl = (act: (w: World) => Effect.Effect<void>) => {
    let out: string[] = []
    const events: AnyInspectionEvent[] = []
    return scenario((w) => Effect.gen(function* () {
      const id = `r${++n}`
      const sys = yield* ActorSystemService
      const q = yield* sys.spawn(`asker/${id}`, asker, { input: { id, amount: 300 }, inspect: collectingInspector(events as any) })
      yield* settle
      assert.equal(w.human.live(), 1)
      yield* act(w); yield* q.awaitExit; yield* Effect.sleep("80 millis")
      assert.deepEqual([yield* live("asker/"), w.human.live()], [[], 0])
      out = w.inbox.map((x) => x.replace(id + " ", ""))
    })).then(() => ({ out, finished: events.flatMap((e: any) => e.type === "@machine.task" && e.phase !== "start" ? [`${e.taskName} ${e.phase}`] : []) }))
  }
  const human = await hitl((w) => w.human.decide)
  // Each run reports which tasks finished; the other was started and never
  // finished (state exit interrupted it). The asserts inside `hitl` check
  // that the human's pending question was released.
  assert.deepEqual(human, { out: ['"g1: granted"'], finished: ["ask-human success"] })
  const timer = await hitl(() => Effect.void)
  assert.deepEqual(timer, { out: ['"timed out"'], finished: ["$timeout:Asking success"] })
  const left = await hitl((w) => w.human.leave)
  assert.deepEqual(left, { out: ['"human left"'], finished: ["ask-human failure"] })
  ok("T4 HITL: whichever event comes first leaves the state; leaving interrupts the other")

  // T5. Switching the union's case closes the old stage's stream.
  await scenario((w) => Effect.gen(function* () {
    const t = yield* open(w, "task", task, (id) => id)
    yield* settle
    assert.equal(w.llm.live(), 1)
    yield* w.llm.emit; yield* settle
    assert.deepEqual(w.inbox, [`${t.id} "token"`])
    yield* t.ref.send(TaskEvent.Act); yield* settle
    assert.deepEqual([yield* t.ref.snapshot, w.llm.live()], [TaskState.Acting({ id: t.id, step: 1 }), 0])
    ok("T5 a state change closes the old state's stream")
  }))

  // T6. Cleanup during forced removal. A finalizer of a state scope tries
  //     four ways to start new work while its actor is being stopped.
  {
    const S = State({ Live: {}, Reopened: {} })
    const E = Event({ Reopen: {} })
    const holder = Machine.make({ state: S, event: E, initial: S.Reopened }).spawn(S.Reopened, () => Effect.flatMap(Llm, (l) => Stream.runDrain(l.stream)))
    const stubborn = (how: "send" | "spawn" | "spawn-unscoped" | "fork") => Machine.make({ state: S, event: E, initial: S.Live })
      .spawn(S.Live, ({ self }) => Effect.addFinalizer(() =>
        how === "send" ? self.send(E.Reopen)
        : how === "spawn" ? Effect.ignore(Machine.scoped(self.spawn("late", holder)))
        : how === "spawn-unscoped" ? Effect.ignore(self.spawn("late", holder))
        : Effect.asVoid(Effect.forkDetach(Effect.flatMap(Llm, (l) => Stream.runDrain(l.stream))))))
      .on(S.Live, E.Reopen, () => S.Reopened)
      .spawn(S.Reopened, () => Effect.flatMap(Llm, (l) => Stream.runDrain(l.stream)))
    const results: Record<string, { llm: number; late: boolean; exit: string }> = {}
    for (const how of ["send", "spawn", "spawn-unscoped", "fork"] as const) {
      await scenario((w) => Effect.gen(function* () {
        const sys = yield* ActorSystemService
        const a = yield* sys.spawn("s", stubborn(how))
        yield* settle
        yield* a.stop; yield* settle
        results[how] = { llm: w.llm.live(), late: sys.actors.has("late"), exit: (yield* a.awaitExit)._tag }
      }))
    }
    assert.deepEqual(results.send, { llm: 0, late: false, exit: "Stopped" })
    assert.deepEqual(results.spawn, { llm: 0, late: false, exit: "Stopped" })
    assert.deepEqual(results["spawn-unscoped"], { llm: 1, late: true, exit: "Stopped" })
    assert.deepEqual(results.fork, { llm: 1, late: false, exit: "Stopped" })
    ok("T6 stop is forced and drops events sent by cleanup, but cleanup can still start work that outlives it")
  }

  // T7. Starting a child and exiting in the same step must not leak it.
  {
    const S = State({ Starting: { id: Schema.String }, Gone: {} })
    const E = Event({ Exit: {} })
    // (a) the state that opens the stream is left by an eventless edge.
    const hasty = Machine.make({ state: S, event: E, initial: (id: string) => S.Starting({ id }) })
      .spawn(S.Starting, () => Effect.flatMap(Llm, (l) => Stream.runDrain(l.stream)))
      .immediate(S.Starting, ({ state }) => Effect.as(reply(state.id, "bye"), S.Gone))
      .final(S.Gone)
    // (b) the state spawns a child actor and asks to exit in one handler.
    const Th = State({ Thinking: {} })
    const thinking = Machine.make({ state: Th, event: E, initial: Th.Thinking })
      .spawn(Th.Thinking, () => Effect.flatMap(Llm, (l) => Stream.runDrain(l.stream)))
    const hasty2 = Machine.make({ state: S, event: E, initial: (id: string) => S.Starting({ id }) })
      .spawn(S.Starting, ({ self, state }) => Effect.gen(function* () {
        yield* Effect.orDie(Machine.scoped(self.spawn(`x/${state.id}`, thinking)))
        yield* self.send(E.Exit)
      }))
      .on(S.Starting, E.Exit, ({ state }) => Effect.as(reply(state.id, "bye"), S.Gone))
      .final(S.Gone)
    for (const m of [hasty, hasty2]) {
      await scenario((w) => Effect.gen(function* () {
        const h = yield* open(w, "h", m, (id) => id)
        yield* h.ref.awaitExit; yield* settle
        assert.deepEqual([yield* live("h/"), yield* live("x/"), w.llm.live()], [[], [], 0])
        assert.deepEqual(w.inbox, [`${h.id} "bye"`, `${h.id} closed`])
      }))
    }
    ok("T7 a child started by a state that is left at once is stopped with it")
  }
}

// ---- Findings beyond T1-T7: behavior the scenarios had to work around.
const findings = async () => {
  // F1. The documented form `self.spawn(id, m)` in a state's `.spawn` (no
  //     `Machine.scoped`) does not stop the child when the parent leaves the
  //     state, nor when the parent stops, in a shared actor system.
  const CS = State({ Running: {} })
  const child = Machine.make({ state: CS, event: Event({ Noop: {} }), initial: CS.Running })
  const PS = State({ Idle: {}, Active: {} })
  const PE = Event({ Go: {}, Back: {} })
  const parent = (scoped: boolean) => Machine.make({ state: PS, event: PE, initial: PS.Idle })
    .on(PS.Idle, PE.Go, () => PS.Active).on(PS.Active, PE.Back, () => PS.Idle)
    .spawn(PS.Active, ({ self }) => Effect.orDie(Effect.asVoid(scoped ? Machine.scoped(self.spawn("c", child)) : self.spawn("c", child))))
  const alive: Record<string, boolean[]> = {}
  for (const scoped of [false, true]) {
    const runs: boolean[] = []
    for (const leave of ["exit state", "stop parent"]) {
      await scenario(() => Effect.gen(function* () {
        const sys = yield* ActorSystemService
        const p = yield* sys.spawn("p", parent(scoped))
        yield* p.send(PE.Go); yield* settle
        assert.ok(sys.actors.has("c"))
        if (leave === "exit state") yield* p.send(PE.Back)
        else yield* p.stop
        yield* settle
        runs.push(sys.actors.has("c"))
      }))
    }
    alive[scoped ? "scoped" : "documented"] = runs
  }
  assert.deepEqual(alive, { documented: [true, true], scoped: [false, false] })
  ok("F1 finding: a child from plain self.spawn outlives its state and its parent; Machine.scoped fixes it")

  // F2. Writes sent right after a session is spawned reach its child: state
  //     Effects start eagerly, so the child exists before the first event.
  await scenario((w) => Effect.gen(function* () {
    const s = yield* open(w, "voice", voice, (id) => id)
    yield* s.ref.send(VoiceEvent.Write({ chunk: "too" })); yield* s.ref.send(VoiceEvent.Write({ chunk: "soon" })); yield* settle
    assert.deepEqual(w.inbox, [`${s.id} "too soon"`])
  }))
  ok("F2 finding: writes sent at once reach the state-owned child (no open round trip)")
}

await main()
await findings()

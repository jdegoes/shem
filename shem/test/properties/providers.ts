/**
 * Property suite: providers against each other. Random sequences of
 * operations over a small fixed actor set (a counter with a streaming
 * method, a method that receives, timers, modes, a hanging method; a parent
 * that creates children; creation from Effect code; submission and
 * re-attachment by receipt) run on memory, on SQLite (with restarts), on
 * TestRuntime, and through `Http.provider` in front of `Http.handler`
 * (creation, receipts and the method that receives too, ticket 5); each
 * provider's observable outcomes and final state must be the reference
 * model's (a few lines of plain code), so they agree with each other. A
 * failing sequence is shrunk (operations removed, values simplified).
 *
 * Listing (ticket 65): after a sequence, each actor type's live actors, as
 * the provider lists them (memory, SQLite, and `GET /<actor>` through
 * `Http.handler` with an inspection verifier), are the ones the sequence
 * brought to life, once each, in key order, with `created` no later than
 * `active`; paged by a random `limit`, following `next` loses and repeats
 * nothing; and listing changes no snapshot (SQLite: the store's rows, byte
 * for byte).
 *
 * Inspection (ticket 66): after a sequence, each counter the sequence
 * brought to life, as the provider's `inspect` (or `GET /<actor>/<key>`)
 * shows it, holds the model's final state (as its Schema encodes it), no
 * mode and no open request; a counter it never called is missing (404) and
 * stays so; inspecting twice shows the same document; and inspecting changes
 * no snapshot (SQLite: the store's rows, byte for byte).
 *
 * Kept calls (ticket 67): after a sequence and a few calls triggered an
 * hour ahead, the calls the provider keeps (memory, SQLite, and `GET
 * /?calls` through `Http.handler`) are, pending, exactly those timed calls
 * (each to its counter's bump, due when asked, with its idempotency key),
 * each in its counter's listing and none in the whole application's,
 * which says they are listed one actor at a time (decision 562), and,
 * ended, one receipt per submit, its end a result; paged by a random
 * `limit`, following `next` lists each once, in order; and listing changes
 * nothing (the next listing is the same; SQLite: the store's rows, byte
 * for byte).
 *
 * Following (ticket 68): with a follower subscribed throughout (memory's
 * `ShemProvider.events`, and `GET /?events` through `Http.handler`), a
 * sequence gives the model's outcomes and final state, as without one, so
 * following changes nothing; and the follower saw each `add` called as an
 * invoke of `add` to its counter followed by that handle's end.
 *
 * Cancelling (ticket 70): a submitted call cancelled at every point of its
 * life, each class checked on every run (at once after its submission,
 * before its turn where the provider has not applied it; mid-turn, a method
 * that never ends; mid-stream, after its elements; parked on a request, a
 * long nap's timer; after its end; a handle never submitted; each with a
 * restart before the cancel and without), then in random sequences among the
 * other operations, on memory, SQLite and `Http.provider`: the outcome is the
 * model's. The law: a running call's cancel answers `cancelled: true` and
 * an interrupted end, an attachment waiting ends interrupted (with the
 * elements it had), the actor serves it no more once cancel has answered,
 * a second cancel answers `cancelled: false` with the same end, and every
 * later attach answers interrupted; an ended call's cancel answers its end
 * (`cancelled: false`) and its attach still does; a handle never submitted
 * answers `{cancelled: false, end: {interrupted: true}}`.
 *
 * Timed triggers cancelled (ticket 71), each class on every run and then at
 * random (delays, a restart between or not) on memory, SQLite and
 * `Http.provider`: a pending timer's cancel answers `{cancelled: true}` and
 * its call never runs, past its time and across a restart (before the cancel
 * or after it); a fired one's answers `{cancelled: false}` and its call's
 * effect stands; a cancelled one's second cancel answers false; an id never
 * made (or another method's, another actor's) answers false and leaves every
 * pending timer alone; and a cancel raced against the firing (the time and
 * the cancel a few milliseconds apart, either first) answers true exactly
 * when the call never ran.
 *
 * Operations a provider documents it does not offer are left out on it, not
 * failed: TestRuntime has no receipts or triggerAts ("Durability lives in
 * providers, not here"); a restart is SQLite's.
 */
import { Arbitrary, Effect, Exit, Fiber, Layer, Schema, Scope, Stream } from "effect"
import * as Ch from "effect/Channel"
import { rmSync, mkdirSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Fn, Http, Idempotency, Invocation, ShemProvider, TestRuntime, Timer, Call, Method } from "../../src/shem/index.js"
import { callPageFrom, isUnsupported } from "../../src/shem/Provider.js"
import { elementOf, fail, finish, inContext, int, oneOf, property, runs, same, show } from "./common.js"
import { tempDir } from "../temp.js"

// ---------------------------------------------------------------- the actors

const Double = Fn.define("pdouble", { argument: { n: Schema.Number }, result: Schema.Number })
const Negate = Fn.define("pnegate", { argument: { n: Schema.Number }, result: Schema.Number })
const Counter = Actor.define("pcounter", {
  make: { k: Schema.String },
  methods: {
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    bump: { argument: { by: Schema.Number } },
    get: { result: Schema.Struct({ value: Schema.Number, ops: Schema.Number }) },
    hang: { result: Schema.Number },
    open: { result: Schema.Number },
    ticks: { argument: { n: Schema.Number }, emits: Schema.Number, result: Schema.String },
    drip: { argument: { n: Schema.Number }, emits: Schema.Number, result: Schema.String },
    feed: { receives: Schema.Number, emits: Schema.Number, result: Schema.Number },
    nap: { argument: { ms: Schema.Number }, result: Schema.Number },
    pick: { argument: { which: Schema.Literals(["dbl", "neg"]), n: Schema.Number }, result: Schema.Number }
  }
})
const State = Schema.Struct({ value: Schema.Number, ops: Schema.Number })
const counter = Actor.implement(Counter)({
  state: State,
  on: { start: () => ({ state: { value: 0, ops: 0 } }) },
  methods: {
    add: ({ state, argument, succeed }) => ({ state: { value: state.value + argument.by, ops: state.ops + 1 }, do: [succeed(state.value + argument.by)] }),
    bump: ({ state, argument }) => ({ state: { value: state.value + argument.by, ops: state.ops + 1 } }),
    get: ({ state, succeed }) => [succeed(state)],
    hang: Method.implement(Counter.methods.hang)({}),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hang).length + Object.keys(serving.drip).length + Object.keys(serving.nap).length)],
    // (n elements, then never ending: a stream cancelled mid-way, ticket 70)
    drip: Method.implement(Counter.methods.drip)({ on: { start: ({ argument: state, emit }) => Array.from({ length: state.n }, (_, i) => emit(i + 1)) } }),
    ticks: Method.implement(Counter.methods.ticks)({ on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.n }, (_, i) => emit(i + 1)), succeed("done")] } }),
    // (each element sent, but 0, emitted times ten and added up; 0 ends it with the sum)
    feed: Method.implement(Counter.methods.feed)({
      state: Schema.Number,
      on: { start: () => ({ state: 0 }), received: ({ state, element, emit, succeed }) => element === 0 ? [succeed(state)] : { state: state + element, do: [emit(element * 10)] } }
    }),
    nap: Method.implement(Counter.methods.nap)({
      calls: { wait: Call.one(Timer.Sleep) },
      on: { start: ({ argument: state, request }) => [request.wait({ millis: state.ms })], response: { wait: ({ argument: state, succeed }) => [succeed(state.ms)] } }
    }),
    pick: Method.implement(Counter.methods.pick)({
      modes: { dbl: Double, neg: Negate },
      on: {
        start: ({ argument: state, enter }) => [state.which === "dbl" ? enter("dbl", { n: state.n }) : enter("neg", { n: state.n })],
        response: { dbl: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : Number.NaN)],
      neg: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : Number.NaN)] }
      }
    })
  }
})
const Kid = Actor.define("pkid", { make: { start: Schema.Number }, methods: { value: { result: Schema.Number } } })
const kid = Actor.implement(Kid)({ state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) }, methods: { value: ({ state, succeed }) => [succeed(state * 10)] } })
const Parent = Actor.define("pparent", { make: { k: Schema.String }, methods: { spawn: { argument: { start: Schema.Number }, result: Schema.Number } } })
const parent = Actor.implement(Parent)({
  methods: {
    spawn: Method.implement(Parent.methods.spawn)({
      calls: { mk: Call.one(Actor.create(Kid)), val: Call.one(Kid.methods.value) },
      on: {
        start: ({ argument: state, request }) => [request.mk({ start: state.start })],
        response: {
          mk: ({ response, request, succeed }) => Exit.isSuccess(response) ? [request.val(undefined, response.value)] : [succeed(-1)],
          val: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)]
        }
      }
    })
  }
})
const double = Fn.implement(Double)(({ n }) => Effect.succeed(2 * n))
const negate = Fn.implement(Negate)(({ n }) => Effect.succeed(-n))
const hosted = Layer.mergeAll(ShemProvider.host(counter).pipe(Layer.provide(Layer.merge(double, negate))), ShemProvider.host(parent), ShemProvider.host(kid))

// ---------------------------------------------------------------- operations and the model

type K = "a" | "b"
type Op =
  | { readonly op: "add"; readonly k: K; readonly by: number }
  | { readonly op: "bump"; readonly k: K; readonly by: number }
  | { readonly op: "get"; readonly k: K }
  | { readonly op: "create"; readonly start: number }
  | { readonly op: "spawn"; readonly k: K; readonly start: number }
  | { readonly op: "ticks"; readonly k: K; readonly n: number; readonly take: number }
  /** `feed` sent `xs` and then 0, which ends it */
  | { readonly op: "feed"; readonly k: K; readonly xs: ReadonlyArray<number> }
  | { readonly op: "nap"; readonly k: K; readonly ms: number }
  | { readonly op: "pick"; readonly k: K; readonly which: "dbl" | "neg"; readonly n: number }
  | { readonly op: "hang"; readonly k: K }
  | { readonly op: "restart" }
  /** `add` submitted (a receipt), a restart between or not, then re-attached by its receipt */
  | { readonly op: "submit"; readonly k: K; readonly by: number; readonly restart: boolean }
  /** `bump` triggered a little later, a restart between or not, then awaited until it shows */
  | { readonly op: "triggerAt"; readonly k: K; readonly by: number; readonly restart: boolean }
  /** a submitted call cancelled (ticket 70) at a point of its life (`At`), a restart between its submission and the
   *  cancel or not; cancelled twice, then attached */
  | { readonly op: "cancel"; readonly k: K; readonly at: At; readonly by: number; readonly n: number; readonly restart: boolean }
/** Where in a call's life a cancel comes: at once after its submission (before its turn, where the provider has not
 *  yet applied it), mid-turn (a method that never ends), mid-stream (after `n` elements), parked on a request (a
 *  long nap's timer), after its end (an `add`, attached first), or for a handle never submitted. */
type At = "before" | "mid" | "stream" | "parked" | "after" | "unknown"
const ATS: ReadonlyArray<At> = ["before", "mid", "stream", "parked", "after", "unknown"]
const key = elementOf<K>(["a", "b"])
const opArb: Arbitrary.Arbitrary<Op> = oneOf<Op>(
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5) }), (x): Op => ({ op: "add", ...x })),
  Arbitrary.map(key, (k): Op => ({ op: "get", k })),
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5) }), (x): Op => ({ op: "bump", ...x })),
  Arbitrary.map(int(0, 3), (start): Op => ({ op: "create", start })),
  Arbitrary.map(Arbitrary.all({ k: key, start: int(0, 3) }), (x): Op => ({ op: "spawn", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, n: int(0, 4), take: int(1, 5) }), (x): Op => ({ op: "ticks", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, xs: Arbitrary.array(int(1, 4), { maxLength: 3 }) }), (x): Op => ({ op: "feed", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, ms: int(0, 20) }), (x): Op => ({ op: "nap", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, which: elementOf(["dbl", "neg"] as const), n: int(-3, 3) }), (x): Op => ({ op: "pick", ...x })),
  Arbitrary.map(key, (k): Op => ({ op: "hang", k })),
  Arbitrary.Constant<Op>({ op: "restart" }),
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5), restart: elementOf([false, true]) }), (x): Op => ({ op: "submit", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5), restart: elementOf([false, true]) }), (x): Op => ({ op: "triggerAt", ...x })))
const sequences = Arbitrary.array(opArb, { minLength: 1, maxLength: 12 })

/** What an operation answers, and the final state, as plain JSON-able values. */
type Outcome = unknown
/** The reference: a few lines of plain code. */
const modelRun = (ops: ReadonlyArray<Op>): { readonly outcomes: ReadonlyArray<Outcome>; readonly final: Outcome } => {
  const st: Record<K, { value: number; ops: number }> = { a: { value: 0, ops: 0 }, b: { value: 0, ops: 0 } }
  const outcomes = ops.map((o): Outcome => {
    switch (o.op) {
      case "add": case "submit": st[o.k] = { value: st[o.k].value + o.by, ops: st[o.k].ops + 1 }; return st[o.k].value
      case "triggerAt": st[o.k] = { value: st[o.k].value + o.by, ops: st[o.k].ops + 1 }; return "fired"
      case "cancel": {
        // (the law: once cancel has answered, every attach answers interrupted, unless the call had ended first)
        const cancelled = { cancelled: true, end: { interrupted: true } }, none = { cancelled: false, end: { interrupted: true } }
        if (o.at === "after") {
          st[o.k] = { value: st[o.k].value + o.by, ops: st[o.k].ops + 1 }
          const ended = { cancelled: false, end: { result: st[o.k].value } }
          return { first: ended, second: ended, attach: { result: st[o.k].value } }
        }
        // (a handle never submitted: nothing to cancel, and no record to attach to, ticket 32)
        if (o.at === "unknown") return { first: none, second: none, attach: "ReceiptNotFound" }
        const elements = Array.from({ length: o.n }, (_, i) => i + 1)
        if (o.at === "stream") return { waiting: { elements, end: "interrupted" }, first: cancelled, second: none, attach: { elements, end: "interrupted" }, open: 0 }
        return { ...(o.at === "before" ? {} : { waiting: "interrupted" }), first: cancelled, second: none, attach: "interrupted", open: 0 }
      }
      case "bump": st[o.k] = { value: st[o.k].value + o.by, ops: st[o.k].ops + 1 }; return "sent"
      case "get": return { ...st[o.k] }
      case "create": case "spawn": return o.start * 10
      case "ticks": return o.take > o.n ? { elements: Array.from({ length: o.n }, (_, i) => i + 1), result: "done" } : { elements: Array.from({ length: o.take }, (_, i) => i + 1), result: "stopped" }
      case "feed": return { elements: o.xs.map((x) => x * 10), result: o.xs.reduce((a, b) => a + b, 0) }
      case "nap": return o.ms
      case "pick": return o.which === "dbl" ? 2 * o.n : -o.n
      case "hang": return { open: 0 }
      case "restart": return "restarted"
    }
  })
  return { outcomes, final: { a: { ...st.a }, b: { ...st.b } } }
}
/** The ops count each counter should show after the operations so far (a trigger is awaited until it shows). */
const opsAfter = (ops: ReadonlyArray<Op>, k: K) => ops.filter((o) => (o.op === "add" || o.op === "bump" || o.op === "submit" || o.op === "triggerAt" || (o.op === "cancel" && o.at === "after")) && o.k === k).length

// ---------------------------------------------------------------- drivers

/** A provider, as the suite drives it: run an operation (the ones before it, for what a trigger awaits). */
interface Driver {
  readonly name: string
  readonly run: (op: Op, before: ReadonlyArray<Op>) => Effect.Effect<Outcome | typeof SKIP>
  /** Whether it offers an operation (one it documents it does not is left out of the sequence, and the model's) */
  readonly offers: (op: Op) => boolean
  readonly close: Effect.Effect<void>
  /** One page of an actor type's live actors (ticket 65), as the provider's `list` (or the route) answers it. */
  readonly list?: (actor: string, limit: number, after: string | undefined) => Effect.Effect<unknown>
  /** The store's rows, as text (SQLite): what listing must leave as it was. */
  readonly dump?: () => string
  /** One actor as the provider's `inspect` (or the route) shows it (ticket 66): its document, or "missing" (404). */
  readonly inspect?: (actor: string, key: string) => Effect.Effect<unknown>
  /** A page of the calls it keeps (ticket 67), as the provider's `calls` and the router's page (or the route) give it. */
  // (`k`: one counter's calls, its timed calls among them; else the whole application's, which lists no actor's timed
  // calls, decision 562)
  readonly calls?: (state: "pending" | "ended" | "all", limit: number, after: string | undefined, k?: K) => Effect.Effect<unknown>
  /** A counter's bump triggered at a time, with an idempotency key, through the driver's client. */
  readonly triggerAt?: (k: K, by: number, at: Date, key: string) => Effect.Effect<void>
  /** What a follower subscribed from the start has seen (ticket 68), where the driver follows. */
  readonly followed?: () => ReadonlyArray<Seen>
  /** Timed triggers (ticket 71): a counter's bump at a time (its reference), a reference cancelled, a counter read, and
   *  a restart where the provider has one. */
  readonly timers?: {
    readonly at: (k: K, by: number, at: Date) => Effect.Effect<unknown>
    readonly cancel: (ref: unknown) => Effect.Effect<unknown>
    readonly get: (k: K) => Effect.Effect<{ value: number; ops: number }>
    readonly restart?: Effect.Effect<void>
  }
}
/** An event a follower saw: the actor (`<type>/<key>`, or type and key apart from the route), its wire, method, handle. */
interface Seen { readonly actor: string; readonly key?: string; readonly wire: string; readonly method?: string; readonly handle?: string }
const SKIP = Symbol("skip")
const STOP = { stop: true } as const
const failure = (e: unknown) => `failed: ${String(e).split("\n")[0]!.slice(0, 200)}`

type CounterClient = {
  add: ((a: { by: number }) => Effect.Effect<number>) & { submit: (a: { by: number }) => Effect.Effect<unknown> }
  bump: ((a: { by: number }) => Effect.Effect<void>) & { trigger: (a: { by: number }) => Effect.Effect<void> }
  get: () => Effect.Effect<{ value: number; ops: number }>; hang: () => Effect.Effect<number>; open: () => Effect.Effect<number>
  ticks: (a: { n: number }) => Ch.Channel<number, never, string>; feed: () => Ch.Channel<number, never, number, number>; nap: (a: { ms: number }) => Effect.Effect<number>; pick: (a: { which: "dbl" | "neg"; n: number }) => Effect.Effect<number>
}
/** A receipt, as submit gives it and cancel and attach take it (ticket 70). */
interface Receipt { readonly actor: { readonly actor: string; readonly key: string }; readonly method: string; readonly handle: string }
/** A receipt's call attached and run to its end: an Effect's result (`{result}`) or "interrupted"; a stream's elements
 *  (also pushed to `got` as they come) and its end; anything else, why. */
const attachedOutcome = (call: unknown, got: Array<number> = []): Effect.Effect<unknown> => {
  // (a receipt with no record kept fails with ReceiptNotFound, ticket 32: said by its tag)
  const endOf = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? { result: e.value } : Exit.hasInterrupts(e) ? "interrupted"
    : e.cause.reasons.some((r) => r._tag === "Fail" && (r as { error?: { _tag?: unknown } }).error?._tag === "ReceiptNotFound") ? "ReceiptNotFound" : failure(e.cause)
  if (Effect.isEffect(call)) return Effect.map(Effect.exit(call as Effect.Effect<unknown, unknown>), endOf)
  return Effect.map(Effect.exit(Ch.runForEach(call as Ch.Channel<number, unknown, unknown>, (x: number) => Effect.sync(() => { got.push(x) }))), (e) => ({ elements: [...got], end: Exit.isSuccess(e) ? { result: e.value } : Exit.hasInterrupts(e) ? "interrupted" : failure(e.cause) }))
}
/** Operations through Effect clients (memory, SQLite, Http.provider), given how to reach each actor. */
const clientOps = (reach: {
  readonly counter: (k: K) => Effect.Effect<CounterClient>
  readonly spawn: (k: K, start: number) => Effect.Effect<number>
  readonly create?: (start: number) => Effect.Effect<number>
  readonly trigger: (k: K, by: number) => Effect.Effect<void>
  readonly sleep: (ms: number) => Effect.Effect<void>
  readonly restart?: Effect.Effect<void>
  /** submit, and re-attach by the receipt (absent where the provider has no receipts) */
  readonly submit?: (k: K, by: number) => Effect.Effect<unknown>
  readonly attach?: (receipt: unknown) => Effect.Effect<number>
  /** trigger a call at a time (absent where the provider cannot) */
  readonly triggerAt?: (k: K, by: number, at: Date) => Effect.Effect<unknown>
  /** ticket 70: a method submitted (its receipt), attached and run to its end (`attached`), and cancelled */
  readonly submitted?: (k: K, method: "add" | "hang" | "drip" | "nap", argument: unknown) => Effect.Effect<Receipt>
  readonly attached?: (receipt: Receipt, got?: Array<number>) => Effect.Effect<unknown>
  readonly cancel?: (receipt: Receipt) => Effect.Effect<unknown>
}) => Object.assign((o: Op, before: ReadonlyArray<Op>): Effect.Effect<Outcome | typeof SKIP> => Effect.gen(function* () {
  switch (o.op) {
    case "add": return yield* (yield* reach.counter(o.k)).add({ by: o.by })
    case "bump": {
      yield* reach.trigger(o.k, o.by)
      // (fire and forget: awaited until the counter shows it, or 3 seconds)
      const want = opsAfter([...before, o], o.k)
      const c = yield* reach.counter(o.k)
      for (let i = 0; i < 300 && (yield* c.get()).ops < want; i++) yield* reach.sleep(10)
      return "sent"
    }
    case "get": return yield* (yield* reach.counter(o.k)).get()
    case "create": return reach.create ? yield* reach.create(o.start) : SKIP
    case "spawn": return yield* reach.spawn(o.k, o.start)
    case "ticks": {
      const got: Array<number> = []
      const r = yield* Effect.exit(Ch.runForEach((yield* reach.counter(o.k)).ticks({ n: o.n }), (x: number) => { got.push(x); return got.length >= o.take ? Effect.fail(STOP) : Effect.void }))
      if (Exit.isSuccess(r)) return { elements: got, result: "done" }
      return Exit.findErrorOption(r)._tag === "Some" && (Exit.findErrorOption(r) as { value: unknown }).value === STOP ? { elements: got, result: "stopped" } : failure(r.cause)
    }
    case "feed": {
      const got: Array<number> = []
      const result = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([...o.xs, 0]), (yield* reach.counter(o.k)).feed()), (x: number) => Effect.sync(() => { got.push(x) }))
      return { elements: got, result }
    }
    case "nap": return yield* (yield* reach.counter(o.k)).nap({ ms: o.ms })
    case "pick": return yield* (yield* reach.counter(o.k)).pick({ which: o.which, n: o.n })
    case "hang": {
      const c = yield* reach.counter(o.k)
      const f = yield* Effect.forkChild(c.hang())
      yield* reach.sleep(10)
      yield* Fiber.interrupt(f)
      // (the invocation ends in the actor too: awaited, or 3 seconds)
      let open = yield* c.open()
      for (let i = 0; i < 300 && open !== 0; i++) { yield* reach.sleep(10); open = yield* c.open() }
      return { open }
    }
    case "restart": if (reach.restart) yield* reach.restart; return "restarted"
    case "submit": {
      if (!reach.submit || !reach.attach) return SKIP
      const receipt = yield* reach.submit(o.k, o.by)
      if (o.restart && reach.restart) yield* reach.restart
      // (its end is long recorded or comes at once: a second is plenty)
      return yield* Effect.timeout(reach.attach(receipt), "1 second")
    }
    case "cancel": {
      if (!reach.submitted || !reach.attached || !reach.cancel) return SKIP
      const c = yield* reach.counter(o.k)
      const id = { actor: "pcounter", key: `arg:${JSON.stringify({ k: o.k })}` }
      if (o.at === "unknown") {
        const r: Receipt = { actor: id, method: "hang", handle: "never-submitted" }
        return { first: yield* reach.cancel(r), second: yield* reach.cancel(r), attach: yield* reach.attached(r) }
      }
      if (o.at === "after") {
        const r = yield* reach.submitted(o.k, "add", { by: o.by })
        yield* reach.attached(r)
        if (o.restart && reach.restart) yield* reach.restart
        return { first: yield* reach.cancel(r), second: yield* reach.cancel(r), attach: yield* reach.attached(r) }
      }
      const r = yield* (o.at === "stream" ? reach.submitted(o.k, "drip", { n: o.n }) : o.at === "parked" ? reach.submitted(o.k, "nap", { ms: 600_000 }) : reach.submitted(o.k, "hang", undefined))
      if (o.at === "before") {
        const first = yield* reach.cancel(r)
        return { first, second: yield* reach.cancel(r), attach: yield* reach.attached(r), open: yield* c.open() }
      }
      if (o.restart && reach.restart) yield* reach.restart
      // (an attachment waiting as it is cancelled; for a stream, once it has the call's elements)
      const got: Array<number> = []
      const waiting = yield* Effect.forkChild(reach.attached(r, got))
      if (o.at === "stream") for (let i = 0; i < 300 && got.length < o.n; i++) yield* reach.sleep(10)
      else yield* reach.sleep(10)
      const first = yield* reach.cancel(r)
      return { waiting: yield* Fiber.join(waiting), first, second: yield* reach.cancel(r), attach: yield* reach.attached(r), open: yield* c.open() }
    }
    case "triggerAt": {
      if (!reach.triggerAt) return SKIP
      yield* reach.triggerAt(o.k, o.by, new Date(Date.now() + 30))
      if (o.restart && reach.restart) yield* reach.restart
      const want = opsAfter([...before, o], o.k)
      const c = yield* reach.counter(o.k)
      let n = (yield* c.get()).ops
      for (let i = 0; i < 300 && n < want; i++) { yield* reach.sleep(10); n = (yield* c.get()).ops }
      return n === want ? "fired" : `not fired after 3 seconds (ops ${n}, want ${want})`
    }
  }
}).pipe(Effect.timeout("3 seconds"), Effect.catchCause((cause) => Effect.succeed(failure(cause)))), {
  offers: (o: Op) => o.op === "create" ? reach.create !== undefined : o.op === "submit" ? reach.submit !== undefined && reach.attach !== undefined
    : o.op === "triggerAt" ? reach.triggerAt !== undefined : o.op === "cancel" ? reach.cancel !== undefined : true
})

/** A provider over a Layer of the hosted actors (memory or SQLite), rebuilt for a restart. */
const layered = (name: string, platform: () => Layer.Layer<ShemProvider.ShemProvider>, restarts: boolean, dump?: () => string, follow = false): Effect.Effect<Driver> => Effect.gen(function* () {
  let scope = yield* Scope.make()
  const build = () => Layer.buildWithScope(hosted.pipe(Layer.provideMerge(platform())) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<A>
  // (a follower subscribed from the start, in the provider's scope: ticket 68)
  const seen: Array<Seen> = []
  if (follow) {
    const f = Effect.runFork(inCtx(Stream.runForEach(ShemProvider.events, (e) => Effect.sync(() => { seen.push(e) }))))
    yield* Scope.addFinalizer(scope, Fiber.interrupt(f))
    yield* Effect.yieldNow
  }
  const restart = restarts ? Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() }) : undefined
  const run = clientOps({
    counter: (k) => Effect.succeed(inContext(Actor.client(Counter)({ k }), inCtx)) as never,
    spawn: (k, start) => inCtx(Actor.client(Parent)({ k }).spawn({ start })),
    create: (start) => inCtx(Effect.flatMap(Actor.create(Kid)({ start }), (c) => c.value())),
    trigger: (k, by) => inCtx(Actor.client(Counter)({ k }).bump.trigger({ by })),
    submit: (k, by) => inCtx(Actor.client(Counter)({ k }).add.submit({ by })),
    attach: (receipt) => inCtx(Effect.flatMap(Invocation.attach(Counter)(receipt as never), (call) => call as Effect.Effect<number>)),
    triggerAt: (k, by, at) => inCtx(Actor.client(Counter)({ k }).bump.triggerAt(at, { by })),
    submitted: (k, method, argument) => inCtx((Actor.client(Counter)({ k })[method] as unknown as { submit: (a: unknown) => Effect.Effect<Receipt> }).submit(argument)),
    attached: (receipt, got) => inCtx(Effect.flatMap(Invocation.attach(Counter)(receipt as never), (call) => attachedOutcome(call, got))),
    cancel: (receipt) => inCtx(Invocation.cancel(Counter)(receipt as never)),
    sleep: (ms) => Effect.sleep(ms),
    ...(restart !== undefined ? { restart } : {})
  })
  const timers = {
    at: (k: K, by: number, at: Date) => inCtx(Actor.client(Counter)({ k }).bump.triggerAt(at, { by })),
    cancel: (ref: unknown) => inCtx(Invocation.cancelTimer(ref as never)),
    get: (k: K) => inCtx(Actor.client(Counter)({ k }).get()),
    ...(restart !== undefined ? { restart } : {})
  }
  const list = (actor: string, limit: number, after: string | undefined) =>
    inCtx(Effect.flatMap(Effect.service(ShemProvider.ShemProvider), (p): Effect.Effect<unknown> => p.list === undefined ? Effect.succeed("no list") : p.list(actor, after === undefined ? { limit } : { limit, after })))
  const inspect = (actor: string, key: string) =>
    inCtx(Effect.flatMap(Effect.service(ShemProvider.ShemProvider), (p): Effect.Effect<unknown> => p.inspect === undefined ? Effect.succeed("no inspect") : Effect.map(p.inspect(actor, key), (d) => d ?? "missing")))
  const calls = (state: "pending" | "ended" | "all", limit: number, after: string | undefined, k?: K) => {
    const scope = k === undefined ? {} : { actor: "pcounter", key: `arg:${JSON.stringify({ k })}` }
    return inCtx(Effect.flatMap(Effect.service(ShemProvider.ShemProvider), (p): Effect.Effect<unknown> => p.calls === undefined ? Effect.succeed("no calls")
      : Effect.map(p.calls(scope), (all) => isUnsupported(all) ? all : callPageFrom(all, { scope, state, kinds: [], limit, ...(after === undefined ? {} : { after }) }))))
  }
  const triggerAt = (k: K, by: number, at: Date, key: string) => inCtx(Actor.client(Counter)({ k }).bump.triggerAt(at, { by }).pipe(Idempotency.withIdempotencyKey(key)))
  return { name, run, offers: run.offers, close: Effect.suspend(() => Scope.close(scope, Exit.void)), list, inspect, calls, triggerAt, timers, ...(dump === undefined ? {} : { dump }),
    ...(follow ? { followed: () => seen } : {}) }
})
const memoryDriver = layered("memory", () => ShemProvider.memory, false)
const memoryFollowed = layered("memory, followed", () => ShemProvider.memory, false, undefined, true)
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const sqliteDriver = Effect.suspend(() => {
  const dir = tempDir(join(scratch, "shem-sqlite-"))
  const file = join(dir, "shem.db")
  const dump = () => {
    const db = new DatabaseSync(file, { readOnly: true })
    const rows = db.prepare("select id, snapshot, created, active from shem_actors order by id").all()
    db.close()
    return JSON.stringify(rows)
  }
  return Effect.map(layered("SQLite", () => ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(file))), true, dump),
    (d): Driver => ({ ...d, close: Effect.andThen(d.close, Effect.sync(() => rmSync(dir, { recursive: true, force: true }))) }))
})
/** Http.provider in front of Http.handler (hosted on memory); `follow`: with `GET /?events` read from the start. */
const httpOf = (follow: boolean): Effect.Effect<Driver> => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const server = yield* Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemProvider.memory)) as unknown as Layer.Layer<never>, scope)
  // (with an inspection verifier that accepts every request: the listing's route, ticket 65)
  const handle = yield* Effect.provide(Http.handler(Counter, Parent, Kid, { inspection: () => Effect.succeed(true) }) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, server) as Effect.Effect<(r: Request) => Promise<Response>>
  const client = yield* Layer.buildWithScope(ShemProvider.remote({ actors: [Counter, Parent, Kid] }).pipe(
    Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as unknown as Layer.Layer<never>, scope)
  const inClient = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, client) as Effect.Effect<A>
  const run = clientOps({
    counter: (k) => Effect.succeed(inContext(Actor.client(Counter)({ k }), inClient)) as never,
    spawn: (k, start) => inClient(Actor.client(Parent)({ k }).spawn({ start })),
    // (creation, receipts and the method that receives through HTTP too, ticket 5; its trigger and triggerAt are kept by
    // the server, tickets 21 and 25)
    create: (start) => inClient(Effect.flatMap(Actor.create(Kid)({ start }), (c) => c.value())),
    submit: (k, by) => inClient(Actor.client(Counter)({ k }).add.submit({ by })),
    attach: (receipt) => inClient(Effect.flatMap(Invocation.attach(Counter)(receipt as never), (call) => call as Effect.Effect<number>)),
    trigger: (k, by) => inClient(Actor.client(Counter)({ k }).bump.trigger({ by })),
    triggerAt: (k, by, at) => inClient(Actor.client(Counter)({ k }).bump.triggerAt(at, { by })),
    submitted: (k, method, argument) => inClient((Actor.client(Counter)({ k })[method] as unknown as { submit: (a: unknown) => Effect.Effect<Receipt> }).submit(argument)),
    attached: (receipt, got) => inClient(Effect.flatMap(Invocation.attach(Counter)(receipt as never), (call) => attachedOutcome(call, got))),
    cancel: (receipt) => inClient(Invocation.cancel(Counter)(receipt as never)),
    sleep: (ms) => Effect.sleep(ms)
  })
  const list = (actor: string, limit: number, after: string | undefined) => Effect.promise(async () => {
    const r = await handle(new Request(`http://shem.test/${actor}?limit=${limit}${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`))
    return r.status === 200 ? await r.json() : `${r.status} ${await r.text()}`
  })
  const inspect = (actor: string, key: string) => Effect.promise(async () => {
    const r = await handle(new Request(`http://shem.test/${actor}/${encodeURIComponent(key)}`))
    return r.status === 200 ? await r.json() : r.status === 404 ? "missing" : `${r.status} ${await r.text()}`
  })
  const calls = (state: "pending" | "ended" | "all", limit: number, after: string | undefined, k?: K) => Effect.promise(async () => {
    const scope = k === undefined ? "" : `&actor=pcounter&key=${encodeURIComponent(`arg:${JSON.stringify({ k })}`)}`
    const r = await handle(new Request(`http://shem.test/?calls${scope}&state=${state}&limit=${limit}${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`))
    return r.status === 200 ? await r.json() : `${r.status} ${await r.text()}`
  })
  const triggerAt = (k: K, by: number, at: Date, key: string) => inClient(Actor.client(Counter)({ k }).bump.triggerAt(at, { by }).pipe(Idempotency.withIdempotencyKey(key)))
  // (the events route read from the start, until the driver closes: ticket 68)
  const seen: Array<Seen> = []
  const abort = new AbortController()
  if (follow) {
    const r = yield* Effect.promise(() => handle(new Request("http://shem.test/?events", { signal: abort.signal })))
    if (r.status !== 200 || r.body === null) return yield* Effect.die(new Error(`GET /?events answered ${r.status}`))
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    void (async () => {
      let rest = ""
      for (;;) {
        const c = await reader.read().catch(() => ({ done: true as const, value: undefined }))
        if (c.done) return
        const ls = (rest + c.value).split("\n")
        rest = ls.pop() ?? ""
        for (const l of ls) if (l !== "") seen.push(JSON.parse(l) as Seen)
      }
    })()
  }
  const timers = {
    at: (k: K, by: number, at: Date) => inClient(Actor.client(Counter)({ k }).bump.triggerAt(at, { by })),
    cancel: (ref: unknown) => inClient(Invocation.cancelTimer(ref as never)),
    get: (k: K) => inClient(Actor.client(Counter)({ k }).get())
  }
  return { name: follow ? "Http.provider, GET /?events followed" : "Http.provider", run, offers: run.offers, close: Effect.andThen(Effect.sync(() => abort.abort()), Scope.close(scope, Exit.void)), list, inspect, calls, triggerAt, timers,
    ...(follow ? { followed: () => seen } : {}) }
})
const httpDriver = httpOf(false)
const httpFollowed = httpOf(true)
/** TestRuntime: synchronous, its clock advanced by hand (a nap advances it by the nap). */
const testDriver: Effect.Effect<Driver> = Effect.sync(() => {
  const rt = new TestRuntime().register(counter).register(parent).register(kid)
    .provide(Double, ({ n }) => ({ ok: true, result: 2 * n })).provide(Negate, ({ n }) => ({ ok: true, result: -n }))
  const counterOf = (k: K) => Actor.methodClient(Counter)(rt.messageClient(Counter, Actor.idFor(Counter)({ k }))) as unknown as CounterClient
  const run = clientOps({
    counter: (k) => Effect.succeed(counterOf(k)),
    spawn: (k, start) => (Actor.methodClient(Parent)(rt.messageClient(Parent, Actor.idFor(Parent)({ k }))) as unknown as { spawn: (a: { start: number }) => Effect.Effect<number> }).spawn({ start }),
    create: (start) => Effect.suspend(() => {
      const id = rt.create(Kid)({ start }); rt.run()
      return (Actor.methodClient(Kid)(rt.messageClient(Kid, id)) as unknown as { value: () => Effect.Effect<number> }).value()
    }),
    trigger: (k, by) => Effect.sync(() => { rt.invoke(Actor.idFor(Counter)({ k }), Counter.methods.bump, { by }); rt.run() }),
    // (time passes only when advanced)
    sleep: (ms) => Effect.sync(() => rt.advance(ms))
  })
  return {
    name: "TestRuntime",
    offers: run.offers,
    run: (o, before) => o.op !== "nap" ? run(o, before) : Effect.gen(function* () {
      // a nap waits on a timer: started, the clock advanced past it, then heard
      const f = yield* Effect.forkChild(run(o, before))
      yield* Effect.yieldNow
      rt.advance(o.ms + 1)
      return yield* Fiber.join(f)
    }),
    close: Effect.void
  }
})

// ---------------------------------------------------------------- the property

/** Run a sequence on a provider: each operation's outcome, then the final state. */
const runOn = (make: Effect.Effect<Driver>, all: ReadonlyArray<Op>) => Effect.gen(function* () {
  const d = yield* make
  const ops = all.filter(d.offers)
  const outcomes: Array<Outcome | typeof SKIP> = []
  for (let i = 0; i < ops.length; i++) outcomes.push(yield* d.run(ops[i]!, ops.slice(0, i)))
  const final = { a: yield* d.run({ op: "get", k: "a" }, ops), b: yield* d.run({ op: "get", k: "b" }, ops) }
  yield* d.close
  // (SHEM_PROPERTY_DEBUG: each run, on stderr)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${d.name}: ${showOps(ops)}\n#   ${outcomes.map((x) => x === SKIP ? "(skipped)" : show(x)).join(" | ")}\n#   final ${show(final)}`)
  return { ops, outcomes, final }
})
const check = (make: Effect.Effect<Driver>) => (all: ReadonlyArray<Op>) => Effect.map(runOn(make, all), ({ ops, outcomes, final }) => {
  const want = modelRun(ops)
  for (let i = 0; i < ops.length; i++) {
    if (outcomes[i] === SKIP) continue
    const o = ops[i]!, got = outcomes[i]
    // (-0 as 0: JSON text writes -0 as 0, the guide's limit, src/shem/README.md, "Definitions")
    if (!same(got, want.outcomes[i], { zero: true })) return fail(`operation ${i + 1} (${show(o)}) gave ${show(got)}, the model ${show(want.outcomes[i])}`)
  }
  return same(final, want.final) ? undefined : fail(`the final state is ${show(final)}, the model's ${show(want.final)}`)
})
/** With a follower (ticket 68): the model's outcomes and final state, as without one; and each `add` seen as an invoke
 *  of `add` to its counter, then that handle's end. */
const checkFollowed = (make: Effect.Effect<Driver>) => (all: ReadonlyArray<Op>) => Effect.gen(function* () {
  let seen: ReadonlyArray<Seen> = []
  const d = yield* make
  const kept = Effect.succeed({ ...d, close: Effect.andThen(Effect.andThen(Effect.sleep(20), Effect.sync(() => { seen = [...d.followed!()] })), d.close) } satisfies Driver)
  const plain = yield* check(kept)(all)
  if (plain !== undefined) return plain
  const ops = all.filter(d.offers)
  const counterOf = (e: Seen) => e.key !== undefined ? `${e.actor}/${e.key}` : e.actor
  for (const k of ["a", "b"] as const) {
    const actor = `pcounter/arg:${JSON.stringify({ k })}`
    const adds = ops.filter((o) => o.op === "add" && o.k === k).length
    const invokes = seen.filter((e) => counterOf(e) === actor && e.wire === "invoke" && e.method === "add")
    if (invokes.length < adds) return fail(`the follower saw ${invokes.length} invokes of add to ${actor}, the sequence made ${adds} calls: ${show(seen)}`)
    for (const inv of invokes) {
      const at = seen.indexOf(inv)
      if (!seen.slice(at + 1).some((e) => e.wire === "end" && e.handle === inv.handle)) return fail(`the follower saw no end of ${inv.handle} (add to ${actor}) after its invoke: ${show(seen)}`)
    }
  }
  return undefined
})
/** Simpler sequences: one operation fewer, or one operation's values simplified. */
const shrinkOps = (ops: ReadonlyArray<Op>): ReadonlyArray<ReadonlyArray<Op>> => [
  ...ops.map((_, i) => [...ops.slice(0, i), ...ops.slice(i + 1)]).filter((x) => x.length > 0),
  ...ops.flatMap((o, i) => {
    const simpler: Array<Op> = []
    if ("by" in o && o.by !== 1) simpler.push({ ...o, by: 1 })
    if ("k" in o && o.k !== "a") simpler.push({ ...o, k: "a" } as Op)
    if ("n" in o && o.n !== 1) simpler.push({ ...o, n: 1 } as Op)
    if ("ms" in o && o.ms !== 0) simpler.push({ ...o, ms: 0 })
    if ("xs" in o && o.xs.length > 0) simpler.push({ ...o, xs: o.xs.slice(1) })
    return simpler.map((s) => [...ops.slice(0, i), s, ...ops.slice(i + 1)])
  })
]
const showOps = (ops: ReadonlyArray<Op>) => ops.map((o) => JSON.stringify(o)).join(", ")

/** The live actors a sequence brings to life: the counters and parents it calls, by key, and how many kids it creates
 *  (by `create` and each `spawn`, under keys of their own). */
const modelLive = (ops: ReadonlyArray<Op>) => ({
  counters: [...new Set(ops.flatMap((o) => "k" in o && o.op !== "spawn" ? [`arg:${JSON.stringify({ k: o.k })}`] : []))].sort(),
  parents: [...new Set(ops.flatMap((o) => o.op === "spawn" ? [`arg:${JSON.stringify({ k: o.k })}`] : []))].sort(),
  kids: ops.filter((o) => o.op === "create" || o.op === "spawn").length
})
interface Page { readonly actor: string; readonly actors: ReadonlyArray<{ key: string; created?: string; active?: string; turn?: number }>; readonly next: string | null }
/** Every page of a type's listing, `limit` a page, following `next`; or why it could not be read. */
const listAll = (d: Driver, actor: string, limit: number) => Effect.gen(function* () {
  const keys: Array<string> = []
  const all: Array<Page["actors"][number]> = []
  let after: string | undefined
  for (let i = 0; i < 100; i++) {
    const page = (yield* d.list!(actor, limit, after)) as Page | string
    if (typeof page !== "object" || page === null || !Array.isArray(page.actors)) return `page ${i + 1} of ${actor}: ${show(page)}`
    if (page.actors.length > limit) return `page ${i + 1} of ${actor} has ${page.actors.length} actors, more than ${limit}`
    keys.push(...page.actors.map((a) => a.key)); all.push(...page.actors)
    if (page.next === null) return { keys, all }
    if (page.next !== page.actors[page.actors.length - 1]?.key) return `page ${i + 1}'s next ${show(page.next)} is not its last key`
    after = page.next
  }
  return `${actor}: no last page after 100`
})
const checkListing = (make: Effect.Effect<Driver>) => ([all, limit]: readonly [ReadonlyArray<Op>, number]) => Effect.gen(function* () {
  const d = yield* make
  const ops = all.filter(d.offers)
  for (let i = 0; i < ops.length; i++) yield* d.run(ops[i]!, ops.slice(0, i))
  const before = d.dump?.()
  const want = modelLive(ops)
  const lists: Record<string, { keys: ReadonlyArray<string>; all: ReadonlyArray<Page["actors"][number]> }> = {}
  for (const actor of ["pcounter", "pparent", "pkid"]) {
    const once = yield* listAll(d, actor, 1000)
    const paged = yield* listAll(d, actor, limit)
    if (typeof once === "string") { yield* d.close; return fail(once) }
    if (typeof paged === "string") { yield* d.close; return fail(paged) }
    if (!same(paged.keys, once.keys)) { yield* d.close; return fail(`${actor}, ${limit} a page, lists ${show(paged.keys)}; in one page ${show(once.keys)}`) }
    lists[actor] = once
  }
  const after = d.dump?.()
  yield* d.close
  const sorted = (ks: ReadonlyArray<string>) => [...ks].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
  for (const [actor, l] of Object.entries(lists)) {
    if (!same(l.keys, sorted(l.keys)) || new Set(l.keys).size !== l.keys.length) return fail(`${actor}'s keys are not once each in key order: ${show(l.keys)}`)
    for (const a of l.all) if (a.created === undefined || a.active === undefined || a.created > a.active) return fail(`${actor} ${a.key}: created ${a.created}, active ${a.active}`)
  }
  if (!same(lists.pcounter!.keys, want.counters)) return fail(`pcounter lists ${show(lists.pcounter!.keys)}, the sequence made ${show(want.counters)}`)
  if (!same(lists.pparent!.keys, want.parents)) return fail(`pparent lists ${show(lists.pparent!.keys)}, the sequence made ${show(want.parents)}`)
  if (lists.pkid!.keys.length !== want.kids || lists.pkid!.keys.some((k) => !k.startsWith("create:"))) return fail(`pkid lists ${show(lists.pkid!.keys)}, the sequence created ${want.kids}`)
  return before === after ? undefined : fail("listing changed the store's rows")
})
/** Each counter as inspected after a sequence (ticket 66): the model's final state, no mode, no open request; one never
 *  called missing, and still missing after it is inspected; the same document twice; no row changed. */
const checkInspect = (make: Effect.Effect<Driver>) => (all: ReadonlyArray<Op>) => Effect.gen(function* () {
  const d = yield* make
  const ops = all.filter(d.offers)
  for (let i = 0; i < ops.length; i++) yield* d.run(ops[i]!, ops.slice(0, i))
  const want = modelRun(ops).final as Record<K, unknown>
  const live = modelLive(ops)
  const before = d.dump?.()
  const problems: Array<string> = []
  for (const k of ["a", "b"] as const) {
    const key = `arg:${JSON.stringify({ k })}`
    const doc = yield* d.inspect!("pcounter", key)
    const again = yield* d.inspect!("pcounter", key)
    if (!same(doc, again)) problems.push(`pcounter ${key}: inspected twice, ${show(doc)} then ${show(again)}`)
    if (!live.counters.includes(key)) { if (doc !== "missing" || again !== "missing") problems.push(`pcounter ${key}, never called: ${show(doc)}, not missing`); continue }
    const x = doc as { readable?: unknown; state?: unknown; mode?: unknown; calls?: unknown; key?: unknown; actor?: unknown }
    if (typeof doc !== "object" || doc === null) { problems.push(`pcounter ${key}: ${show(doc)}`); continue }
    if (x.actor !== "pcounter" || x.key !== key || x.readable !== true) problems.push(`pcounter ${key}: ${show(doc)}`)
    if (!same(x.state, want[k])) problems.push(`pcounter ${key}'s state is ${show(x.state)}, the model's ${show(want[k])}`)
    if (x.mode !== null || !same(x.calls, [])) problems.push(`pcounter ${key} has a mode or open calls: ${show(doc)}`)
  }
  for (const key of live.parents) {
    const doc = (yield* d.inspect!("pparent", key)) as { state?: unknown; readable?: unknown }
    // (a machine without a state of its own holds its argument as its state, decision 373)
    if (typeof doc !== "object" || doc === null || doc.readable !== true || !same(doc.state, JSON.parse(key.slice(4)))) problems.push(`pparent ${key}: ${show(doc)}`)
  }
  const after = d.dump?.()
  yield* d.close
  if (problems.length > 0) return fail(problems.join("; "))
  return before === after ? undefined : fail("inspecting changed the store's rows")
})
interface KeptCall { readonly kind: string; readonly target: Record<string, unknown>; readonly handle: string; readonly status: string; readonly end?: string; readonly at?: string; readonly idempotencyKey?: string }
/** Every page of the calls kept in a state, `limit` a page, following `next`; or why it could not be read. */
const callsAll = (d: Driver, state: "pending" | "ended" | "all", limit: number, k?: K) => Effect.gen(function* () {
  const all: Array<KeptCall> = []
  let after: string | undefined
  for (let i = 0; i < 100; i++) {
    const page = (yield* d.calls!(state, limit, after, k)) as { calls: Array<KeptCall>; next: string | null } | string
    if (typeof page !== "object" || page === null || !Array.isArray(page.calls)) return `page ${i + 1} of ${state}: ${show(page)}`
    if (page.calls.length > limit) return `page ${i + 1} of ${state} has ${page.calls.length} calls, more than ${limit}`
    all.push(...page.calls)
    if (page.next === null) return all
    after = page.next
  }
  return `${state}: no last page after 100`
})
const checkCalls = (make: Effect.Effect<Driver>) => ([all, limit, later]: readonly [ReadonlyArray<Op>, number, ReadonlyArray<K>]) => Effect.gen(function* () {
  const d = yield* make
  const ops = all.filter(d.offers)
  for (let i = 0; i < ops.length; i++) yield* d.run(ops[i]!, ops.slice(0, i))
  // (calls an hour ahead: kept throughout)
  const due = new Date(Date.now() + 3_600_000 + Math.floor(Math.random() * 1000))
  for (let i = 0; i < later.length; i++) yield* d.triggerAt!(later[i]!, i + 1, new Date(due.getTime() + i), `later-${i}`)
  const before = d.dump?.()
  // (the whole application's pending calls: none of the actors' timed calls, said so; each counter's: its own)
  const firstPage = (yield* d.calls!("pending", 1000, undefined)) as { actorTimers?: unknown } | string
  const pending = yield* callsAll(d, "pending", 1000)
  const perKey: Array<KeptCall> = []
  for (const k of [...new Set(later)]) { const l = yield* callsAll(d, "pending", 1000, k); if (typeof l === "string") return fail(l); perKey.push(...l.filter((c) => c.kind === "timed")) }
  const ended = yield* callsAll(d, "ended", 1000)
  const once = yield* callsAll(d, "all", 1000)
  const paged = yield* callsAll(d, "all", limit)
  const again = yield* callsAll(d, "all", 1000)
  const after = d.dump?.()
  yield* d.close
  for (const l of [pending, ended, once, paged, again]) if (typeof l === "string") return fail(l)
  const [p, e, o, pg, ag] = [pending, ended, once, paged, again] as Array<Array<KeptCall>>
  const wantPending = later.map((k, i) => ({ kind: "timed", target: { actor: "pcounter", key: `arg:${JSON.stringify({ k })}`, method: "bump" }, status: "pending", at: new Date(due.getTime() + i).toISOString(), idempotencyKey: `later-${i}` }))
  if (p!.length > 0) return fail(`the whole application's pending lists ${show(p)}, want none: an actor's timed calls are listed one actor at a time`)
  if (typeof firstPage !== "object" || firstPage.actorTimers !== "an actor's timed calls are listed one actor at a time: give actor and key") return fail(`the whole application's page says ${show(firstPage)}, not that actors' timed calls are listed one actor at a time`)
  const order = (c: { readonly at?: string }, d: { readonly at?: string }) => (c.at ?? "") < (d.at ?? "") ? -1 : 1
  const gotPending = perKey.map((c) => ({ kind: c.kind, target: c.target, status: c.status, at: c.at, idempotencyKey: c.idempotencyKey })).sort(order)
  if (!same(gotPending, wantPending)) return fail(`each counter's pending lists ${show(gotPending)}, want ${show(wantPending)}`)
  const submits = ops.filter((x) => x.op === "submit").length
  if (e!.length !== submits || e!.some((c) => c.kind !== "submitted" || c.status !== "ended" || c.end !== "result" || (c.target as { method?: string }).method !== "add"))
    return fail(`ended lists ${show(e)}, want ${submits} receipts of add, each ended with a result`)
  if (!same(pg!.map((c) => c.handle + c.kind), o!.map((c) => c.handle + c.kind))) return fail(`${limit} a page lists ${show(pg!.map((c) => c.handle))}; in one page ${show(o!.map((c) => c.handle))}`)
  if (o!.length !== p!.length + e!.length) return fail(`all lists ${o!.length}, pending and ended ${p!.length} and ${e!.length}`)
  if (!same(ag, o)) return fail("listing again lists otherwise: listing changed what is kept")
  return before === after ? undefined : fail("listing changed the store's rows")
})
const callListings = Arbitrary.map(Arbitrary.all({ ops: sequences, limit: int(1, 3), later: Arbitrary.array(key, { maxLength: 3 }) }), ({ ops, limit, later }) => [ops, limit, later] as const)
const showCalls = ([ops, limit, later]: readonly [ReadonlyArray<Op>, number, ReadonlyArray<K>]) => `${showOps(ops)}; ${limit} a page; an hour ahead: ${later.join(", ") || "none"}`
const shrinkCalls = ([ops, limit, later]: readonly [ReadonlyArray<Op>, number, ReadonlyArray<K>]): ReadonlyArray<readonly [ReadonlyArray<Op>, number, ReadonlyArray<K>]> =>
  [...(later.length > 0 ? [[ops, limit, later.slice(1)] as const] : []), ...(limit > 1 ? [[ops, 1, later] as const] : []), ...shrinkOps(ops).map((o) => [o, limit, later] as const)]
const listings = Arbitrary.map(Arbitrary.all({ ops: sequences, limit: int(1, 3) }), ({ ops, limit }) => [ops, limit] as const)
const showListing = ([ops, limit]: readonly [ReadonlyArray<Op>, number]) => `${showOps(ops)}; ${limit} a page`
const shrinkListing = ([ops, limit]: readonly [ReadonlyArray<Op>, number]): ReadonlyArray<readonly [ReadonlyArray<Op>, number]> =>
  [...(limit > 1 ? [[ops, 1] as const] : []), ...shrinkOps(ops).map((o) => [o, limit] as const)]

// ---------------------------------------------------------------- cancel (ticket 70)

/** A cancel at a point of a call's life, with or without a restart before it. */
const cancelArb: Arbitrary.Arbitrary<Op> = Arbitrary.map(Arbitrary.all({ k: key, at: elementOf(ATS), by: int(-2, 5), n: int(0, 3), restart: elementOf([false, true]) }),
  (x): Op => ({ op: "cancel", ...x }))
/** Sequences with cancels among the other operations. */
const cancelSequences = Arbitrary.array(oneOf<Op>(opArb, cancelArb, cancelArb), { minLength: 1, maxLength: 10 })
/** Every class of cancel (each point of a call's life, with a restart and without), each after an `add`, so every one
 *  is checked on every run, not left to chance. */
const everyCancel: ReadonlyArray<ReadonlyArray<Op>> = ATS.flatMap((at) => [false, true].map((restart): ReadonlyArray<Op> =>
  [{ op: "add", k: "a", by: 1 }, { op: "cancel", k: "a", at, by: 2, n: 2, restart }, { op: "get", k: "a" }]))
const checkEveryCancel = (make: Effect.Effect<Driver>) => Effect.gen(function* () {
  for (const ops of everyCancel) {
    const f = yield* check(make)(ops)
    if (f !== undefined) return fail(`${showOps(ops)}: ${f.reason}`)
  }
  return undefined
})

// ---------------------------------------------------------------- timed triggers cancelled (ticket 71)

/** A timer's class: pending when cancelled, fired before, cancelled twice, an id never made (or another method's or
 *  actor's), or a cancel raced against its firing. */
type TimerClass = "pending" | "fired" | "twice" | "unknown" | "race"
const TIMER_CLASSES: ReadonlyArray<TimerClass> = ["pending", "fired", "twice", "unknown", "race"]
interface TimerCase {
  readonly cls: TimerClass; readonly by: number
  /** a restart before the cancel, after it, or none (where the provider restarts) */
  readonly restart: "none" | "before" | "after"
  /** a race's timer due in `due` ms, the cancel sent after `wait` ms */
  readonly due: number; readonly wait: number
}
const timerCaseArb: Arbitrary.Arbitrary<TimerCase> = Arbitrary.all({ cls: elementOf(TIMER_CLASSES), by: int(1, 5), restart: elementOf(["none", "before", "after"] as const), due: int(0, 25), wait: int(0, 25) })
/** Every class, with each restart, so each is checked on every run. */
const everyTimerCase: ReadonlyArray<TimerCase> = TIMER_CLASSES.flatMap((cls) => (["none", "before", "after"] as const).map((restart) => ({ cls, by: 2, restart, due: 10, wait: 10 })))
const TRUE = { cancelled: true }, FALSE = { cancelled: false }
/** One case on a fresh provider: the law it keeps. */
const checkTimer = (make: Effect.Effect<Driver>) => (c: TimerCase) => Effect.gen(function* () {
  const d = yield* make
  const t = d.timers!
  const restart = t.restart ?? Effect.void
  const result = yield* Effect.gen(function* () {
    // (a far timer on b throughout: no case's cancel touches it)
    const far = yield* t.at("b", 100, new Date(Date.now() + 3_600_000))
    const before = (yield* t.get("a")).value
    const settle = (ms: number) => Effect.sleep(ms)
    switch (c.cls) {
      case "pending": case "twice": {
        const ref = yield* t.at("a", c.by, new Date(Date.now() + 400))
        if (c.restart === "before") yield* restart
        const first = yield* t.cancel(ref)
        if (!same(first, TRUE)) return fail(`a pending timer's cancel answered ${show(first)}`)
        if (c.restart === "after") yield* restart
        if (c.cls === "twice") { const second = yield* t.cancel(ref); if (!same(second, FALSE)) return fail(`a second cancel answered ${show(second)}`) }
        yield* settle(700)
        const after = (yield* t.get("a")).value
        if (after !== before) return fail(`a cancelled timer's call ran: ${before} became ${after}`)
        break
      }
      case "fired": {
        const ref = yield* t.at("a", c.by, new Date(Date.now() + 20))
        if (c.restart === "before") yield* restart
        let v = (yield* t.get("a")).value
        for (let i = 0; i < 300 && v === before; i++) { yield* settle(10); v = (yield* t.get("a")).value }
        if (v !== before + c.by) return fail(`the timer never fired (${before}, then ${v})`)
        const r = yield* t.cancel(ref)
        if (!same(r, FALSE)) return fail(`a fired timer's cancel answered ${show(r)}`)
        if (c.restart === "after") yield* restart
        const after = (yield* t.get("a")).value
        if (after !== before + c.by) return fail(`a fired call's effect did not stand: ${after}`)
        break
      }
      case "unknown": {
        const real = (yield* t.at("a", c.by, new Date(Date.now() + 3_600_000))) as { readonly actor: { readonly actor: string; readonly key: string }; readonly method: string; readonly timer: string }
        if (c.restart === "before") yield* restart
        for (const other of [{ ...real, timer: "t-never-made" }, { ...real, method: "get" }, { ...real, actor: { ...real.actor, key: `arg:${JSON.stringify({ k: "b" })}` } }]) {
          const r = yield* t.cancel(other)
          if (!same(r, FALSE)) return fail(`${show(other)}'s cancel answered ${show(r)}`)
        }
        if (c.restart === "after") yield* restart
        const r = yield* t.cancel(real)
        if (!same(r, TRUE)) return fail(`the real timer, left alone by the others, answered ${show(r)}`)
        break
      }
      case "race": {
        const ref = yield* t.at("a", c.by, new Date(Date.now() + c.due))
        yield* settle(c.wait)
        const r = yield* t.cancel(ref) as Effect.Effect<{ readonly cancelled?: unknown }>
        if (c.restart !== "none") yield* restart
        yield* settle(c.due + 300)
        const after = (yield* t.get("a")).value
        const ran = after === before + c.by
        if (!ran && after !== before) return fail(`the counter moved by ${after - before}, not 0 or ${c.by}`)
        if (r.cancelled === ran) return fail(`the cancel answered ${show(r)}, and the call ${ran ? "ran" : "never ran"}`)
        raced[ran ? "fired" : "cancelled"]++
        break
      }
    }
    const kept = yield* t.cancel(far)
    if (!same(kept, TRUE)) return fail(`the far timer on b, untouched, answered ${show(kept)}`)
    return undefined
  }).pipe(Effect.timeout("10 seconds"), Effect.catchCause((cause) => Effect.succeed(fail(failure(cause)))))
  yield* d.close
  return result
})
/** How the races of a run went (each side must be seen: a race always won by one side checks nothing of the other). */
const raced = { cancelled: 0, fired: 0 }
/** Races only, many seeds; then each side seen at least once. */
const checkRaces = (make: Effect.Effect<Driver>) => Effect.gen(function* () {
  raced.cancelled = 0; raced.fired = 0
  for (let i = 0; i < 40; i++) {
    const f = yield* checkTimer(make)({ cls: "race", by: 1, restart: "none", due: i % 16, wait: (i * 7) % 16 })
    if (f !== undefined) return f
  }
  return raced.cancelled > 0 && raced.fired > 0 ? undefined : fail(`40 races, each won by one side: ${show(raced)} (coverage: both sides must be seen)`)
})
const checkEveryTimer = (make: Effect.Effect<Driver>) => Effect.gen(function* () {
  for (const c of everyTimerCase) {
    const f = yield* checkTimer(make)(c)
    if (f !== undefined) return fail(`${show(c)}: ${f.reason}`)
  }
  return undefined
})

const RUNS = runs(60)
const options = { runs: RUNS, size: 40, display: showOps, shrink: shrinkOps, limit: "300 seconds" }
finish(Effect.gen(function* () {
  yield* property("memory gives the model's outcomes and final state", sequences, check(memoryDriver), options)
  yield* property("SQLite, with restarts, gives the model's outcomes and final state", sequences, check(sqliteDriver), options)
  yield* property("TestRuntime gives the model's outcomes and final state", sequences, check(testDriver), options)
  yield* property("Http.provider in front of Http.handler gives the model's outcomes and final state", sequences, check(httpDriver), options)
  const listingOptions = { runs: RUNS, size: 40, display: showListing, shrink: shrinkListing, limit: "300 seconds" }
  yield* property("memory lists the actors a sequence brought to life, once each, in key order, paged without loss", listings, checkListing(memoryDriver), listingOptions)
  yield* property("SQLite, with restarts, lists the actors a sequence brought to life, paged without loss, changing no row", listings, checkListing(sqliteDriver), listingOptions)
  yield* property("GET /<actor> through Http.handler lists the actors a sequence brought to life, paged without loss", listings, checkListing(httpDriver), listingOptions)
  yield* property("memory inspects each counter a sequence brought to life as the model's final state, and changes nothing", sequences, checkInspect(memoryDriver), options)
  yield* property("SQLite, with restarts, inspects each counter as the model's final state, changing no row", sequences, checkInspect(sqliteDriver), options)
  yield* property("GET /<actor>/<key> through Http.handler inspects each counter as the model's final state", sequences, checkInspect(httpDriver), options)
  const callOptions = { runs: RUNS, size: 40, display: showCalls, shrink: shrinkCalls, limit: "300 seconds" }
  yield* property("memory keeps, and lists, each call timed ahead and each receipt ended, paged without loss, and listing changes nothing", callListings, checkCalls(memoryDriver), callOptions)
  yield* property("SQLite, with restarts, keeps and lists each call timed ahead and each receipt ended, paged without loss, changing no row", callListings, checkCalls(sqliteDriver), callOptions)
  yield* property("GET /?calls through Http.handler lists each call timed ahead and each receipt ended, paged without loss", callListings, checkCalls(httpDriver), callOptions)
  yield* property("memory with ShemProvider.events followed gives the model's outcomes and final state, and the follower sees each add's invoke, then its end", sequences, checkFollowed(memoryFollowed), options)
  const cancelOptions = { runs: runs(20), size: 40, display: showOps, shrink: shrinkOps, limit: "300 seconds" }
  for (const [name, driver] of [["memory", memoryDriver], ["SQLite, with restarts", sqliteDriver], ["Http.provider in front of Http.handler", httpDriver]] as const) {
    yield* property(`${name} cancels a submitted call at every point of its life (before its turn, mid-turn, mid-stream, parked on a request, after its end, a handle never submitted, each across a restart and not) as the model does`,
      Arbitrary.Constant(0), () => checkEveryCancel(driver), { runs: 1, limit: "300 seconds" })
    yield* property(`${name} with cancels among the operations gives the model's outcomes and final state (after a cancel every attach answers interrupted, unless the call had ended)`, cancelSequences, check(driver), cancelOptions)
  }
  for (const [name, driver] of [["memory", memoryDriver], ["SQLite, with restarts", sqliteDriver], ["Http.provider in front of Http.handler", httpDriver]] as const) {
    yield* property(`${name} cancels timed triggers as the law says, every class (pending, fired, cancelled twice, an id never made, a race; a restart before the cancel, after it, none)`,
      Arbitrary.Constant(0), () => checkEveryTimer(driver), { runs: 1, limit: "300 seconds" })
    yield* property(`${name} never fires a cancelled timer, answers false for a fired one, and answers a cancel raced against the firing true exactly when the call never ran (random delays and restarts)`,
      timerCaseArb, checkTimer(driver), { runs: runs(30), size: 40, display: show, limit: "300 seconds" })
    yield* property(`${name} answers 40 cancels raced against their timers' firing (due and sent 0 to 15 ms apart) true exactly when the call never ran, and both sides win some`,
      Arbitrary.Constant(0), () => checkRaces(driver), { runs: 1, limit: "300 seconds" })
  }
  yield* property("Http.handler with GET /?events followed gives the model's outcomes and final state, and the follower sees each add's invoke, then its end", sequences, checkFollowed(httpFollowed), options)
}))

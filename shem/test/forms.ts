// The two forms of an actor's interface (message form: a sum; method form:
// a record), translated both ways; Effect code calling a running actor in
// either form. Type-level round trips are checked by `Equals`; every
// expected type error must fail for the reason given.
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Schema } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import * as Pull from "effect/Pull"
import { Actor, Child, TestRuntime } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
const proof = <T extends true>(): T => true as T

const Approver = Actor.define("approver", {
  make: Schema.Null,
  methods: {
    approve: { argument: Schema.Number, result: Schema.Literal("granted"), error: Schema.Literal("denied") },
    rule: { argument: Schema.Literals(["grant", "deny", "leave"]) },
    pending: { argument: Schema.Null, result: Schema.Number },
    watch: { argument: Schema.Null, yields: Schema.String }
  }
})
const approver = Actor.implement(Approver)({
  methods: {
    approve: Child.invocation(Approver.methods.approve, {}),
    rule: ({ argument, serving, succeedFor, failFor, interrupt }) => Object.values(serving.approve).map((h) =>
      argument === "grant" ? succeedFor(h, "granted") : argument === "deny" ? failFor(h, "denied") : interrupt(h)),
    pending: ({ serving, succeed }) => [succeed(Object.keys(serving.approve).length)],
    watch: Child.invocation(Approver.methods.watch, {})
  }
})

// F1. The interface: message form and method form are isomorphic types.
type U = Actor.MessageOf<typeof Approver>
type C = Actor.Messages<typeof Approver>
export const iso = [
  proof<Equals<Actor.SumOf<C>, U>>(),
  proof<Equals<Actor.RecordOf<Actor.SumOf<C>>, C>>(),
  proof<Equals<Actor.SumOf<Actor.RecordOf<U>>, U>>(),
  // a message knows the result and error it expects
  proof<Equals<Actor.ResultOf<ReturnType<C["approve"]>>, "granted">>(),
  proof<Equals<Actor.ErrorOf<ReturnType<C["approve"]>>, "denied">>(),
  proof<Equals<Actor.ResultOf<ReturnType<C["rule"]>>, void>>()
]
{
  const m = Actor.messages(Approver)
  const values = [m.approve(300), m.rule("grant"), m.pending(null), m.watch(null)]
  const codec = Actor.messageSchema(Approver)
  for (const v of values) assert.deepEqual(Schema.decodeUnknownSync(codec)(Schema.encodeSync(codec)(v)), v)
  assert.deepEqual(values[0], { _tag: "approve", argument: 300 })
  assert.throws(() => Schema.decodeUnknownSync(codec)({ _tag: "approve", argument: "300" }))
  // @ts-expect-error approve takes a number
  m.approve("300")
  ok("F1 interface: message form ≅ method form; messages carry their result type")
}

// F2. A running actor from Effect code: its message client and
//     its method client, each derived from the other; an invocation's
//     Exit is the Effect's: result, error, or interruption.
const setup = () => {
  const rt = new TestRuntime().register(approver)
  const id = Actor.upsert(Approver)(null)
  const messages = rt.messageClient(Approver, id)
  const client = Actor.methodClient(Approver)(messages)
  return { rt, id, messages, client, back: Actor.messageClient(Approver)(client) }
}
const m = Actor.messages(Approver)
// Let started fibers run up to their invocation before ruling.
const settle = () => new Promise((r) => setTimeout(r, 0))
const rule = async (rt: TestRuntime, r: "grant" | "deny" | "leave") => { await settle(); rt.invoke(Actor.upsert(Approver)(null), Approver.methods.rule, r); rt.run() }

const main = async () => {
  {
    const { rt, client, messages, back } = setup()
    const granted = Effect.runPromise(client.approve(300))
    const viaAsk = Effect.runPromise(messages(m.approve(200)))
    const viaBack = Effect.runPromise(back(m.approve(100)))
    assert.equal(await Effect.runPromise(client.pending(null)), 3)
    await rule(rt, "grant")
    assert.deepEqual(await Promise.all([granted, viaAsk, viaBack]), ["granted", "granted", "granted"])

    const denied = Effect.runPromiseExit(client.approve(1))
    await rule(rt, "deny")
    const d = await denied
    assert.ok(Exit.isFailure(d) && JSON.stringify(d).includes("denied"))

    const left = Effect.runPromiseExit(client.approve(1))
    await rule(rt, "leave")
    assert.ok(Exit.hasInterrupts(await left))

    // types follow each message: a number for pending, "granted" for approve
    const n: number = await Effect.runPromise(client.pending(null))
    // type-only (never run): approve succeeds with "granted", not a number
    const typeOnly = async () => {
      // @ts-expect-error "granted" is not a number
      const wrong: number = await Effect.runPromise(back(m.approve(5)))
      return wrong
    }
    void n; void typeOnly
    ok("F2 running actor: message client ≅ method client; Exit maps to Effect")
  }
  {
    // Interrupting the Effect interrupts the invocation.
    const { rt, id, client } = setup()
    const fiber = Effect.runFork(client.approve(7))
    await settle()
    assert.deepEqual(rt.paths(id).length, 1)
    await Effect.runPromise(Fiber.interrupt(fiber))
    assert.deepEqual(rt.paths(id), [])
    ok("F3 interrupting the Effect interrupts the invocation")
  }
}
// ---- Streams.
const Lang = Schema.Struct({ lang: Schema.String })
const Chunk = Schema.Union([Schema.Struct({ op: Schema.Literal("write"), chunk: Schema.String }), Schema.Struct({ op: Schema.Literal("close") })])
const Transcriber = Actor.define("transcriber", {
  make: Schema.Null,
  methods: {
    transcribe: { argument: Lang, receives: Chunk, yields: Schema.String, result: Schema.Number, error: Schema.Literal("bad-audio") },
    count: { argument: Schema.Null, result: Schema.Number }
  }
})
const transcriber = Actor.implement(Transcriber)({
  methods: {
    transcribe: Child.invocation(Transcriber.methods.transcribe, {
      state: Schema.Struct({ words: Schema.Number }),
      init: () => ({ words: 0 }),
      on: {
        received: ({ state, input: { value: c }, emit, succeed, fail }) =>
          c.op === "close" ? [succeed(state.words)]
            : c.chunk === "%%%" ? [fail("bad-audio")]
            : { state: { words: state.words + 1 }, do: [emit(c.chunk.toUpperCase())] }
      }
    }),
    count: ({ serving, succeed }) => [succeed(Object.keys(serving.transcribe).length)]
  }
})
type TC = Actor.MethodClient<Actor.MessageOf<typeof Transcriber>>
type Chunk = typeof Chunk.Type
export const callTypes = [
  proof<Equals<ReturnType<TC["transcribe"]>, Channel.Channel<string, "bad-audio", number, Chunk, unknown, unknown>>>(),
  proof<Equals<ReturnType<TC["count"]>, Effect.Effect<number, never>>>()
]
/** Run a channel fed by `input`, collecting up to `limit` elements and its done value. */
const collect = <O, E, D>(ch: Channel.Channel<O, E, D, Chunk, unknown, unknown>, argument: Chunk[], limit = Infinity) =>
  Effect.scoped(Effect.gen(function* () {
    const pull = yield* Ch.toPull(Ch.pipeTo(Ch.fromIterable(argument), ch))
    const out: O[] = []
    while (out.length < limit) {
      const exit = yield* Effect.exit(pull)
      if (Exit.isSuccess(exit)) { out.push(exit.value); continue }
      const done = Pull.doneExitFromCause(exit.cause)
      return { out, end: Exit.isSuccess(done) ? { done: done.value } : JSON.stringify(done.cause).includes("bad-audio") ? "bad-audio" : Exit.hasInterrupts(done) ? "interrupted" : "?" }
    }
    return { out, end: "stopped early" }
  }))

const streams = async () => {
  const rt = new TestRuntime().register(transcriber)
  const id = Actor.upsert(Transcriber)(null)
  const client = Actor.methodClient(Transcriber)(rt.messageClient(Transcriber, id))
  const w = (chunk: string) => ({ op: "write" as const, chunk })
  const close = { op: "close" as const }

  const r1 = await Effect.runPromise(collect(client.transcribe({ lang: "en" }), [w("hello"), w("there"), close]))
  assert.deepEqual(r1, { out: ["HELLO", "THERE"], end: { done: 2 } })
  ok("F4 streams: elements in and out; the result is the Channel's done value")

  const r2 = await Effect.runPromise(collect(client.transcribe({ lang: "en" }), [w("a"), w("%%%")]))
  assert.deepEqual(r2, { out: ["A"], end: "bad-audio" })
  ok("F5 streams: an error ends the Channel with that error")

  const r3 = await Effect.runPromise(collect(client.transcribe({ lang: "en" }), [w("a"), w("b")], 1))
  assert.deepEqual(r3.out, ["A"])
  assert.deepEqual([await Effect.runPromise(client.count(null)), rt.paths(id)], [0, []])
  // the same through the message client
  const r4 = await Effect.runPromise(collect(Actor.messageClient(Transcriber)(client)(Actor.messages(Transcriber).transcribe({ lang: "en" })), [w("x"), close]))
  assert.deepEqual(r4, { out: ["X"], end: { done: 1 } })
  ok("F6 streams: closing the Channel early interrupts the invocation; message client ≅ method client")
}

main().then(streams).catch((e) => { console.error(e); process.exit(1) })

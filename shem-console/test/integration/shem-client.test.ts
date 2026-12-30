// Ticket 190, integration: the real `ShemClient` (src/core/client.ts) against a throwaway `shem dev` SQLite app
// (ticket 331's fixture, gated by a bearer token; no Golem). It reads every route the core uses, pages and all, and
// decodes each answer with the domain Schemas; each write it sends (`runWrite`, the dialogs' writes) does what the
// matching `shem` command does; and Shem's refusals reach the core as typed errors.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import * as ShemClient from "../../src/core/client.ts"
import { runWrite, Write } from "../../src/core/dialogs.ts"
import { ActorDetail, ActorPage, Cancelled, Created, Receipt, ShemEvent, TimerCancelled, TimerRef } from "../../src/core/domain.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"

let dev: Dev
const TYPES = ["counter", "cart"]
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)
printLogOnFailure(() => [dev])

const client = () => ShemClient.make({ connection: { url: dev.url, types: TYPES }, base: dev.url, headers: dev.headers })
const provided = <A, E>(effect: Effect.Effect<A, E, ShemClient.ShemClient>) => Effect.provide(effect, Layer.succeed(ShemClient.ShemClient, client()))
const keysOf = (type: string) => (JSON.parse(dev.shem(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
const is = <S extends Schema.Top>(schema: S, value: unknown) => Schema.decodeUnknownSync(schema as any)(Schema.encodeSync(schema as any)(value))

describe("the Shem client over shem dev: reads", () => {
  it.live("GET /<actor>, a page at a time, decodes as an ActorPage and reaches every actor shem actors lists", () =>
    Effect.gen(function*() {
      for (const type of TYPES) {
        const keys: Array<string> = []
        let after: string | null = null, pages = 0
        do {
          const page: ActorPage = yield* client().actors(type, { limit: 1, after })
          is(ActorPage, page)
          assert.isAtMost(page.actors.length, 1)
          keys.push(...page.actors.map((a) => a.key))
          after = page.next
          pages++
        } while (after !== null && pages < 50)
        assert.deepStrictEqual(keys, keysOf(type), type)
        assert.isAbove(pages, 1, `${type}: more than one page`)
      }
    }))

  it.live("GET /<actor>/<key> decodes as an ActorDetail, as shem inspect prints it", () =>
    Effect.gen(function*() {
      for (const type of TYPES) for (const key of keysOf(type)) {
        const d = yield* client().inspect(type, key)
        is(ActorDetail, d)
        assert.deepStrictEqual({ ...d }, JSON.parse(dev.shem(["inspect", type, key, "--json"])), `${type} ${key}`)
      }
    }))

  it.live("GET /?events, scoped and not, decodes each line as a ShemEvent, in order", () =>
    Effect.gen(function*() {
      const [key] = keysOf("counter")
      for (const scope of [{}, { actor: "counter" }, { actor: "counter", key: key! }]) {
        const tail = yield* client().events(scope).pipe(Stream.takeUntil((e) => e.wire === "end" && e.key === key), Stream.runCollect, Effect.forkChild)
        yield* Effect.sleep("300 millis")
        yield* Effect.promise(() => dev.post(`/counter/${encodeURIComponent(key!)}/add`, { by: 1 }))
        const events = yield* Fiber.join(tail).pipe(Effect.timeout("10 seconds"))
        for (const e of events) is(ShemEvent, e)
        assert.isTrue(events.some((e) => e.wire === "invoke" && e.method === "add" && e.key === key), JSON.stringify(scope))
        assert.deepStrictEqual(events.at(-1)!.wire, "end")
      }
    }))

  it.live("a refusal, a missing actor and a missing route reach the core as typed errors", () =>
    Effect.gen(function*() {
      const bare = ShemClient.make({ connection: { url: dev.url, types: TYPES }, base: dev.url })
      const refused = yield* Effect.exit(bare.actors("counter", { limit: 1, after: null }))
      assert.isTrue(Exit.isFailure(refused))
      assert.strictEqual(Exit.isFailure(refused) && (refused.cause.reasons[0] as any).error.kind, "refused", "no token")
      const missing = yield* Effect.flip(client().inspect("counter", "create:no-such-actor"))
      assert.oneOf(missing.kind, ["not-found"])
      const noType = yield* Effect.flip(client().actors("nosuch", { limit: 1, after: null }))
      assert.oneOf(noType.kind, ["not-found", "refused"])
    }))
})

describe("the Shem client over shem dev: writes", () => {
  it.live("create, call and submit: each answer decodes, and the actor shows the turn", () =>
    Effect.gen(function*() {
      const created = (yield* provided(runWrite(Write.Create({ type: "counter", argument: { start: 40 } })))) as Created
      is(Created, created)
      assert.include(keysOf("counter"), created.key)
      const result = yield* provided(runWrite(Write.Call({ type: "counter", key: created.key, method: "add", argument: { by: 2 } })))
      assert.strictEqual(result, 42)
      const receipt = (yield* provided(runWrite(Write.Submit({ type: "counter", key: created.key, method: "add", argument: { by: 3 } })))) as Receipt
      is(Receipt, receipt)
      assert.deepStrictEqual(receipt.actor, { actor: "counter", key: created.key })
      for (let i = 0; i < 100 && (yield* client().inspect("counter", created.key)).turn < 3; i++) yield* Effect.sleep("50 millis")
      const d = yield* client().inspect("counter", created.key)
      assert.strictEqual(d.state, 45)
      assert.strictEqual(d.turn, 3, "create, call and submit: three turns")
    }))

  it.live("cancel: a receipt whose call has ended is not cancelled, and its end is the call's", () =>
    Effect.gen(function*() {
      const { key } = yield* client().create("counter", { start: 0 })
      const receipt = yield* client().submit("counter", key, "add", { by: 7 })
      for (let i = 0; i < 100 && (yield* client().inspect("counter", key)).turn < 2; i++) yield* Effect.sleep("50 millis")
      const answer = (yield* provided(runWrite(Write.Cancel({ receipt })))) as Cancelled
      is(Cancelled, answer)
      assert.deepStrictEqual(answer, { cancelled: false, end: { result: 7 } })
      // (as `shem cancel` answers it)
      assert.deepStrictEqual(JSON.parse(dev.shem(["cancel", JSON.stringify(receipt), "--yes"])), answer)
    }))

  it.live("cancelTimer: a pending timer is dropped once; the second time it is not pending", () =>
    Effect.gen(function*() {
      const { key } = yield* client().create("counter", { start: 0 })
      const timer = Schema.decodeUnknownSync(TimerRef)(JSON.parse(dev.shem(["trigger", "counter", key, "add", `{"by":1}`, "--at", "2099-01-01T00:00:00Z"])))
      const first = (yield* provided(runWrite(Write.CancelTimer({ timer })))) as TimerCancelled
      is(TimerCancelled, first)
      assert.deepStrictEqual(first, { cancelled: true })
      assert.deepStrictEqual(yield* client().cancelTimer(timer), { cancelled: false })
    }))

  it.live("an argument the method's Schema refuses, and a method the actor lacks, are refusals", () =>
    Effect.gen(function*() {
      const { key } = yield* client().create("counter", { start: 0 })
      const bad = yield* Effect.flip(client().call("counter", key, "add", { by: "two" }))
      assert.strictEqual(bad.kind, "refused")
      assert.include(bad.message, "Schema")
      const none = yield* Effect.flip(client().call("counter", key, "nosuch", {}))
      assert.oneOf(none.kind, ["refused", "not-found"])
      assert.include(none.message, "nosuch")
    }))
})

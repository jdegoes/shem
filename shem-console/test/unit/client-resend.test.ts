// Ticket 398, unit: what the Shem client does with a connection lost before any answer (src/core/client.ts,
// decision 936). Over a fetch that rejects as Node's does on a reset (`TypeError: fetch failed`, its cause
// ECONNRESET): a read is sent once more and answers, and fails unreachable only when the second is lost too; a
// write is sent once and fails, saying it may or may not have been made.
import { assert, describe, it } from "vitest"
import { Effect, Exit } from "effect"
import * as ShemClient from "../../src/core/client.ts"

const reset = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) })
const page = () => new Response(JSON.stringify({ actor: "counter", actors: [], next: null }), { status: 200 })
const created = () => new Response(JSON.stringify({ key: "create:1" }), { status: 200 })

/** A client over a fetch that loses the first `lost` requests, recording each one's method. */
const over = (lost: number) => {
  const sent: Array<string> = []
  const fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    sent.push(init?.method ?? "GET")
    if (sent.length <= lost) throw reset()
    return init?.method === "POST" ? created() : page()
  }) as typeof globalThis.fetch
  return { sent, client: ShemClient.make({ connection: { url: "http://shem.test", types: ["counter"] }, base: "http://shem.test", fetch }) }
}
const failure = <A>(exit: Exit.Exit<A, unknown>) => Exit.isFailure(exit) ? (exit.cause.reasons[0] as any).error as { kind: string; message: string } : undefined

describe("a connection lost before any answer", () => {
  it("a read is sent once more, and answers", async () => {
    const { sent, client } = over(1)
    assert.deepStrictEqual((await Effect.runPromise(client.actors("counter", { limit: 1, after: null }))).actors, [])
    assert.deepStrictEqual(sent, ["GET", "GET"])
  })

  it("a read lost twice fails unreachable, and is not sent a third time", async () => {
    const { sent, client } = over(2)
    const e = failure(await Effect.runPromiseExit(client.inspect("counter", "create:1")))
    assert.strictEqual(e?.kind, "unreachable")
    assert.match(e?.message ?? "", /ECONNRESET/)
    assert.deepStrictEqual(sent, ["GET", "GET"])
  })

  for (const [name, write] of [
    ["create", (c: ShemClient.ShemClientShape) => c.create("counter", { start: 0 })],
    ["call", (c: ShemClient.ShemClientShape) => c.call("counter", "create:1", "add", { by: 1 })],
    ["submit", (c: ShemClient.ShemClientShape) => c.submit("counter", "create:1", "add", { by: 1 })]
  ] as const)
    it(`a ${name} is sent once, and fails saying it may or may not have been made`, async () => {
      const { sent, client } = over(1)
      const e = failure(await Effect.runPromiseExit(write(client) as Effect.Effect<unknown, unknown>))
      assert.strictEqual(e?.kind, "unreachable")
      assert.match(e?.message ?? "", /may or may not have been made/)
      assert.deepStrictEqual(sent, ["POST"])
    })
})

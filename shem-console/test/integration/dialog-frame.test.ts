// Ticket 208, integration: the dialog frame's write (src/core/dialog-frame.ts's `sendOnce`, what `FrameWrite` runs)
// against #331's throwaway `shem dev` SQLite app, with today's write, an invoke (`call`). Behind #331's capability
// stub, one actor's call is answered with a refusal body (`409 {"refused": {...}}`, decision 1151's shape) and
// another's with a provider's 501: the frame reads the refusal and its next actions (Open turn N, Preview again),
// sends nothing again, and takes the 501 as unsupported, not refused. Through the stub's forward the same call does
// the write. Shem serves no expected-turn guard yet: a wrong expected turn on a real Shem is a todo for ticket 242,
// whose operator writes carry the turn they expect (decision 758).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { Effect, Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import * as ShemClient from "../../src/core/client.ts"
import { frameOf, nextActionsOf, sendOnce } from "../../src/core/dialog-frame.ts"
import { Write } from "../../src/core/dialogs.ts"
import { type Route, startStub, type Stub, tableOf } from "../fixture/capability-stub.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"

let dev: Dev, stub: Stub, moved: string, golemish: string, plain: string
const refusal = (key: string) => ({ _tag: "ExpectedTurn", actor: { actor: "counter", key }, expected: 1, turn: 2, by: { method: "add", at: "2026-12-31T10:46:02.000Z" } })
beforeAll(async () => {
  dev = await startDev()
  const create = () => (JSON.parse(dev.shem(["create", "counter", `{"start":0}`])) as { key: string }).key
  ;[moved, golemish, plain] = [create(), create(), create()]
  const at = (key: string) => `^/counter/${encodeURIComponent(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/add$`
  const base = tableOf("shem-sqlite")
  const routes: ReadonlyArray<Route> = [
    { name: "refused-call", method: "POST", match: at(moved), answer: { status: 409, body: { error: `refused: counter ${moved} is at turn 2, not 1`, refused: refusal(moved) } } },
    { name: "unsupported-call", method: "POST", match: at(golemish), answer: { status: 501, body: { error: "calls are not served here", unsupported: "call", instead: "golem agent invoke" } } },
    ...base.routes
  ]
  stub = await startStub({ ...base, id: "dialog-frame", routes }, dev.url, dev.headers)
}, 180_000)
afterAll(async () => { await stub?.close(); await dev?.stop() }, 60_000)
printLogOnFailure(() => [dev])

const layer = () => Layer.merge(Reactivity.layer, Layer.succeed(ShemClient.ShemClient, ShemClient.make({
  connection: { url: stub.url, types: dev.types }, base: stub.url, headers: dev.headers
})))
const call = (key: string) => Write.Call({ type: "counter", key, method: "add", argument: { by: 1 } })
const run = (write: Write) => Effect.runPromise(sendOnce(write).pipe(Effect.provide(layer())))
const posts = (key: string) => stub.requests.filter((r) => r.method === "POST" && r.path.includes(encodeURIComponent(key))).length

describe("the dialog frame's write, behind the capability stub", () => {
  it("a refused write comes back as its refusal, with Open turn 2 then Preview again, and is sent once", async () => {
    const phase = await run(call(moved))
    assert.strictEqual(phase._tag, "Refused")
    const r = (phase as Extract<typeof phase, { _tag: "Refused" }>).refusal
    assert.deepStrictEqual(r, refusal(moved) as never)
    assert.deepStrictEqual(nextActionsOf(r), [{ _tag: "OpenTurn", turn: 2 }, { _tag: "PreviewAgain" }])
    assert.strictEqual(posts(moved), 1, "nothing is sent again")
  }, 60_000)

  it("a 501 is not a refusal: unsupported, with the provider's instead, sent once", async () => {
    const phase = await run(call(golemish))
    assert.strictEqual(phase._tag, "Unsupported")
    assert.strictEqual((phase as Extract<typeof phase, { _tag: "Unsupported" }>).instead, "golem agent invoke")
    assert.strictEqual(posts(golemish), 1)
    const f = frameOf({ write: call(golemish), connection: { name: "golem", url: stub.url, types: dev.types, production: false }, readAt: null, now: Date.now(), unsupported: ["invoke"] })
    assert.isTrue(f.disabled, "the action is disabled for the connection from then on")
  }, 60_000)

  it("through the stub's forward, the same call does the write: done, and the actor's turn moves on", async () => {
    const turn = () => (JSON.parse(dev.shem(["inspect", "counter", plain, "--json"])) as { turn: number }).turn
    const before = turn()
    const phase = await run(call(plain))
    assert.deepStrictEqual(phase, { _tag: "Done", answer: 1 })
    assert.strictEqual(turn(), before + 1)
  }, 60_000)

  it.todo("a write with a wrong expected turn on a real Shem is refused with its next action (ticket 242: the operator writes carry the turn they expect, decision 758)")
})

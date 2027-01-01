// Ticket 398, integration: the Shem client and a pooled connection the server closed. A server with Shem's keep-alive
// and its guard (test/fixture/keep-alive-server.mjs, a process of its own) answers a read; then this process's event
// loop is held 12 s, past the server's 5 s, so it cannot see the server close the idle connection. The next read may
// go out on that connection and be reset (whether it does is a race inside the HTTP client, test/unit/client-
// resend.test.ts holds the rule itself); either way the read answers.
import { execFileSync, spawn } from "node:child_process"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { Effect } from "effect"
import * as ShemClient from "../../src/core/client.ts"
import { fetchPooled } from "../fixture/no-keep-alive.ts"
import { PACKAGE, stopTree } from "../fixture/shem-dev.ts"

let server: ReturnType<typeof spawn>, url: string
beforeAll(async () => {
  server = spawn(process.execPath, [join(PACKAGE, "test", "fixture", "keep-alive-server.mjs")], { stdio: ["ignore", "pipe", "inherit"] })
  url = `http://127.0.0.1:${await new Promise<string>((go) => server.stdout!.once("data", (d) => go(String(d).trim())))}`
}, 30_000)
afterAll(async () => { await stopTree(server) }, 30_000)

describe("a pooled connection the server closed while this process could not see it", () => {
  it("a read after it answers", async () => {
    const sent: Array<string> = []
    // (the runtime's pooling fetch, not the project's closing one: this test is of the pooled connection, ticket 508)
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => { sent.push(init?.method ?? "GET"); return fetchPooled(input, init) }) as typeof globalThis.fetch
    const client = ShemClient.make({ connection: { url, types: ["counter"] }, base: url, fetch })
    // (in one fiber, so the read after the hold is sent before the loop turns and could read the close)
    const page = await Effect.runPromise(Effect.gen(function*() {
      yield* client.actors("counter", { limit: 1, after: null })
      execFileSync("sleep", ["12"])
      return yield* client.actors("counter", { limit: 1, after: null })
    }))
    assert.deepStrictEqual(page.actors, [])
    console.log(`[keep-alive] requests sent: ${sent.join(", ")} (a third GET is the read resent after a reset)`)
  }, 60_000)
})

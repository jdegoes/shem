// Ticket 197, `npm run golem` (test/golem/run.mjs, ticket 198's guards: SHEM_CONSOLE_GOLEM_OK=1 and the RSS stop,
// decision 1021): the capability map probed against a throwaway Golem server of code/shem-golem's harness, with
// shem-golem's app deployed, matches what its router answers on each route (test/fixture/capability-map.ts). It makes
// one counter, far from the 10 000 agents that take Golem to its memory limit (tickets 106 and 109), so it runs alone:
// `SHEM_CONSOLE_GOLEM_OK=1 npm run golem -- test/golem/capabilities.test.ts`.
import { assert, describe, it } from "vitest"
import { Effect } from "effect"
import { probe, stateOf } from "../../src/core/capabilities.ts"
import { matches } from "../fixture/capability-map.ts"

const http = process.env.SHEM_GOLEM_HTTP
if (http === undefined) throw new Error("SHEM_GOLEM_HTTP is not set: the golem tier runs only under code/shem-golem's harness (test/golem/vitest.mjs)")
const base = `${http.replace(/\/+$/, "")}/shem`
/** The router's inspection token (code/shem-golem/src/main.ts). */
const headers = { authorization: "Bearer shem-inspect-test" }

describe("the capability map on Golem", () => {
  it("the router: each capability as it answers it, with the inspection token; named golem, it inspects no agent (decision 986)", async () => {
    const key = `arg:${JSON.stringify({ start: Date.now() })}`
    const made = await fetch(`${base}/counter/${encodeURIComponent(key)}/next`, { method: "POST", signal: AbortSignal.timeout(120_000) })
    assert.strictEqual(made.status, 200, await made.text())
    // (the provider named, as the web backend and the terminal name it)
    const asked: Array<string> = []
    const map = await matches(base, headers, "counter", { provider: "golem", asked })
    assert.strictEqual(map && stateOf(map, "list"), "on")
    // (the requests the probe sent to the real router: none to an agent, `/shem/counter/<key>` or its history)
    assert.isAbove(asked.length, 0, "the map was asked")
    assert.deepStrictEqual(asked.filter((a) => /^GET \/shem\/counter\/[^/?]+/.test(a)), [], `no inspect sent: ${asked.join(", ")}`)
    assert.ok(asked.some((a) => a === "GET /shem/counter"), `the list was asked: ${asked.join(", ")}`)
  })

  it("fails closed: without the token, or with another, the connect says the token is refused", async () => {
    for (const given of [{}, { authorization: "Bearer not-shem-inspect-test" }]) {
      const result = await Effect.runPromise(probe({ url: base, headers: given, types: ["counter"] }))
      assert.isTrue(result._tag === "Failed" && result.failure.kind === "token-refused", JSON.stringify(result))
    }
  })
})

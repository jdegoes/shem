// Ticket 331, unit: the capability stub's recorded tables (test/fixture/capability-stub.ts). Each parses with its
// Schema, answers each route it lists as recorded, and refuses the rest as that version would.
import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { answerOf, Table, TABLES, tableOf } from "../fixture/capability-stub.ts"

/** One request per route a table can list, and what it is. */
const REQUESTS = [
  ["list", "GET", "/order?limit=100"],
  ["inspect", "GET", `/order/${encodeURIComponent('arg:{"id":"o-48213"}')}`],
  ["events", "GET", "/?events"],
  ["events", "GET", "/?events&actor=order&key=x"],
  ["call", "POST", "/order/k/pay"],
  ["history", "GET", "/order/k/history?limit=10"]
] as const

describe("the capability stub's tables", () => {
  for (const table of TABLES)
    it(`${table.id}: parses, answers each route it lists as recorded, and refuses the rest`, () => {
      Schema.decodeUnknownSync(Table)(JSON.parse(JSON.stringify(table)))
      const listed = new Set(table.routes.map((r) => r.name))
      for (const [name, method, path] of REQUESTS) {
        const { route, answer } = answerOf(table, method, path)
        if (listed.has(name)) {
          assert.strictEqual(route, name, `${method} ${path}`)
          assert.deepStrictEqual(answer, table.routes.find((r) => r.name === name)!.answer)
        } else {
          assert.strictEqual(route, null, `${table.id} has no ${name}`)
          assert.deepStrictEqual(answer, table.refuse)
        }
      }
      assert.strictEqual(answerOf(table, "DELETE", "/order/k").route, null, "a method it has no route for")
      for (const c of table.capabilities) assert.isTrue(listed.has(c), `${table.id}: capability ${c} has its route`)
    })

  it("the providers' forms differ where their routers do: history", () => {
    assert.strictEqual(answerOf(tableOf("shem-sqlite"), "GET", "/a/k/history").answer, "forward")
    assert.deepInclude(answerOf(tableOf("shem-cluster"), "GET", "/a/k/history").answer as object, { status: 501 })
    assert.deepInclude(answerOf(tableOf("shem-cloudflare"), "GET", "/a/k/history").answer as object, { status: 501 })
    assert.deepStrictEqual(answerOf(tableOf("shem-golem"), "GET", "/a/k/history").answer, { status: 200, body: { turns: [], next: null } })
    assert.strictEqual(answerOf(tableOf("shem-before-events"), "GET", "/?events").route, null)
    assert.throws(() => tableOf("shem-none"))
  })
})

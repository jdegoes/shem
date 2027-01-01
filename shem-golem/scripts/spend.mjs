// Ticket 513 on Golem: the ShemHttp router's `GET /<harness>/<key>` carries the harness's `spend` (unit `steps`, limit
// its `maxSteps`, the running prompts), read from the agent's snapshot as every provider reads it (`inspectedOf`, with
// the reader `Harness.loop` declares), so Golem's hosted harness, src/actors.ts's `harness` (maxSteps 16 by default),
// keeps its declaration: no prompt while none runs, before a prompt and after one has ended; a counter has no `spend`
// key. The harness's model here answers at once (src/main.ts), so no prompt is read mid-way: prompts held at a step are
// checked on memory, Cluster and Cloudflare (shem/test/harness-spend.ts, ticket513 there), through the same code. Run
// by test.sh: node scripts/spend.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { check, checks, get, request } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
const json = async (r) => ({ status: r.status, body: await r.json() })

checks(async () => {
await check("golem-spend", async () => {
  const key = encodeURIComponent(`arg:${JSON.stringify({ instructions: `spend ${run}`, workspace: null })}`)
  assert.equal((await request(`/harness/${key}/history`, { method: "POST" })).status, 200)
  const before = await json(await get(`/harness/${key}`))
  assert.equal(before.status, 200)
  assert.deepEqual(before.body.spend, { unit: "steps", limit: 16, prompts: [] }, "before a prompt")
  const prompted = await request(`/harness/${key}/prompt`, { method: "POST", body: JSON.stringify({ text: "hello" }) })
  assert.equal(prompted.status, 200, await prompted.text())
  const after = await json(await get(`/harness/${key}`))
  assert.deepEqual(after.body.spend, { unit: "steps", limit: 16, prompts: [] }, "after it ended")
  assert.deepEqual(after.body.serving, [])
  const c = encodeURIComponent(`arg:${JSON.stringify({ start: run })}`)
  assert.equal((await request(`/counter/${c}/next`, { method: "POST" })).status, 200)
  const counter = await json(await get(`/counter/${c}`))
  assert.equal(counter.status, 200)
  assert.ok(!("spend" in counter.body), "a counter has no spend")
})
})

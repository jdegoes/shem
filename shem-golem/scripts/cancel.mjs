// Ticket 70 on Golem: the ShemHttp router's `POST /<actor>/<key>/<method>/receipts/<handle>/cancel` interrupts a
// submitted call with Shem's own interruption (as a caller that goes away does), not Golem's cancel-invocation. A
// `hangs` actor's `hang` (never ends) cancelled: `{cancelled: true, end: {interrupted: true}}`, an attachment waiting
// ends interrupted (409), the actor serves it no more (`open` 0), a later attach answers interrupted, a second cancel
// `cancelled: false`; its `drip` (one element, then never ends) cancelled mid-stream: the attachment has the element,
// then its interrupted end. A counter's ended `add` answers its result (`cancelled: false`) and its attach still does;
// a handle never submitted, and a receipt rebuilt with another method, answer `{cancelled: false, end:
// {interrupted: true}}`; 404 an unknown actor or method, 400 a key the constructor refuses. `shem cancel --url --yes`
// prints the route's answer (exit 0). (One known agent at a time: no agent is listed or found.)
// Run by test.sh: node scripts/cancel.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { base, check, checks, request, runShem, sleep } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
const post = (path, body) => request(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const hangsKey = `arg:${JSON.stringify({ run: run * 10 + 7 })}`
const hangs = `/hangs/${encodeURIComponent(hangsKey)}`
// (a counter of its own: `run * 10 + 7` was inspect.mjs's counter too, advanced there first, so add answered 3 more)
const counterStart = run * 100 + 70
const counterKey = `arg:${JSON.stringify({ start: counterStart })}`
const counter = `/counter/${encodeURIComponent(counterKey)}`
const submit = async (path, body) => {
  const r = await post(`${path}/receipts`, body)
  assert.equal(r.status, 202, await r.clone().text())
  return r.json()
}
const cancel = async (path, handle) => {
  const r = await post(`${path}/receipts/${encodeURIComponent(handle)}/cancel`)
  assert.equal(r.status, 200, await r.clone().text())
  return r.json()
}
const attach = (path, handle) => post(`${path}/receipts/${encodeURIComponent(handle)}`)
const open = async () => JSON.parse(await (await post(`${hangs}/open`)).text())
const cancelledTrue = { cancelled: true, end: { interrupted: true } }
const nothing = { cancelled: false, end: { interrupted: true } }

checks(async () => {
await check("golem-cancel-running", async () => {
  const { handle } = await submit(`${hangs}/hang`)
  const waiting = attach(`${hangs}/hang`, handle)
  for (let i = 0; i < 100 && (await open()) !== 1; i++) await sleep(100)
  assert.equal(await open(), 1, "the hang is served")
  assert.deepEqual(await cancel(`${hangs}/drip`, handle), nothing, "a receipt rebuilt with another method")
  assert.equal(await open(), 1, "a receipt rebuilt with another method interrupts nothing")
  assert.deepEqual(await cancel(`${hangs}/hang`, handle), cancelledTrue)
  assert.equal(await open(), 0, "once cancel answers, the actor serves it no more")
  const w = await waiting
  assert.deepEqual([w.status, await w.json()], [409, { interrupted: true }])
  const later = await attach(`${hangs}/hang`, handle)
  assert.deepEqual([later.status, await later.json()], [409, { interrupted: true }])
  assert.deepEqual(await cancel(`${hangs}/hang`, handle), nothing)
})
await check("golem-cancel-stream", async () => {
  const { handle } = await submit(`${hangs}/drip`)
  const r = await attach(`${hangs}/drip`, handle)
  const reader = r.body.getReader()
  let text = ""
  for (const until = Date.now() + 60_000; !text.includes("\n"); ) {
    if (Date.now() > until) assert.fail(`no element: ${text}`)
    const { value, done } = await reader.read()
    if (done) break
    text += new TextDecoder().decode(value)
  }
  assert.deepEqual(await cancel(`${hangs}/drip`, handle), cancelledTrue)
  for (;;) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value) }
  const lines = text.trim().split("\n").map((l) => JSON.parse(l))
  assert.deepEqual(lines, [{ element: 1 }, { interrupted: true }], text)
})
await check("golem-cancel-ended", async () => {
  const { handle } = await submit(`${counter}/add`, { by: 2 })
  const ended = await attach(`${counter}/add`, handle)
  assert.deepEqual([ended.status, await ended.json()], [200, counterStart + 2])
  assert.deepEqual(await cancel(`${counter}/add`, handle), { cancelled: false, end: { result: counterStart + 2 } })
  const again = await attach(`${counter}/add`, handle)
  assert.deepEqual([again.status, await again.json()], [200, counterStart + 2])
  assert.deepEqual(await cancel(`${hangs}/hang`, `never-${run}`), nothing, "a handle never submitted")
  assert.equal((await request(`${hangs}/hang/receipts/x/cancel`)).status, 405)
  assert.equal((await post(`/hangz/${encodeURIComponent(hangsKey)}/hang/receipts/x/cancel`)).status, 404)
  assert.equal((await post(`${hangs}/hng/receipts/x/cancel`)).status, 404)
  assert.equal((await post(`/hangs/${encodeURIComponent('arg:{"run":"x"}')}/hang/receipts/x/cancel`)).status, 400)
})
await check("golem-cancel-cli-url", async () => {
  const receipt = JSON.stringify(await submit(`${hangs}/hang`))
  const r = await runShem(["cancel", receipt, "--yes", "--url", base])
  assert.deepEqual([r.status, r.stdout.trim()], [0, JSON.stringify(cancelledTrue)], r.stderr)
  const again = await runShem(["cancel", receipt, "--yes", "--url", base])
  assert.deepEqual([again.status, again.stdout.trim(), again.stderr.trim()], [0, JSON.stringify(nothing), "shem: the call had already ended; nothing was cancelled"])
})
})

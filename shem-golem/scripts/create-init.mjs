// Ticket 404 on Golem: a create over HTTP (the router's `POST /counter`) puts its `init` where Golem's events come
// from. The router's `GET /?events` answers 501 (scripts/events.mjs), and `shem events <actor> <key> --golem` follows
// one agent's oplog from where it ends when the follow begins (decision 502), so no follow can be running before a
// create, whose key is new: a live line for a create waits on a stream across actors (ticket 265). What is checked here
// is the source such a stream reads: the created counter's agent's oplog (`golem agent oplog`), mapped as `--golem`
// maps it (the core's `oplogEvents`), holds one `init` for the key the create answered, its first event, and the call
// made after it follows it.
// Run by test.sh: node scripts/create-init.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero
// on a failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { check, checks, command, request } from "./inspection-checks.mjs"
import { golemAgentId, oplogEvents } from "../../shem/dist/src/shem/cli/events.js"
import { oplogDocuments } from "../../shem/dist/src/shem/internal/history.js"

const run = Number(process.argv[2] ?? Date.now())
const start = run * 100 + 4
checks(async () => {
await check("golem-create-init", async () => {
  const created = await request("/counter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start }) })
  const body = await created.text()
  assert.equal(created.status, 200, body)
  const { key } = JSON.parse(body)
  assert.match(key, /^create:/)
  assert.equal(await (await request(`/counter/${encodeURIComponent(key)}/next`, { method: "POST" })).text(), String(start + 1))
  const oplog = await command("golem", ["agent", "oplog", golemAgentId("counter", key), "--format", "json", "-L"])
  assert.equal(oplog.status, 0, oplog.stderr)
  const events = oplogEvents(oplogDocuments(oplog.stdout), "counter", key)
  const shapes = events.map((e) => [e.actor, e.key, e.wire, e.method ?? null])
  assert.deepEqual(shapes.filter((s) => s[2] === "init"), [["counter", key, "init", null]], `one init: ${JSON.stringify(events)}`)
  assert.deepEqual(shapes.slice(0, 2), [["counter", key, "init", null], ["counter", key, "invoke", "next"]], `the init first, then the call: ${JSON.stringify(events)}`)
})
})

// Ticket 66 on Golem: the ShemHttp router's `GET /<actor>/<key>` shows one actor, read-only, by its agent's `inspect`
// method, asked only once Golem's host metadata says the agent is there (no list, no find, no REST call), behind its
// inspection gate (src/main.ts: a bearer token), as Http.handler does: the counter's state as the calls left it, no
// mode, no open calls; inspecting twice shows the same and changes nothing the counter holds; a key never created (an
// argument key never called, an unknown create: key) is 404 and leaves no agent behind (asked again, Golem's metadata
// still has none: 404 again, not the agent's own answer; and the type's listing, `GET /counter`, has none); 401
// without the token; 400 for a key the constructor refuses; and `shem inspect --url` printing the state.
// Run by test.sh: node scripts/inspect.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { base, check, checks, get, getAnon, request, runShem, token, withToken } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
const post = (path, body) => request(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const start = run * 10 + 7
const key = `arg:${JSON.stringify({ start })}`
const never = `arg:${JSON.stringify({ start: run * 10 + 8 })}`
const path = (k) => `/counter/${encodeURIComponent(k)}`
checks(async () => {
await check("golem-inspect-state", async () => {
  for (let i = 0; i < 2; i++) assert.equal((await post(`${path(key)}/next`)).status, 200)
  const r = await get(path(key))
  assert.equal(r.status, 200, await r.clone().text())
  assert.equal(r.headers.get("cache-control"), "no-store")
  const doc = await r.json()
  assert.deepEqual([doc.actor, doc.key, doc.readable, doc.state, doc.mode, doc.calls, doc.serving], ["counter", key, true, start + 2, null, [], []])
  assert.equal(typeof doc.turn, "number")
  assert.deepEqual(await (await get(path(key))).json(), doc, "the same document again")
  assert.equal(await (await post(`${path(key)}/next`)).text(), String(start + 3), "inspecting changed nothing the counter holds")
})
await check("golem-inspect-missing", async () => {
  for (const k of [never, "create:00000000-0000-0000-0000-000000000000"]) {
    for (let i = 0; i < 2; i++) {
      const r = await get(path(k))
      assert.equal(r.status, 404, await r.clone().text())
      assert.deepEqual(await r.json(), { error: `no actor "counter" with key ${JSON.stringify(k)}` })
    }
  }
  // (and the type's listing, `GET /counter`, Golem's own list of its agents, has neither: no agent was made for them)
  const listed = await get("/counter?limit=1000")
  assert.equal(listed.status, 200, await listed.clone().text())
  const keys = (await listed.json()).actors.map((a) => a.key)
  for (const k of [never, "create:00000000-0000-0000-0000-000000000000"]) assert.ok(!keys.includes(k), `${k} listed`)
})
await check("golem-inspect-gate", async () => {
  // (no credentials, or another token: 401 before anything, whatever the route would answer: 200, 400 or 404)
  for (const p of [path(key), path(never), path('arg:"x"'), `/nosuch/${encodeURIComponent("arg:")}`]) {
    assert.equal((await getAnon(p)).status, 401, `${p} without credentials`)
    assert.equal((await withToken(p, "wrong")).status, 401, `${p} with another token`)
  }
  assert.equal((await get(path('arg:"x"'))).status, 400)
  assert.equal((await get(`/nosuch/${encodeURIComponent("arg:")}`)).status, 404)
})
await check("golem-inspect-cli", async () => {
  const r = await runShem(["inspect", "counter", JSON.stringify({ start }), "--state", "--url", base, "--header", `Authorization: Bearer ${token}`])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), String(start + 3))
})
})

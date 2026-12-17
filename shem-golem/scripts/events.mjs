// Ticket 68 on Golem: the ShemHttp router has no process-wide stream of its agents' events, so its `GET /?events`
// answers 501 (Cache-Control: no-store; {"error", "unsupported": "events", "instead"} naming `--golem`) behind its
// inspection gate (src/main.ts: a bearer token; 401 without it), and `shem events --url` exits 5. No log line is
// written per delivery (decision 502): `shem events counter <key> --golem -- -L` follows the counter's agent's oplog
// through `golem agent oplog` (its `deliver` invocations' wires, and the end it hands its caller's inbox): a call to
// the counter's next prints its invoke and its end. `--golem` without a key exits 2. (One known agent's oplog: no
// agent is listed or found.)
// Run by test.sh: node scripts/events.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { base, check, checks, get, getAnon, request, runShem, token, withToken } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
// (a counter of its own: `run * 10 + 8` is inspect.mjs's key never created)
const start = run * 100 + 68
const key = `arg:${JSON.stringify({ start })}`
checks(async () => {
await check("golem-events-unsupported", async () => {
  for (const q of ["", "&actor=counter", `&actor=counter&key=${encodeURIComponent(key)}`]) {
    const r = await get(`/?events${q}`)
    assert.equal(r.status, 501, `${q}: ${await r.clone().text()}`)
    assert.equal(r.headers.get("cache-control"), "no-store")
    const body = await r.json()
    assert.deepEqual(Object.keys(body).sort(), ["error", "instead", "unsupported"])
    assert.equal(body.unsupported, "events")
    assert.match(body.instead, /--golem/)
  }
  // (no credentials, or another token: 401 before the 501, whatever the scope)
  for (const q of ["", "&actor=counter", `&actor=counter&key=${encodeURIComponent(key)}`, "&actor=nosuch"]) {
    assert.equal((await getAnon(`/?events${q}`)).status, 401, `${q} without credentials`)
    assert.equal((await withToken(`/?events${q}`, "wrong")).status, 401, `${q} with another token`)
  }
})
await check("golem-events-cli-url", async () => {
  const r = await runShem(["events", "--url", base, "--header", `Authorization: Bearer ${token}`])
  assert.equal(r.status, 5, r.stderr)
  assert.equal(r.stdout, "")
  assert.match(r.stderr, /cannot stream its events here: use shem events <actor> <key> --golem/)
  const k = await runShem(["events", "counter", "--golem"])
  assert.equal(k.status, 2, k.stderr)
})
await check("golem-events-golem", async () => {
  // (the counter's agent made first, so its oplog has an agent to follow)
  assert.equal((await request(`/counter/${encodeURIComponent(key)}/next`, { method: "POST" })).status, 200)
  // (the follow, bounded by its own --for 90s, and killed at 120 s if it outlives that)
  const following = runShem(["events", "counter", JSON.stringify({ start }), "--golem", "--limit", "2", "--for", "90s", "--", "-L"], { timeout: 120_000 })
  // (the follow begun, its first read of the oplog done, before the call it follows)
  await new Promise((go) => setTimeout(go, 8000))
  assert.equal(await (await request(`/counter/${encodeURIComponent(key)}/next`, { method: "POST" })).text(), String(start + 2))
  const { status: code, stdout: out, stderr: err } = await following
  assert.equal(code, 0, err)
  const lines = out.trim().split("\n").map((l) => JSON.parse(l))
  assert.deepEqual(lines.map((l) => [l.actor, l.key, l.wire, l.method ?? null, l.end ?? null]), [["counter", key, "invoke", "next", null], ["counter", key, "end", null, "result"]])
  assert.equal(lines[0].handle, lines[1].handle)
})
})

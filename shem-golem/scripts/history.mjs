// Ticket 69 on Golem: an actor's history is its agent's oplog. The ShemHttp router's `GET /<actor>/<key>/history`
// reads it through Golem's host oplog API, behind its inspection gate (src/main.ts: a bearer token; 401 without it):
// after `add by:=2` then `next`, its turns are the creation's init, then those two invokes (method and argument), in
// order, each with the state after it (200, no-store), paged by turn with none repeated or skipped; 400 a bad page or
// key; an actor never created 404, twice (no agent made). `shem history --url` prints it (exit 0; 2 for one never
// created). `shem history counter <key> --golem -- -L` reads the same oplog through `golem agent oplog`, alike, and
// `--raw` prints Golem's entries. Reading changes nothing: the next call answers as it would have, and no turn is added
// by the reads. (One known agent's oplog: no agent is listed or found.) Criterion 7 (501 naming cleanup) is not run
// here: this server's router has cleanup.
// Run by test.sh: node scripts/history.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs). A 500 from the route names what failed
// (the host's oplog read or its mapping) in its body, which the 200 check prints.
import assert from "node:assert/strict"
import { base, check, checks, get, getAnon, request, runShem, token, withToken } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
const start = run * 10 + 5
const key = `arg:${JSON.stringify({ start })}`
const never = JSON.stringify({ start: run * 10 + 4 })
const history = (...args) => runShem(["history", "counter", JSON.stringify({ start }), ...args])
const turnsOf = async (r) => { const got = await r; assert.equal(got.status, 0, got.stderr); return JSON.parse(got.stdout) }
checks(async () => {
await check("golem-history-route", async () => {
  assert.equal(await (await request(`/counter/${encodeURIComponent(key)}/add`, { method: "POST", body: JSON.stringify({ by: 2 }) })).text(), String(start + 2))
  assert.equal(await (await request(`/counter/${encodeURIComponent(key)}/next`, { method: "POST" })).text(), String(start + 3))
  const path = `/counter/${encodeURIComponent(key)}/history`
  // (no credentials, or another token: 401 before anything, whatever the route would answer: 200, 400 or 404)
  for (const p of [path, `${path}?limit=0`, `/counter/${encodeURIComponent('arg:"x"')}/history`, `/counter/${encodeURIComponent(`arg:${never}`)}/history`]) {
    assert.equal((await getAnon(p)).status, 401, `${p} without credentials`)
    assert.equal((await withToken(p, "wrong")).status, 401, `${p} with another token`)
  }
  const r = await get(path)
  assert.equal(r.status, 200, await r.clone().text())
  assert.equal(r.headers.get("cache-control"), "no-store")
  const h = await r.json()
  assert.deepEqual([h.actor, h.key, h.next, h.starts], ["counter", key, null, "creation"])
  const calls = h.turns.filter((t) => t.input.wire === "invoke")
  assert.deepEqual(calls.map((t) => [t.input.method, t.input.argument ?? null]), [["add", { by: 2 }], ["next", null]], JSON.stringify(h.turns))
  for (const [t, n] of [[calls[0], start + 2], [calls[1], start + 3]]) assert.ok(JSON.stringify(t.state).includes(String(n)), JSON.stringify(t))
  // (paged by turn: no turn repeated or skipped)
  const seen = []
  for (let after = 0, n = 0; n < 50; n++) {
    const p = await (await get(`${path}?limit=1&after=${after}`)).json()
    seen.push(...p.turns.map((t) => t.turn))
    if (p.next === null) break
    after = p.next
  }
  assert.deepEqual(seen, h.turns.map((t) => t.turn))
  assert.equal((await get(`${path}?limit=0`)).status, 400)
  assert.equal((await get(`/counter/${encodeURIComponent('arg:"x"')}/history`)).status, 400)
  // (an actor never created: 404, and no agent made for it, so a second read is 404 too)
  for (let i = 0; i < 2; i++) assert.equal((await get(`/counter/${encodeURIComponent(`arg:${never}`)}/history`)).status, 404)
})
await check("golem-history-cli-url", async () => {
  const r = await runShem(["history", "counter", JSON.stringify({ start }), "--url", base, "--header", `Authorization: Bearer ${token}`, "--json"])
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).turns.filter((t) => t.input.wire === "invoke").map((t) => t.input.method), ["add", "next"])
  const n = await runShem(["history", "counter", never, "--url", base, "--header", `Authorization: Bearer ${token}`])
  assert.equal(n.status, 2, n.stderr)
})
await check("golem-history-golem", async () => {
  const h = await turnsOf(history("--golem", "--json", "--", "-L"))
  assert.deepEqual([h.actor, h.key, h.next, h.starts], ["counter", key, null, "creation"])
  const calls = h.turns.filter((t) => t.input.wire === "invoke")
  assert.deepEqual(calls.map((t) => [t.input.method, t.input.argument ?? null]), [["add", { by: 2 }], ["next", null]], JSON.stringify(h.turns))
  // (the state after each: the counter's, as its state Schema encodes it, or the size of a body Golem left out)
  for (const [t, n] of [[calls[0], start + 2], [calls[1], start + 3]])
    assert.ok(JSON.stringify(t.state).includes(String(n)) || typeof t.state?.omitted === "number", JSON.stringify(t))
  assert.ok(h.turns.every((t, i) => t.turn === i + 1 && !Number.isNaN(Date.parse(t.at))))
})
await check("golem-history-paging", async () => {
  const all = (await turnsOf(history("--golem", "--json", "--", "-L"))).turns.map((t) => t.turn)
  const seen = []
  for (let after = 0, n = 0; n < 50; n++) {
    const p = await turnsOf(history("--golem", "--json", "--limit", "1", "--after", String(after), "--", "-L"))
    seen.push(...p.turns.map((t) => t.turn))
    if (p.next === null) break
    after = p.next
  }
  assert.deepEqual(seen, all)
  const raw = await history("--golem", "--raw", "--", "-L")
  assert.equal(raw.status, 0, raw.stderr)
  const entries = raw.stdout.trim().split("\n").map((l) => JSON.parse(l))
  assert.ok(entries.length > 0 && entries.every((e) => e.$type === "agent.oplog" && typeof e.index === "number"))
})
await check("golem-history-reads-only", async () => {
  const before = (await turnsOf(history("--golem", "--json", "--", "-L"))).turns.length
  await turnsOf(history("--golem", "--json", "--", "-L"))
  assert.equal((await get(`/counter/${encodeURIComponent(key)}/history`)).status, 200)
  assert.equal(await (await request(`/counter/${encodeURIComponent(key)}/next`, { method: "POST" })).text(), String(start + 4), "the next call answers as it would have")
  assert.equal((await turnsOf(history("--golem", "--json", "--", "-L"))).turns.length, before + 1, "one turn more: the call's, none for the reads")
  const r = await runShem(["history", "counter", never, "--golem", "--", "-L"])
  assert.equal(r.status, 2, `an actor never created: ${r.stderr}`)
})
})

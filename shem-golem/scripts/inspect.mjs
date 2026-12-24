// Ticket 66 on Golem: the ShemHttp router's `GET /<actor>/<key>` shows one actor, read-only, by its agent's `inspect`
// method, asked only once Golem's host metadata says the agent is there (no list, no find, no REST call), behind its
// inspection gate (src/main.ts: a bearer token), as Http.handler does: the counter's state as the calls left it, no
// mode, no open calls; inspecting twice, with at least one of Shem's own turns between (a control wire, `~tick` delivering
// the writer's `~watch`, seen in the agent's oplog, waited for: none in INTERNAL_BOUND fails, the case not made; Shem's
// own timers inspect never shows, decision 391), shows the same and changes nothing the counter holds; a key never created (an
// argument key never called, an unknown create: key) is 404 and leaves no agent behind (asked again, Golem's metadata
// still has none: 404 again, not the agent's own answer; and the type's listing, `GET /counter`, has none); 401
// without the token; 400 for a key the constructor refuses; and `shem inspect --url` printing the state.
// Run by test.sh: node scripts/inspect.mjs <run> <the main component's id>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { base, check, checks, get, getAnon, request, runShem, token, withToken } from "./inspection-checks.mjs"
import { items } from "./oplog-items.mjs"

const run = Number(process.argv[2] ?? Date.now())
const component = process.argv[3]
const api = (process.env.SHEM_GOLEM_API_URL ?? "").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
/** How long the check waits for one of Shem's own turns on the counter: the writer's watch looks every 500 ms while a
 *  call's writer is watched, backing off to its lease's 10 s; 30 s is three leases. */
const INTERNAL_BOUND = 30_000
/** The agent's invocations started at or after `since` (ms) whose wire is a control wire (`~...`, Shem's own), read
 *  from its oplog through the REST API, page by page. */
const internalSince = async (agent, since) => {
  const found = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?from=${from}&count=100`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    if (r.status !== 200) throw new Error(`the oplog of ${agent}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    for (const e of items(j.entries).map((x) => x.entry ?? x)) {
      if (e.type !== "AgentInvocationStarted" || Date.parse(e.timestamp) < since) continue
      const t = /"t":"(~[^"]+)"/.exec(JSON.stringify(e).replace(/\\+/g, ""))?.[1]
      if (t !== undefined) found.push(`${t} at ${e.timestamp}`)
    }
    if (!j.next || (j.entries ?? []).length === 0) return found
    from = j.next.nextOplogIndex
  }
}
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
  // (Shem's own turns counted from here: the first inspection's answer read)
  const firstAt = Date.now()
  assert.deepEqual([doc.actor, doc.key, doc.readable, doc.state, doc.mode, doc.calls, doc.serving], ["counter", key, true, start + 2, null, [], []])
  assert.equal(typeof doc.turn, "number")
  // (asked again once one of Shem's own turns has run since: its oplog shows it, waited for, at most INTERNAL_BOUND;
  // none, the case is not made, and the check fails so. None moves what inspect shows, decision 391; mutant
  // inspect-control-timers, its timers listed. A difference named field by field: the assertion's own diff is cut to
  // its first lines)
  const agent = `ShemCounter(${JSON.stringify(key)})`
  let internal = []
  for (const until = Date.now() + INTERNAL_BOUND; internal.length === 0 && Date.now() < until; ) {
    internal = await internalSince(agent, firstAt)
    if (internal.length === 0) await new Promise((r) => setTimeout(r, 500))
  }
  assert.ok(internal.length > 0, `case not made: no turn of Shem's own ran on ${agent} within ${INTERNAL_BOUND} ms of the first inspection`)
  console.log(`# golem-inspect-state: Shem's own turns between the inspections: ${internal.slice(0, 5).join(", ")}`)
  const again = await (await get(path(key))).json()
  const differ = [...new Set([...Object.keys(doc), ...Object.keys(again)])].filter((k) => JSON.stringify(doc[k]) !== JSON.stringify(again[k]))
  assert.deepEqual(differ, [], `the same document again: ${differ.map((k) => `${k} ${JSON.stringify(doc[k])?.slice(0, 200)} then ${JSON.stringify(again[k])?.slice(0, 200)}`).join("; ")}`)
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

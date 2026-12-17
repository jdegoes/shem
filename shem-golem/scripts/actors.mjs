// Ticket 65 on Golem: the ShemHttp router's `GET /<actor>` lists a type's live actors from one `workers/find` listing
// through Golem's REST API (decision 502: an admin API, behind the inspection gate; src/main.ts: a bearer token), as
// Http.handler does: the counters this run made, by key, in key order and paged, each with its `created` time (Golem's
// `createdAt`; Golem keeps no last-active time, so no `active`); 401 without the token; 404 for an unknown type; 400 for
// a bad page; and `shem actors --url` printing the same keys.
// Run by test.sh: node scripts/actors.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
// The paged walk reads a few pages, not the whole type a page at a time: each page is one `workers/find` listing of
// every counter on the server (decision 502), so walking the server's 80-odd counters one per page made 80 listings
// and held golem-actors-paged silent past test.sh's 2-minute progress bound (the run stopped it as hung).
import assert from "node:assert/strict"
import { base, check, checks, get, getAnon, request, runShem, token, withToken } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
const post = (path, body) => request(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const keys = [1, 2, 3].map((i) => `arg:${JSON.stringify({ start: run * 10 + i })}`)
/** A page of the counters' listing: its keys and its `next`. */
const page = async (limit, after) => {
  const r = await get(`/counter?limit=${limit}${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`)
  assert.equal(r.status, 200, await r.clone().text())
  assert.equal(r.headers.get("cache-control"), "no-store")
  const body = await r.json()
  return { keys: body.actors.map((a) => a.key), next: body.next }
}
/** Every counter key the router lists (at most 1000 a page, following `next`, at most 10 pages). */
const all = async () => {
  const out = []
  let after
  for (let i = 0; i < 10; i++) {
    const p = await page(1000, after)
    out.push(...p.keys)
    if (p.next === null) return out
    after = p.next
  }
  throw new Error("no last page in 10 of 1000")
}
checks(async () => {
await check("golem-actors-list", async () => {
  for (const k of keys) assert.equal((await post(`/counter/${encodeURIComponent(k)}/next`)).status, 200)
  const listed = await all()
  for (const k of keys) assert.ok(listed.includes(k), `${k} listed`)
  assert.deepEqual(listed, [...listed].sort(), "in key order")
  assert.equal(new Set(listed).size, listed.length, "each once")
})
await check("golem-actors-times", async () => {
  const r = await get("/counter?limit=1000")
  assert.equal(r.status, 200, await r.clone().text())
  const body = await r.json()
  const now = Date.now()
  for (const k of keys) {
    const a = body.actors.find((x) => x.key === k)
    assert.ok(a, `${k} listed`)
    assert.equal(typeof a.created, "string", `${k}: no created in ${JSON.stringify(a)}`)
    const t = Date.parse(a.created)
    assert.ok(!Number.isNaN(t) && new Date(t).toISOString() === a.created, `${k}: created ${a.created} is not ISO 8601`)
    // (made by this run: within the last hour, and not after now, allowing for clocks a little apart)
    assert.ok(t > now - 3_600_000 && t <= now + 60_000, `${k}: created ${a.created}, now ${new Date(now).toISOString()}`)
    assert.equal(a.active, undefined, "Golem keeps no last-active time")
  }
  // (every listed actor carries a time: Golem gives one for each agent)
  assert.ok(body.actors.every((a) => typeof a.created === "string"), "every actor has created")
})
await check("golem-actors-paged", async () => {
  // (from the key before this run's three, one a page: the three, each once, in order, each page's `next` its last
  // key; then a page of two from the start agrees with the whole listing's first two)
  const whole = await all()
  const first = whole.indexOf(keys[0])
  assert.ok(first >= 0, `${keys[0]} listed`)
  let after = first === 0 ? undefined : whole[first - 1]
  const walked = []
  for (let i = 0; i < keys.length; i++) {
    const p = await page(1, after)
    assert.equal(p.keys.length, 1, `page ${i}: ${JSON.stringify(p)}`)
    assert.equal(p.next, p.keys[0], "next is the page's last key")
    walked.push(p.keys[0])
    after = p.next
  }
  assert.deepEqual(walked, whole.slice(first, first + keys.length))
  assert.deepEqual(walked, keys)
  const two = await page(2)
  assert.deepEqual(two.keys, whole.slice(0, 2))
  assert.deepEqual((await page(2, two.next)).keys, whole.slice(2, 4), "the page after the cursor")
})
await check("golem-actors-gate", async () => {
  for (const path of ["/counter", "/nosuch", "/counter?limit=0"]) {
    assert.equal((await getAnon(path)).status, 401, `${path} without credentials`)
    assert.equal((await withToken(path, "wrong")).status, 401, `${path} with another token`)
  }
  assert.equal((await get("/nosuch")).status, 404)
  assert.equal((await get("/counter?limit=0")).status, 400)
  assert.equal((await get("/counter?after=x")).status, 400)
})
await check("golem-actors-cli", async () => {
  const r = await runShem(["actors", "counter", "--url", base, "--header", `Authorization: Bearer ${token}`, "--limit", "1000"])
  assert.equal(r.status, 0, r.stderr)
  const printed = r.stdout.split("\n").filter((l) => l !== "")
  for (const k of keys) assert.ok(printed.includes(k), `${k} printed`)
})
})

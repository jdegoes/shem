// Tickets 21 and 25: through the ShemHttp router, a call with `Prefer: respond-async` and a `Trigger-At` header (RFC
// 3339) is kept by Golem until it runs, as Http.handler keeps it through its provider: a function's
// (`POST /fn/<name>`, as Golem's `triggerFunction` keeps it, in a timer agent, `ShemFunction("timers-<i>")`, armed
// with the call and its `run` scheduled by Golem, an agent never deleted, the call run on a pooled worker at its time,
// decisions 598 and 599) and an actor method's (`POST /<actor>/<key>/<method>`, its `triggerAt`, kept among the actor's
// own timers, decision 504), each answered with the timer's reference, with
// `Idempotency-Key` as the key, answered 202 once kept; 400 for a time that is none, an argument that does not decode,
// or a function or method that streams or receives. With `Prefer: respond-async` alone, the call is sent now (202). The
// caller goes at once: a function's triggerAt and an actor method's are each sent through Http.provider from a child
// process that then ends.
// Before the fix the router read neither header: it ran each call at once and answered at its end.
// Run by test.sh: node scripts/http-trigger-at.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { deleting, skipUnlessDeleting } from "./deletion.mjs"
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Http, Idempotency, ShemProvider } from "shem"

const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const Stamp = Fn.define("stamp", { argument: { run: Schema.String, n: Schema.Number }, result: Schema.Number })
const Marker = Actor.define("marker", { methods: { mark: { argument: { run: Schema.String, n: Schema.Number }, result: Schema.Number } } })

// (the child: Fn.client(Stamp).triggerAt through Http.provider, then this process ends)
if (process.argv[2] === "--trigger") {
  const [, , , tag, due, key] = process.argv
  await Effect.runPromise(Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Stamp).triggerAt(new Date(Number(due)), { run: tag, n: 1 }), key),
    ShemProvider.remote({ functions: [Stamp] }).pipe(Layer.provideMerge(Http.provider(base)))))
  process.exit(0)
}
// (the child: Actor.client(Marker)().mark.triggerAt through Http.provider, then this process ends)
if (process.argv[2] === "--trigger-actor") {
  const [, , , tag, due, key] = process.argv
  await Effect.runPromise(Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Marker)().mark.triggerAt(new Date(Number(due)), { run: tag, n: 1 }), key),
    ShemProvider.remote({ actors: [Marker] }).pipe(Layer.provideMerge(Http.provider(base)))))
  process.exit(0)
}

const run = process.argv[2]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** What `stamp`'s runs reported to `TriggerLog(<tag>)`. */
const log = (tag) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${tag}")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`no result in: ${out.slice(0, 300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
const until = async (what, ms, f) => {
  const deadline = Date.now() + ms
  while (!(await f())) { if (Date.now() > deadline) throw new Error(`${what}, after ${ms} ms`); await sleep(500) }
}
const post = async (path, body, headers = {}) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers, ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
/** Not run before `due` (looked at until shortly before it), then run once, with `key`, at its time. */
const keptUntil = async (tag, due, key, worker) => {
  while (Date.now() < due - 2500) {
    const early = log(tag)
    if (early.length !== 0) throw new Error(`ran ${due - early[0].at} ms before its time: ${JSON.stringify(early)}`)
    await sleep(1000)
  }
  await until("it did not run", due - Date.now() + 25000, async () => log(tag).length > 0)
  await sleep(3000)
  const es = log(tag)
  if (es.length !== 1 || es[0].n !== 1 || es[0].key !== key) throw new Error(`ran otherwise than once with its key ${key}: ${JSON.stringify(es)}`)
  if (es[0].at < due - 50) throw new Error(`ran ${due - es[0].at} ms before its time`)
  if (!es[0].agent.startsWith(worker)) throw new Error(`ran in ${es[0].agent}`)
}
/** A triggered function call's helpers, once it has run in `worker` (its agent id): a call kept for later, or run now,
 *  runs on one of its component's pooled workers (`ShemFunction("w-3-<j>-<i>")`, decisions 598 and 599: a kept call
 *  waits in a timer agent, `timers-<i>`, and claims a worker at its time), never deleted, with deletion on or off. */
const reclaimed = async (worker, timed, name) => {
  const handle = JSON.parse(worker.slice("ShemFunction(".length, -1))
  if (!/^w-3-\d+-\d+$/.test(handle)) throw new Error(`${timed ? "a call kept for later" : "a call run now"} ran in ${worker}, not a pooled worker`)
  if (!deleting) return skipUnlessDeleting(`${name}-helpers-gone`)
  const component = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
  const status = async (agent) => {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` } })
    await r.text()
    return r.status
  }
  if ((await status(worker)) !== 200) throw new Error(`the pooled worker ${worker} is gone: it is never deleted`)
}
const respondAsync = { prefer: "respond-async" }
const marker = `/marker/${encodeURIComponent("arg:")}/mark`

// ticket 21: a function's triggerAt through Http.provider, its caller's process ended at once: Golem runs it once,
// with its key, at its time (in a worker agent)
await check("router-fn-trigger-at", async () => {
  const tag = `${run}-fn-at`, due = Date.now() + 12000, key = `t21-${run}`
  execFileSync("node", [fileURLToPath(import.meta.url), "--trigger", tag, String(due), key], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  await keptUntil(tag, due, key, "ShemFunction(")
  await reclaimed(log(tag)[0].agent, true, "router-fn-trigger-at")
})

// ticket 21, the route by hand: what is refused, and `Prefer: respond-async` alone (sent now, 202)
await check("router-fn-trigger-at-routes", async () => {
  const at = new Date(Date.now() + 60000).toISOString()
  const body = (tag) => JSON.stringify({ run: tag, n: 1 })
  assert.equal((await post("/fn/stamp", body(`${run}-fn-no`), { ...respondAsync, "trigger-at": "not a time" })).status, 400, "a Trigger-At that is no time")
  assert.equal((await post("/fn/hrtotal", JSON.stringify({ start: 1 }), { ...respondAsync, "trigger-at": at })).status, 400, "a function that streams and receives")
  assert.equal((await post("/fn/stamp", JSON.stringify({ run: 5, n: 1 }), { ...respondAsync, "trigger-at": at })).status, 400, "an argument that does not decode")
  assert.equal((await post(`/fn/nosuch${run}`, "{}", { ...respondAsync, "trigger-at": at })).status, 404, "a function not served")
  const tag = `${run}-fn-now`
  const sent = await post("/fn/stamp", body(tag), { ...respondAsync, "idempotency-key": `t21n-${run}` })
  assert.deepEqual(sent, { status: 202, text: "null" })
  await until("it did not run", 25000, async () => log(tag).length > 0)
  await sleep(2000)
  const es = log(tag)
  assert.equal(es.length, 1, JSON.stringify(es))
  assert.equal(es[0].key, `t21n-${run}`)
  // (run now, its holder the router, which ended: no waker, and its worker not cancelled by that end, `triggered`)
  await reclaimed(es[0].agent, false, "router-fn-trigger-at-routes")
  // (the refused ones ran nothing)
  assert.deepEqual(log(`${run}-fn-no`), [])
})

// ticket 25: an actor method's triggerAt through the router, its caller gone once answered (and the router's agent
// deleted): Golem runs it once, with its key (the call it makes derives its key from the invocation's), at its time
await check("router-actor-trigger-at", async () => {
  const tag = `${run}-actor-at`, due = Date.now() + 12000, key = `t25-${run}`
  const kept = await post(marker, JSON.stringify({ run: tag, n: 1 }), { ...respondAsync, "trigger-at": new Date(due).toISOString(), "idempotency-key": key })
  // (its body the timer's reference, ticket 71: before, `null`)
  assert.equal(kept.status, 202, kept.text)
  const ref = JSON.parse(kept.text)
  assert.deepEqual([ref.actor?.actor, typeof ref.actor?.key, ref.method, /^t-./.test(ref.timer)], ["marker", "string", "mark", true], kept.text)
  await keptUntil(tag, due, Idempotency.derive(key, "mark", "request", 0), "ShemFunction(")
})

// ticket 25 through Http.provider: an actor method's triggerAt from a child process that ends at once (it sends the
// route above and awaits its 202): Golem runs it once, with its key, at its time
await check("router-actor-trigger-at-provider", async () => {
  const tag = `${run}-actor-provider`, due = Date.now() + 12000, key = `t25p-${run}`
  execFileSync("node", [fileURLToPath(import.meta.url), "--trigger-actor", tag, String(due), key], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  await keptUntil(tag, due, Idempotency.derive(key, "mark", "request", 0), "ShemFunction(")
})

// ticket 25, the route by hand: what is refused, and `Prefer: respond-async` alone (sent now, 202)
await check("router-actor-trigger-at-routes", async () => {
  const at = new Date(Date.now() + 60000).toISOString()
  const tag = `${run}-actor-no`
  assert.equal((await post(marker, JSON.stringify({ run: tag, n: 1 }), { ...respondAsync, "trigger-at": "not a time" })).status, 400, "a Trigger-At that is no time")
  assert.equal((await post(`/hrcounter/${encodeURIComponent('arg:{"start":1}')}/count`, JSON.stringify({ to: 2 }), { ...respondAsync, "trigger-at": at })).status, 400, "a method that streams")
  assert.equal((await post(`/hrcounter/${encodeURIComponent('arg:{"start":1}')}/sum`, "", { ...respondAsync, "trigger-at": at })).status, 400, "a method that receives")
  assert.equal((await post(marker, JSON.stringify({ run: 5, n: 1 }), { ...respondAsync, "trigger-at": at })).status, 400, "an argument that does not decode")
  assert.equal((await post(`/hrcounter/${encodeURIComponent(`create:never-t25-${run}`)}/next`, "", { ...respondAsync, "trigger-at": at })).status, 404, "an id never created")
  const now = `${run}-actor-now`
  const sent = await post(marker, JSON.stringify({ run: now, n: 1 }), { ...respondAsync, "idempotency-key": `t25n-${run}` })
  assert.deepEqual(sent, { status: 202, text: "null" })
  await until("it did not run", 25000, async () => log(now).length > 0)
  await sleep(2000)
  const es = log(now)
  assert.equal(es.length, 1, JSON.stringify(es))
  assert.equal(es[0].key, Idempotency.derive(`t25n-${run}`, "mark", "request", 0))
  assert.deepEqual(log(tag), [])
})
// the respond-async protocol and the order of checks, as Http.handler keeps them: a 202 answering `Prefer: respond-async`
// carries `Preference-Applied: respond-async`, and, for a request with `Trigger-At`, `Trigger-At` with the time kept (as
// `toISOString` prints it); `Trigger-At` is strict RFC 3339 (a date-time with `T`, `t` or a space, seconds, an optional
// fraction, `Z`, `z` or an offset, and a real date), anything else 400, refused before the actor or method is looked up
// (before: no such headers; `new Date` read `1` and `Dec 24 2026`, and rolled `2026-02-30` over to March; an unknown
// method with `Trigger-At: soon` was 404)
const postH = async (path, body, headers) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers, body })
  return { status: r.status, text: await r.text(), applied: r.headers.get("preference-applied"), at: r.headers.get("trigger-at") }
}
await check("router-trigger-at-protocol", async () => {
  const fn = (tag) => ["/fn/stamp", JSON.stringify({ run: tag, n: 1 })], actor = (tag) => [marker, JSON.stringify({ run: tag, n: 1 })]
  for (const [route, name] of [[fn, "function"], [actor, "actor method"]]) {
    for (const bad of ["1", "Dec 24 2026", "2026-02-30T00:00:00Z", "2026-12-24T10:00Z", "2026-12-24T10:00:00", "2026-12-24T24:00:00Z", "2026-12-24T10:00:00+25:00"]) {
      const [path, body] = route(`${run}-bad`)
      const r = await postH(path, body, { ...respondAsync, "trigger-at": bad })
      assert.equal(r.status, 400, `${name}, Trigger-At ${bad}: ${r.status} ${r.text}`)
    }
    const due = Date.now() + 60000, iso = new Date(due).toISOString()
    const offset = new Date(due + 2 * 3600000).toISOString().replace("T", " ").replace("Z", "+02:00")
    for (const good of [iso, iso.replace("T", "t").replace("Z", "z"), offset, iso.replace(/\.\d+Z$/, "Z")]) {
      const [path, body] = route(`${run}-good`)
      const r = await postH(path, body, { ...respondAsync, "trigger-at": good })
      const kept = new Date(good.replace(" ", "T").toUpperCase()).toISOString()
      assert.deepEqual([r.status, r.applied, r.at], [202, "respond-async", kept], `${name}, Trigger-At ${good}: ${r.text}`)
    }
    const [path, body] = route(`${run}-async`)
    const r = await postH(path, body, respondAsync)
    assert.deepEqual([r.status, r.applied, r.at], [202, "respond-async", null], `${name}, respond-async alone: ${r.text}`)
  }
  // (on any POST, a Trigger-At that is no time, or an instant outside years 0000 to 9999, is refused first, whatever the
  // path: before the actor type, the method or the function is looked up, and on routes that do not read it)
  const receipts = `/marker/${encodeURIComponent("arg:")}/mark/receipts`, tooLong = `/a${run}/b/c/d/e/f`
  for (const path of [`/marker/${encodeURIComponent("arg:")}/nosuch`, `/nosuch${run}/k/m`, `/fn/nosuch${run}`, "/nosuch", receipts, tooLong, "/marker"])
    for (const bad of ["soon", "10000-01-01T00:00:00Z"])
      assert.equal((await postH(path, "{}", { ...respondAsync, "trigger-at": bad })).status, 400, `${path} with Trigger-At: ${bad}`)
  // (a valid one is ignored on every route but an actor's method and a function: answered as without it, and a
  // creation still creates)
  const valid = { "trigger-at": new Date(Date.now() + 60000).toISOString() }
  for (const [path, body] of [["/nosuch", "{}"], [tooLong, "{}"], [receipts, JSON.stringify({ run: `${run}-receipt`, n: 1 })], ["/marker", ""]]) {
    const plain = await postH(path, body, {}), timed = await postH(path, body, valid)
    assert.deepEqual([timed.status, timed.at], [plain.status, null], `${path} with a valid Trigger-At: ${timed.status} ${timed.text}; without: ${plain.status} ${plain.text}`)
  }
  const created = await postH("/marker", "", valid)
  assert.ok(created.status === 200 && created.text.includes("create:"), `a creation with a valid Trigger-At: ${created.status} ${created.text}`)
  assert.deepEqual(log(`${run}-bad`), [])
})
process.exit(failed ? 1 : 0)

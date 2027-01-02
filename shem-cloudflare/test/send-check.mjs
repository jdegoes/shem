// Ticket 540: `send` over a kept-open connection that workerd closes before it reads the request written on it.
// Workerd (KJ's HTTP server) closes a kept-open connection idle `IDLE_CLOSE`; a stall of its thread lets that timer
// fire before it reads a request already written, and the connection ends unanswered ("other side closed"):
// stream-bounds' SB-CF3 and SB-CF5 lost their `/refuse` so under load, their isolate busy with 9,000,000-character
// elements for about 6 s (its 1 s lease renewals late by as much). The stall is made here by stopping workerd, the
// test's own child, by its PID (SIGSTOP, then SIGCONT):
// - SC-1: a request written on a connection kept open, workerd stopped `IDLE_CLOSE` with it unread, is answered once
//   workerd goes on: sent again, once, on another connection. (With `send` as before the ticket it failed, "fetch
//   failed: other side closed".)
// - SC-2: a request on a new connection that workerd closes unanswered (it read the request, then was killed: "other
//   side closed", as for SC-1's connection, but on a connection never answered on) is not sent again: it fails, saying
//   the socket closed. Sent again, it would find no workerd.
// - SC-3: an unkeyed POST written on a kept-open connection that workerd, stopped past its idle close, closes unread
//   is not sent again: it fails, saying the socket closed. No byte of an answer does not prove workerd never read it,
//   and a write made twice would hide what the tests look for.
// - SC-4: the same POST carrying its own idempotency key is sent again and answered (the provider's dedupe answers a
//   second delivery once).
// - SC-5 (ticket 576): a wait's long poll (`/__poll`, test/long-poll.mjs), written on a kept-open connection that
//   workerd, stopped past its idle close, closes unread, is sent again and answered. A poll is a read: the Worker makes
//   its request again and again until the answer changes. (Sent as a POST, as before the ticket, it failed, "other side
//   closed".)
// - SC-6 (ticket 624): a look at what an object has stored (`/store-peek`, test/store-peek.mjs), written on a kept-open
//   connection that workerd, stopped past its idle close, closes unread, is sent again and answered. A look is a read,
//   and goes as a GET. (Sent as an unkeyed POST, as before the ticket, it failed, "other side closed": ADV84-CF1 in
//   main's full Cloudflare suite, its isolate busy with 2000 timers.)
import assert from "node:assert/strict"
import { execSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Miniflare } from "./miniflare-temp.mjs"
import { dispatch, newPoll, pollWith } from "./long-poll.mjs"
import { watch } from "./store-peek.mjs"
import * as sending from "./send.mjs"

const { send } = sending
// (the idle close, from send.mjs; as before the ticket, where it is not exported, its measured 5 s)
const IDLE_CLOSE = sending.IDLE_CLOSE ?? 5000
const resends = () => sending.resent?.count ?? 0
const script = `let seen = false
export default { async fetch(r) {
  const path = new URL(r.url).pathname
  if (path === "/seen") return new Response(String(seen))
  if (path === "/slow") { seen = true; await new Promise((done) => setTimeout(done, 600000)) }
  return new Response("pong " + path)
} }`
/** Workerd's processes: this process's children (the test's own, by PID). */
const workerds = () => String(execSync(`pgrep -P ${process.pid} workerd || true`)).split("\n").filter(Boolean).map(Number)
const signal = (pids, sig) => { for (const p of pids) process.kill(p, sig) }
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 8).join("\n  ")}`) }
}
await check("SC-1 a request written on a kept-open connection that workerd, stopped past its idle close, closes unread is sent again and answered", async () => {
  const mf = new Miniflare({ modules: true, compatibilityDate: "2026-08-01", script })
  try {
    assert.equal(await (await send(mf, "http://shem/first")).text(), "pong /first")
    const pids = workerds()
    assert.ok(pids.length > 0, "workerd's process found")
    const before = resends()
    signal(pids, "SIGSTOP")
    let answer
    try {
      answer = send(mf, "http://shem/second").then(async (r) => ({ text: await r.text() }), (e) => ({ failed: String(e?.message ?? e) }))
      await new Promise((r) => setTimeout(r, IDLE_CLOSE))
    } finally { signal(pids, "SIGCONT") }
    const heard = await answer
    assert.deepEqual(heard, { text: "pong /second" }, "the request written while workerd was stopped")
    assert.equal(resends() - before, 1, "sent again once, over another connection")
  } finally { await mf.dispose() }
})
await check("SC-2 a request on a new connection that workerd closes unanswered is not sent again: it fails, saying the socket closed", async () => {
  const mf = new Miniflare({ modules: true, compatibilityDate: "2026-08-01", script })
  try {
    await mf.ready
    const pids = workerds()
    assert.ok(pids.length > 0, "workerd's process found")
    const before = resends()
    const answer = send(mf, "http://shem/slow").then(async (r) => ({ text: await r.text() }), (e) => ({ failed: String(e?.message ?? e) }))
    // (the request read, its handler waiting: seen over a connection of its own, dispatchFetch's, not send's pool;
    // then workerd gone, its connection closed with no answer)
    while ((await (await mf.dispatchFetch("http://shem/seen")).text()) !== "true") await new Promise((r) => setTimeout(r, 20))
    signal(pids, "SIGKILL")
    const heard = await answer
    assert.ok(heard.failed !== undefined && /other side closed/.test(heard.failed), `the request: ${JSON.stringify(heard)}`)
    assert.equal(resends() - before, 0, "not sent again")
  } finally { await mf.dispose().catch(() => {}) }
})
/** SC-1's order for one request: answered on a kept-open connection, workerd stopped `IDLE_CLOSE` with `init`'s
 *  request written and unread, then let go on. What the request heard, and how many times `send` sent it again. */
const closedUnread = async (init) => {
  const mf = new Miniflare({ modules: true, compatibilityDate: "2026-08-01", script })
  try {
    assert.equal(await (await send(mf, "http://shem/first")).text(), "pong /first")
    const pids = workerds()
    assert.ok(pids.length > 0, "workerd's process found")
    const before = resends()
    signal(pids, "SIGSTOP")
    let answer
    try {
      answer = send(mf, "http://shem/write", init).then(async (r) => ({ text: await r.text() }), (e) => ({ failed: String(e?.message ?? e) }))
      await new Promise((r) => setTimeout(r, IDLE_CLOSE))
    } finally { signal(pids, "SIGCONT") }
    return { heard: await answer, resent: resends() - before }
  } finally { await mf.dispose() }
}
await check("SC-3 an unkeyed POST written on a kept-open connection that workerd, stopped past its idle close, closes unread is not sent again: it fails, saying the socket closed", async () => {
  const { heard, resent } = await closedUnread({ method: "POST", body: "{}" })
  assert.ok(heard.failed !== undefined && /other side closed/.test(heard.failed), `the POST: ${JSON.stringify(heard)}`)
  assert.equal(resent, 0, "not sent again")
})
await check("SC-4 a POST carrying its own idempotency key, on a kept-open connection workerd closes unread, is sent again and answered", async () => {
  const { heard, resent } = await closedUnread({ method: "POST", body: "{}", headers: { "idempotency-key": "send-check-sc4" } })
  assert.deepEqual(heard, { text: "pong /write" }, "the keyed POST")
  assert.equal(resent, 1, "sent again once")
})
await check("SC-5 a wait's long poll written on a kept-open connection that workerd, stopped past its idle close, closes unread is sent again and answered", async () => {
  // (a Worker wrapped in `withLongPoll`, its module beside this file's, answering `/n` with what it has counted)
  const here = dirname(fileURLToPath(import.meta.url))
  const mf = new Miniflare({ compatibilityDate: "2026-08-01", modulesRoot: here, modules: [
    { type: "ESModule", path: join(here, "send-check-poll.mjs"), contents: `import { withLongPoll } from "./long-poll-worker.mjs"
export default withLongPoll({ fetch: () => new Response("0") })` },
    { type: "ESModule", path: join(here, "long-poll-worker.mjs") }
  ] })
  try {
    const heard = newPoll()
    // (the wait's first look, a plain request, over the connection then kept open; its next, a long poll)
    assert.equal(await (await pollWith(heard, () => dispatch(mf, "http://shem/n"))).text(), "0")
    const pids = workerds()
    assert.ok(pids.length > 0, "workerd's process found")
    const before = resends()
    signal(pids, "SIGSTOP")
    let answer
    try {
      answer = pollWith(heard, () => dispatch(mf, "http://shem/n")).then(async (r) => ({ text: await r.text() }), (e) => ({ failed: String(e?.message ?? e) }))
      await new Promise((r) => setTimeout(r, IDLE_CLOSE))
    } finally { signal(pids, "SIGCONT") }
    assert.deepEqual(await answer, { text: "0" }, "the long poll written while workerd was stopped")
    assert.equal(resends() - before, 1, "sent again once, over another connection")
  } finally { await mf.dispose() }
})
await check("SC-6 a look at what an object has stored, written on a kept-open connection that workerd, stopped past its idle close, closes unread, is sent again and answered", async () => {
  // (an object wrapped in `peekable`, its module beside this file's, and the Worker in `withStorePeek`)
  const here = dirname(fileURLToPath(import.meta.url))
  const mf = new Miniflare({ compatibilityDate: "2026-08-01", modulesRoot: here, durableObjects: { SHEM: "Peeked" }, modules: [
    { type: "ESModule", path: join(here, "send-check-peek.mjs"), contents: `import { peekable, withStorePeek } from "./store-peek-worker.mjs"
class Plain { constructor(state) { this.state = state } async fetch() { return new Response("plain") } }
export class Peeked extends peekable(Plain) {}
export default withStorePeek({ fetch: () => new Response("0") })` },
    { type: "ESModule", path: join(here, "store-peek-worker.mjs") }
  ] })
  try {
    const look = watch(mf, "sc6/arg:")
    // (the first look, answered at once, over the connection then kept open; the next waits for a change, up to 1 s)
    const first = await look()
    assert.equal(typeof first.stamp, "string", "the first look answered")
    const pids = workerds()
    assert.ok(pids.length > 0, "workerd's process found")
    const before = resends()
    signal(pids, "SIGSTOP")
    let answer
    try {
      answer = look().then((s) => ({ stamp: s.stamp }), (e) => ({ failed: String(e?.message ?? e) }))
      await new Promise((r) => setTimeout(r, IDLE_CLOSE))
    } finally { signal(pids, "SIGCONT") }
    assert.deepEqual(await answer, { stamp: first.stamp }, "the look written while workerd was stopped")
    assert.equal(resends() - before, 1, "sent again once, over another connection")
  } finally { await mf.dispose() }
})
process.exit(failed ? 1 : 0)

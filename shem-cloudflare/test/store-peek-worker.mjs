// For a test's Worker: what a Durable Object has stored, read from its storage without waking its actor (a wire would
// load it, and send what it holds), answered by long poll. Imported by a test's Worker source (as
// `../test/store-peek-worker.mjs`) and asked through test/store-peek.mjs: a test cuts the runtime, or waits, on what an
// object has stored, never at fixed times.

/** How long a look waits for what is stored to change, and how often the object looks meanwhile. */
const WAIT = 1_000
const LOOK = 10

// (FNV-1a over a string: a stamp that changes when anything stored does)
const hash = (h, s) => { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h }

/** What the object has stored: its keys counted by kind (`timer`, `out`, `hostParts`, ...), its outbox counted by
 *  destination (an actor's name, or the kind of address), which of `find` some stored value holds, whether an alarm is
 *  set, and a stamp of what is stored. */
const lookAt = async (storage, find) => {
  const keys = {}, outbox = {}, found = {}
  let h = 2166136261, strings = ""
  for (const [k, v] of await storage.list()) {
    // (a string stored in parts, a snapshot's chunks, read whole as well)
    if (typeof v === "string") strings += v
    const kind = k.split(/[:#]/)[0]
    keys[kind] = (keys[kind] ?? 0) + 1
    const text = JSON.stringify(v)
    if (kind === "out" && typeof v?.text === "string") {
      const to = JSON.parse(v.text).to
      const d = to?.kind === "actor" ? to.actor : to?.kind ?? "?"
      outbox[d] = (outbox[d] ?? 0) + 1
    }
    for (const f of find) if (text.includes(f)) found[f] = true
    h = hash(h, `${k}=${text};`)
  }
  for (const f of find) if (strings.includes(f)) found[f] = true
  const alarm = (await storage.getAlarm()) !== null
  return JSON.stringify({ keys, outbox, found, alarm, stamp: (h >>> 0).toString(16) })
}

/** The test's ShemActor: `/store-peek` answered from storage (`{ after, find }`: answered once what it would say
 *  differs from `after`, what the test last heard, or after `WAIT` ms; at once without one). */
export const peekable = (Base) => class extends Base {
  constructor(state, env) {
    // (the submitted invocations' records and their marks the object reads, counted: each row a `list` answers, and
    // each `get` of a record, under `rcpt:` or `rexp:`; `/store-reads` answers the count and starts it again)
    const reads = { rows: 0 }
    const counts = (k) => typeof k === "string" && (k.startsWith("rcpt:") || k.startsWith("rexp:"))
    const storage = new Proxy(state.storage, {
      get(t, k) {
        if (k === "list") return async (o) => { const m = await t.list(o); for (const key of m.keys()) if (counts(key)) reads.rows++; return m }
        if (k === "get") return async (key, o) => { if (Array.isArray(key)) reads.rows += key.filter(counts).length; else if (counts(key)) reads.rows++; return t.get(key, o) }
        const v = Reflect.get(t, k, t)
        return typeof v === "function" ? v.bind(t) : v
      }
    })
    super(new Proxy(state, { get(t, k) { if (k === "storage") return storage; const v = Reflect.get(t, k, t); return typeof v === "function" ? v.bind(t) : v } }), env)
    // (named apart from the object's own members: a test's look reads storage itself, uncounted)
    this.peekReads = reads
    this.peekStorage = state.storage
  }
  /** Whether this object's alarm is held (`/store-hold`): a store that lags, deleting nothing while held; each alarm
   *  that comes meanwhile is set again 50 ms on, so it runs once released. */
  peekAlarmsHeld = false
  /** A re-attachment lost mid-answer, its record past its deadline by the time it is reached again (`/store-lapse`,
   *  `{ handle }`): the next `/attach` of `handle` is cut off after its first element, before its end, as an
   *  object's answer lost mid-way is, and each after it is answered `{"notFound":true}`, as this object answers a record past its deadline. A
   *  test's fault, the decision of what is found left to the object's own code otherwise (ticket32-retention.mjs). */
  peekLapse = undefined
  async alarm(...info) {
    if (!this.peekAlarmsHeld) return super.alarm(...info)
    await this.peekStorage.setAlarm(Date.now() + 50)
  }
  async fetch(request) {
    if (new URL(request.url).pathname === "/store-reads") { const n = this.peekReads.rows; this.peekReads.rows = 0; return new Response(JSON.stringify({ rows: n })) }
    if (new URL(request.url).pathname === "/store-hold") { this.peekAlarmsHeld = (await request.json()).held === true; return new Response("{}") }
    if (new URL(request.url).pathname === "/store-lapse") { this.peekLapse = { handle: (await request.json()).handle, cut: false }; return new Response("{}") }
    if (new URL(request.url).pathname === "/attach" && this.peekLapse !== undefined) {
      const lapse = this.peekLapse
      if ((await request.clone().json()).handle === lapse.handle) {
        if (lapse.cut) return new Response(JSON.stringify({ notFound: true }) + "\n")
        lapse.cut = true
        const answer = await super.fetch(request)
        const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader()
        let rest = "", cut = false
        const enc = new TextEncoder()
        // (ended after its first element, before its end: an answer cut off, as the Worker finds one whose object is
        // lost; ended, not errored, so the element already sent is not dropped on its way)
        return new Response(new ReadableStream({
          async pull(c) {
            if (cut) { reader.cancel().catch(() => {}); c.close(); return }
            const { done, value } = await reader.read()
            if (done) { c.close(); return }
            const lines = (rest + value).split("\n")
            rest = lines.pop() ?? ""
            for (const l of lines) {
              c.enqueue(enc.encode(l + "\n"))
              if (l.includes('"element"')) { cut = true; return }
            }
          }
        }), { status: answer.status, headers: answer.headers })
      }
    }
    const at = new URL(request.url)
    if (at.pathname !== "/store-peek") return super.fetch(request)
    // (what the look asks, in its query: a GET, ticket 624)
    const { after, find = [] } = JSON.parse(at.searchParams.get("look") ?? "{}")
    const until = Date.now() + WAIT
    let now = await lookAt(this.peekStorage, find)
    while (after !== undefined && now === after && Date.now() < until) {
      await new Promise((resume) => setTimeout(resume, LOOK))
      now = await lookAt(this.peekStorage, find)
    }
    return new Response(now)
  }
}

/** The test's Worker: `/store-peek/<object name>` sent to that object; `/store-hold/<object name>` (`{ held }`) holds
 *  its alarm or releases it; `/store-lapse/<object name>` (`{ handle }`) loses a re-attachment mid-answer. */
export const withStorePeek = (handler) => ({
  ...handler,
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    for (const route of ["/store-hold/", "/store-reads/", "/store-lapse/"])
      if (url.pathname.startsWith(route)) {
        const name = decodeURIComponent(url.pathname.slice(route.length))
        return env.SHEM.get(env.SHEM.idFromName(name)).fetch(`https://shem${route.slice(0, -1)}`, { method: "POST", body: request.body })
      }
    if (!url.pathname.startsWith("/store-peek/")) return handler.fetch(request, env, ctx)
    const name = decodeURIComponent(url.pathname.slice("/store-peek/".length))
    // (a look the object fails, or the runtime refuses, answered 503 with what was thrown, so the test says why:
    // `store-peek.mjs` reports it; a Durable Object reset or overloaded throws here)
    const began = Date.now()
    return env.SHEM.get(env.SHEM.idFromName(name)).fetch(`https://shem/store-peek${url.search}`)
      .catch((e) => new Response(JSON.stringify({ peekFailed: String(e?.stack ?? e), overloaded: e?.overloaded === true, retryable: e?.retryable === true, ms: Date.now() - began }), { status: 503 }))
  }
})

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
  async fetch(request) {
    if (new URL(request.url).pathname !== "/store-peek") return super.fetch(request)
    const { after, find = [] } = await request.json()
    const until = Date.now() + WAIT
    let now = await lookAt(this.state.storage, find)
    while (after !== undefined && now === after && Date.now() < until) {
      await new Promise((resume) => setTimeout(resume, LOOK))
      now = await lookAt(this.state.storage, find)
    }
    return new Response(now)
  }
}

/** The test's Worker: `/store-peek/<object name>` sent to that object. */
export const withStorePeek = (handler) => ({
  ...handler,
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith("/store-peek/")) return handler.fetch(request, env, ctx)
    const name = decodeURIComponent(url.pathname.slice("/store-peek/".length))
    // (a look the object fails, or the runtime refuses, answered 503 with what was thrown, so the test says why:
    // `store-peek.mjs` reports it; a Durable Object reset or overloaded throws here)
    const began = Date.now()
    return env.SHEM.get(env.SHEM.idFromName(name)).fetch("https://shem/store-peek", { method: "POST", body: request.body })
      .catch((e) => new Response(JSON.stringify({ peekFailed: String(e?.stack ?? e), overloaded: e?.overloaded === true, retryable: e?.retryable === true, ms: Date.now() - began }), { status: 503 }))
  }
})

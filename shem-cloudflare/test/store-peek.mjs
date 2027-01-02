// A test's side of test/store-peek-worker.mjs: what a Durable Object has stored, asked by long poll (each look
// answered once it changes, or after 1 s), so a test cuts the runtime, or waits, on what is stored, never at fixed
// times: on a loaded machine the stored state comes later, and the test waits for it.
import { send } from "./send.mjs"

/** Looks at the object `name` (its full name, `actor/key`), each answered once what it says changes (or after 1 s);
 *  `find`: strings to look for in its stored values. */
// (a look is a read, so it goes as a GET, what it asks in its query: `send` sends a GET again when workerd closed its
// kept-open connection unread, as a stall of its thread lets it, and an unkeyed POST it does not, ticket 624, as for a
// wait's long poll, ticket 576)
export const watch = (mf, name, find = []) => {
  let heard
  return async () => {
    const r = await send(mf, `http://shem/store-peek/${encodeURIComponent(name)}?look=${encodeURIComponent(JSON.stringify({ after: heard, find }))}`)
    const text = await r.text()
    if (r.status !== 200) throw new Error(`the look at ${name} failed: ${r.status} ${text.slice(0, 2000)}`)
    heard = text
    return JSON.parse(heard)
  }
}

/** One look at the object `name`, at once. */
export const look = (mf, name, find = []) => watch(mf, name, find)()

/** Until `ready(look)` holds for a look at `name`; `ms`, a deadline far beyond what it takes, only so a test that
 *  never sees it fails rather than waiting for ever. */
export const until = async (mf, name, ready, what, { find = [], ms = 120_000 } = {}) => {
  const look = watch(mf, name, find)
  let last
  for (const by = Date.now() + ms; Date.now() < by;) { last = await look(); if (ready(last)) return last }
  throw new Error(`${what}: not seen in ${ms / 1000} s (${name} stored ${JSON.stringify(last)})`)
}

/** Until `check()` (a value, and whether it is the one awaited) is done, or nothing moves: the check's value and what
 *  each of `names` has stored all unchanged over `still` looks in a row (each answered at a change, or after 1 s).
 *  Answers the last value. However slowly a loaded machine goes, while anything moves the test waits. */
export const settle = async (mf, names, check, { still = 10, find = [] } = {}) => {
  const looks = names.map((n) => watch(mf, n, find))
  let stamps = (await Promise.all(looks.map((l) => l()))).map((s) => s.stamp)
  let quiet = 0, value
  for (;;) {
    const was = value
    const c = await check()
    value = c.value
    if (c.done) return value
    const now = (await Promise.all(looks.map((l) => l()))).map((s) => s.stamp)
    quiet = value === was && now.every((s, i) => s === stamps[i]) ? quiet + 1 : 0
    stamps = now
    if (quiet >= still) return value
  }
}

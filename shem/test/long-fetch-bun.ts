// Ticket 581: `longFetch` chooses its transport by the runtime it runs on. Bun's `fetch` reads no dispatcher and ends a
// silent body at 300 s unless a request says `timeout: false`; Node's reads a dispatcher. No short seam exists under
// Bun (neither BUN_CONFIG_HTTP_IDLE_TIMEOUT nor a per-request `timeout: 1000` cut a 3 s wait, the console's lead found),
// so these checks assert what `longFetch` sends by injecting the `fetch` under it: the global one, replaced by a
// recorder. The real 300 s case under Bun is in the properties tier (test/properties/long-fetch-bun.ts). Needs `bun` on
// PATH. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { longFetch, longFetchOver, runtime } from "../src/shem/internal/fetch.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const fetchModule = pathToFileURL(join(resolve("."), "dist", "src", "shem", "internal", "fetch.js")).href
/** What `longFetch` handed the global `fetch`, here: the init's keys, and its `timeout` and whether it had a dispatcher. */
const seenHere = async () => {
  const real = globalThis.fetch
  let seen: Record<string, unknown> | undefined
  globalThis.fetch = (async (_: unknown, init?: Record<string, unknown>) => { seen = init; return new Response("x") }) as typeof fetch
  try { await longFetch("http://127.0.0.1:1/", { method: "POST" }) } finally { globalThis.fetch = real }
  return { runtime, method: seen?.method, timeout: seen?.timeout ?? null, dispatcher: seen?.dispatcher !== undefined }
}

// ---------------------------------------------------------------- BN1 Bun
const probe = `
const { longFetch, runtime } = await import(${JSON.stringify(fetchModule)})
let seen
globalThis.fetch = async (_, init) => { seen = init; return new Response("x") }
await longFetch("http://127.0.0.1:1/", { method: "POST" })
console.log(JSON.stringify({ runtime, method: seen?.method, timeout: seen?.timeout ?? null, dispatcher: seen?.dispatcher !== undefined }))
`
const bun = spawnSync("bun", ["-e", probe], { encoding: "utf8" })
assert.ok(bun.error === undefined, `bun is needed on PATH for ticket 581's checks: ${bun.error?.message}`)
assert.equal(bun.status, 0, `the probe under Bun: exit ${bun.status} (stderr ${bun.stderr})`)
assert.deepEqual(JSON.parse(bun.stdout.trim().split("\n").at(-1)!), { runtime: "bun", method: "POST", timeout: false, dispatcher: false },
  "under Bun, longFetch sends timeout: false and no dispatcher, the caller's init kept")
ok("BN1 under Bun, longFetch tells it is Bun and sends each request with Bun's timeout off (timeout false) and no dispatcher, the caller's init kept")

// ---------------------------------------------------------------- BN2 Node
assert.deepEqual(await seenHere(), { runtime: "node", method: "POST", timeout: null, dispatcher: true }, "under Node, longFetch gives its dispatcher")
ok("BN2 under Node, longFetch tells it is Node and gives each request its dispatcher, no timeout option")

// ---------------------------------------------------------------- BN3 anything else
let other: unknown = "unset"
const init = { method: "PUT" }
await longFetchOver((async (_: unknown, i?: unknown) => { other = i; return new Response("x") }) as typeof fetch, "other")("http://127.0.0.1:1/", init)
assert.equal(other, init, "a runtime that is neither sends the caller's init as given")
ok("BN3 on a runtime that is neither Node nor Bun, longFetch sends with its plain fetch, the caller's init as given")

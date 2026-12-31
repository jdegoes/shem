// Ticket 62, on Miniflare: `shem mcp --url` against the Worker (its local server's URL), spoken to as an MCP client
// does (JSON-RPC lines on stdin and stdout): with no module, actors and the write tools are offered, and a method's call,
// a stream and a failure answer as against Http.handler (shem's test/cli-mcp.ts): {status, result, idempotencyKey}.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Layer } from "effect"
import { host } from "./shem-cloudflare.js"
import { boom, counter, countdown, greet, ticker } from "../test/openapi-app.mjs"
const hosted = host({ actors: [counter, ticker], functions: Layer.mergeAll(greet, boom, countdown) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t62-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
// (the shem package's own bin, from its folder: the copy installed here lacks the command line's dependency,
// @effect/platform-node-shared, which a Worker never needs)
const bin = fileURLToPath(new URL("../../shem/bin/shem.mjs", import.meta.url))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
try {
  await check("T62-CF1 shem mcp --url to the Worker, with no module, offers the write tools; a method's call, a stream and a failure answer as against Http.handler", async () => {
    const url = String(await mf.ready).replace(/\/$/, "")
    const child = spawn(process.execPath, [bin, "mcp", "--url", url, "--allow-writes"], { env: { PATH: process.env.PATH ?? "" } })
    const answers = new Map()
    let rest = "", err = ""
    child.stderr.on("data", (b) => { err += b })
    child.stdout.on("data", (b) => {
      const lines = (rest + b).split("\n")
      rest = lines.pop() ?? ""
      for (const l of lines) { const m = JSON.parse(l); answers.get(m.id)?.(m) }
    })
    const ended = new Promise((done) => child.on("close", done))
    let next = 1
    const request = (method, params) => new Promise((done, fail) => {
      const id = next++
      answers.set(id, done)
      setTimeout(() => fail(new Error(`${method}: no answer in 30 s (stderr ${err})`)), 30_000).unref()
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })}\n`)
    })
    const call = async (name, args) => (await request("tools/call", { name, arguments: args })).result
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t62", version: "1" } })
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)
    const tools = (await request("tools/list")).result.tools.map((t) => t.name)
    assert.deepEqual(tools, ["actors", "methods", "inspect", "calls", "events", "call", "trigger", "create", "submit", "attach"], "no module: actors, methods, inspect, calls, events and the write tools, no list or describe")
    const added = await call("call", { actor: "counter", key: { start: 0 }, method: "add", argument: { by: 2 } })
    assert.equal(added.isError, false, JSON.stringify(added))
    assert.equal(typeof added.structuredContent.idempotencyKey, "string")
    assert.deepEqual({ ...added.structuredContent, idempotencyKey: "k" }, { status: 200, result: 2, idempotencyKey: "k" }, "counter add")
    const stream = await call("call", { function: "countdown", argument: { from: 2 } })
    assert.deepEqual([stream.isError, stream.structuredContent.elements, stream.structuredContent.result], [false, [2, 1], "liftoff"], "a stream")
    const failure = await call("call", { actor: "counter", key: { start: 0 }, method: "fail" })
    assert.deepEqual([failure.isError, failure.structuredContent.status, failure.structuredContent.error], [true, 422, "nope"], "a failure")
    child.stdin.end()
    assert.equal(await ended, 0, `stdin closed: exit 0 (stderr ${err})`)
  })
} finally {
  await mf.dispose()
}
process.exit(failed ? 1 : 0)

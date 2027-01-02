// `shem mcp --url` (ticket 62, criterion 17's Golem half) against the ShemHttp router, spoken to as an MCP client does
// (JSON-RPC lines on stdin and stdout): with no module, actors and the write tools are offered, and a call of the counter's
// `add` answers {status: 200, result, idempotencyKey} as against Http.handler (shem's test/cli-mcp.ts), running once
// (the counter's `next`, read over HTTP before and after, moves by exactly the call's 2 and its own 1). stdout carries
// JSON-RPC only, over the whole session, and closing stdin exits 0. The command is the core's bin/shem.mjs, run in a
// folder of its own outside any package (so no module is found); its child is killed on every exit path.
// Run by test.sh: node scripts/mcp-url.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure.
import { need, NO_SERVER } from "./env.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const shem = new URL("../../shem/", import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), "shem-golem-mcp-"))
const children = new Set()
process.on("exit", () => {
  for (const c of children) c.kill("SIGKILL")
  rmSync(dir, { recursive: true, force: true })
})
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const key = { start: run }
const next = async () => (await (await fetch(`${base}/counter/${encodeURIComponent(`arg:${JSON.stringify(key)}`)}/next`, { method: "POST", signal: ownSignal(60_000, routeOwn(`${base}/counter/${encodeURIComponent(`arg:${JSON.stringify(key)}`)}/next`)) })).json())

await check("mcp-url", async () => {
  const before = await next()
  assert.equal(typeof before, "number", `the counter's next: ${JSON.stringify(before)}`)
  const child = spawn(process.execPath, [join(shem, "bin/shem.mjs"), "mcp", "--url", base, "--allow-writes"], { cwd: dir, env: { PATH: process.env.PATH ?? "", GOLEM_BUILTIN_LOCAL_URL: NO_SERVER } })
  children.add(child)
  const ended = new Promise((done) => child.on("close", (code) => { children.delete(child); done(code) }))
  const answers = new Map()
  const lines = []
  let rest = "", err = ""
  child.stderr.on("data", (b) => { err += b })
  child.stdout.on("data", (b) => {
    const got = (rest + b).split("\n")
    rest = got.pop() ?? ""
    for (const l of got) {
      lines.push(l)
      let m
      try { m = JSON.parse(l) } catch { continue }
      if (m?.id !== undefined) answers.get(m.id)?.(m)
    }
  })
  let id = 0
  const request = (method, params) => new Promise((done, fail) => {
    const n = ++id
    answers.set(n, done)
    setTimeout(() => fail(new Error(`${method}: no answer in 60 s (stderr ${err})`)), 60_000).unref()
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, ...(params === undefined ? {} : { params }) })}\n`)
  })
  try {
    const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "shem-golem-mcp-url", version: "1" } })
    assert.equal(typeof init.result?.serverInfo?.name, "string", JSON.stringify(init))
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)
    const tools = (await request("tools/list")).result.tools.map((t) => t.name)
    assert.deepEqual(tools, ["actors", "methods", "inspect", "calls", "events", "call", "trigger", "create", "submit", "attach"], "no module: actors, methods, inspect, calls, events and the write tools, no list or describe")
    const added = (await request("tools/call", { name: "call", arguments: { actor: "counter", key, method: "add", argument: { by: 2 } } })).result
    assert.equal(added?.isError, false, JSON.stringify(added))
    assert.equal(typeof added.structuredContent.idempotencyKey, "string", JSON.stringify(added))
    assert.deepEqual({ ...added.structuredContent, idempotencyKey: "k" }, { status: 200, result: before + 2, idempotencyKey: "k" }, "counter add")
    assert.deepEqual(JSON.parse(added.content[0].text), added.structuredContent, "the text is the structured answer")
    child.stdin.end()
    assert.equal(await ended, 0, `stdin closed: exit 0 (stderr ${err})`)
    if (rest !== "") lines.push(rest)
    for (const l of lines) assert.equal(JSON.parse(l).jsonrpc, "2.0", `stdout carries JSON-RPC only: ${l}`)
    assert.match(err, /^shem: mcp: /m, `the start line on stderr: ${err}`)
    assert.equal(await next(), before + 3, "the call ran once")
  } finally {
    child.kill("SIGKILL")
  }
})
process.exit(failed ? 1 : 0)

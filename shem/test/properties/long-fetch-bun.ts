// Ticket 581, the real case: under Bun a body silent past Bun's own 300 s is still read whole through `longFetch`,
// while plain `fetch` on the same server is ended by Bun at 300 s (Bun 1.3.14 measured it at 300.01 s with
// `TimeoutError`, and `timeout: false` kept it open past 420 s: code/shem-console/evidence/ticket-559/). No short seam
// exists under Bun, so this waits the real 300 s, in the properties tier only; test/long-fetch-bun.ts checks, fast, that
// `longFetch` sends `timeout: false`. Both requests run at once in one Bun process, against a server in this one that
// sends its headers and a first line, then is silent SILENT ms, then ends. Needs `bun` on PATH. Prints `ok - <name>`.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const ok = (name: string) => console.log(`ok - ${name}`)
const SILENT = 310_000
const fetchModule = pathToFileURL(join(resolve("."), "dist", "src", "shem", "internal", "fetch.js")).href

const server = createServer((_, r) => {
  r.writeHead(200, { "content-type": "text/plain" }); r.flushHeaders(); r.write("first\n")
  setTimeout(() => r.end("last\n"), SILENT)
})
await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
const probe = `
const { longFetch, runtime } = await import(${JSON.stringify(fetchModule)})
const t0 = Date.now()
const read = (f) => f(${JSON.stringify(url)}).then((r) => r.text()).then((text) => ({ text, at: Date.now() - t0 }), (e) => ({ error: String(e?.name ?? e), at: Date.now() - t0 }))
const [long, plain] = await Promise.all([read(longFetch), read(fetch)])
console.log(JSON.stringify({ runtime, long, plain }))
`
try {
  const got = await new Promise<string>((done, fail) => {
    const child = spawn("bun", ["-e", probe], { stdio: ["ignore", "pipe", "pipe"] })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.on("error", (e) => fail(new Error(`bun is needed on PATH for ticket 581's checks: ${e.message}`)))
    child.on("close", (code) => code === 0 ? done(out.trim().split("\n").at(-1)!) : fail(new Error(`the probe under Bun: exit ${code} (stderr ${err})`)))
  })
  const r = JSON.parse(got) as { runtime: string; long: { text?: string; error?: string; at: number }; plain: { text?: string; error?: string; at: number } }
  console.log(`# under Bun: longFetch ${JSON.stringify(r.long)}, plain fetch ${JSON.stringify(r.plain)}`)
  assert.equal(r.runtime, "bun")
  assert.equal(r.long.text, "first\nlast\n", `longFetch under Bun, a body silent ${SILENT} ms: ${JSON.stringify(r.long)}`)
  assert.ok(r.plain.error !== undefined && r.plain.at >= 299_000 && r.plain.at < SILENT, `plain fetch under Bun was not ended at its 300 s: ${JSON.stringify(r.plain)}`)
  ok(`BP1 under Bun, longFetch reads a body silent ${SILENT / 1000} s whole, past the 300 s at which Bun ends plain fetch's`)
} finally { server.close() }

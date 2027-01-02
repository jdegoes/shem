// Probes Node fetch's default 300 s limits against Shem's own readers.
// argv[2]: path to code/shem in a built worktree.
import { createServer } from "node:http"
import { spawn } from "node:child_process"
const shem = process.argv[2]
const server = createServer((req, res) => {
  // /slow: never answers (headers timeout); anything else: 200 ndjson, then silence (body timeout)
  if (req.url.startsWith("/slow")) return
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" })
  res.flushHeaders()
})
server.listen(0, "127.0.0.1", async () => {
  const url = `http://127.0.0.1:${server.address().port}`
  const t0 = Date.now()
  const at = () => ((Date.now() - t0) / 1000).toFixed(1)
  const cli = new Promise((done) => {
    const p = spawn(process.execPath, [`${shem}/bin/shem.mjs`, "events", "--url", url], { stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    p.stdout.on("data", (d) => { out += d })
    p.stderr.on("data", (d) => { out += d })
    const kill = setTimeout(() => p.kill("SIGINT"), 330_000)
    p.on("exit", (code, sig) => { clearTimeout(kill); done(`cli shem events --url: exit ${code} ${sig ?? ""} after ${at()} s: ${out.trim().slice(0, 400)}`) })
  })
  const headers = fetch(`${url}/slow`, { method: "POST", body: "{}" })
    .then(() => `fetch awaited answer: answered after ${at()} s`)
    .catch((e) => `fetch awaited answer: ${String(e)} cause ${e.cause?.code ?? e.cause} after ${at()} s`)
  for (const line of await Promise.all([cli, headers])) console.log(line)
  process.exit(0)
})

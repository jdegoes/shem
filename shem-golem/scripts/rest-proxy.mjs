// Golem's REST API behind a local proxy, in a process of its own (so it answers while the script that made it waits on
// a deploy): everything passed through to <api>, but the environment's reads (`/v1/envs/...`) refused (503) while
// failing. It prints its port on its first line; `POST /__proxy/fail` and `POST /__proxy/pass` turn the refusal on and
// off, and `GET /__proxy/refused` answers how many reads it has refused. scripts/deploys.mjs's DG13 uses it.
//   node scripts/rest-proxy.mjs <api>
import { createServer } from "node:http"

const api = (process.argv[2] ?? "").replace(/\/+$/, "")
if (api === "") { console.error("usage: node scripts/rest-proxy.mjs <api>"); process.exit(2) }
let failing = false, refused = 0
const server = createServer(async (req, res) => {
  if (req.url === "/__proxy/fail" || req.url === "/__proxy/pass") { failing = req.url === "/__proxy/fail"; res.end("ok"); return }
  if (req.url === "/__proxy/refused") { res.end(String(refused)); return }
  const chunks = []
  for await (const c of req) chunks.push(c)
  if (failing && req.url.startsWith("/v1/envs/")) { refused++; res.writeHead(503); res.end("refused by the test's proxy"); return }
  try {
    const r = await fetch(`${api}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization ?? "", ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}) }, body: chunks.length > 0 ? Buffer.concat(chunks) : undefined })
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
    res.end(Buffer.from(await r.arrayBuffer()))
  } catch (e) { res.writeHead(502); res.end(String(e)) }
})
server.listen(0, "127.0.0.1", () => { console.log(String(server.address().port)) })
// (it ends with the script that made it: its stdin closes then)
process.stdin.on("end", () => process.exit(0))
process.stdin.resume()

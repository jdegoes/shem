// ticket 559: does Bun's fetch end a response body silent for 300 s, as Node's (undici) does?
import { createServer } from "node:http"
const s = createServer((req, res) => { res.writeHead(200, { "content-type": "application/x-ndjson" }); res.write("{}\n") })
setTimeout(() => { console.log("still open at 420 s"); process.exit(0) }, 420_000)
s.listen(0, "127.0.0.1", async () => {
  const t0 = Date.now()
  const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { timeout: false })
  const reader = r.body.getReader()
  try { for (;;) { const { done } = await reader.read(); if (done) { console.log("done", (Date.now() - t0) / 1000); break } } }
  catch (e) { console.log("error after", (Date.now() - t0) / 1000, "s:", String(e), "cause:", String(e.cause?.code ?? e.cause ?? e.code)) }
  process.exit(0)
})

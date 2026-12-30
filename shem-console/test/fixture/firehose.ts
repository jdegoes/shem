// The timing tier's stand-in for Shem: an HTTP server that answers the inspection routes as Shem does (decision 496)
// and streams `GET /?events` at a fixed rate (1 000 events a second by default), so a frame budget is measured at a
// load `shem dev` on this machine could not be relied on to make. node:http, so it runs under Node and Bun.
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

export interface Firehose { readonly url: string; readonly sent: () => number; readonly close: () => Promise<void> }

export const startFirehose = async (rate = 1000): Promise<Firehose> => {
  let sent = 0
  const actors = Array.from({ length: 40 }, (_, i) => ({ key: `create:${String(i).padStart(4, "0")}`, active: new Date(Date.UTC(2026, 11, 30) - i * 1000).toISOString(), turn: i }))
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x")
    if (url.pathname === "/" && url.searchParams.has("events")) {
      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" })
      const per = Math.max(1, Math.round(rate / 100))
      const tick = setInterval(() => {
        let chunk = ""
        for (let i = 0; i < per; i++, sent++) {
          const n = sent
          chunk += `${JSON.stringify({ at: new Date().toISOString(), actor: "counter", key: actors[n % actors.length]!.key, wire: n % 3 === 2 ? "end" : "invoke", ...(n % 3 === 2 ? { end: "result" } : { method: "add" }), handle: `c-${n}` })}\n`
        }
        res.write(chunk)
      }, 10)
      res.on("close", () => clearInterval(tick))
      return
    }
    const [, type, key] = url.pathname.split("/").map(decodeURIComponent)
    res.setHeader("content-type", "application/json")
    if (type === "counter" && key === undefined) return res.end(JSON.stringify({ actor: "counter", actors, next: null }))
    if (type === "cart" && key === undefined) return res.end(JSON.stringify({ actor: "cart", actors: [], next: null }))
    if (type === "counter") return res.end(JSON.stringify({ actor: "counter", key, turn: 1, readable: true, state: 1, mode: null, calls: [], serving: [], timers: [], outbox: [] }))
    res.statusCode = 404
    res.end(JSON.stringify({ error: "not found" }))
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", () => go()))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`, sent: () => sent,
    close: () => new Promise((go) => { server.closeAllConnections(); server.close(() => go()) })
  }
}

export const median = (xs: ReadonlyArray<number>) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]! }
export const percentile = (xs: ReadonlyArray<number>, p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]! }

// A stand-in for a Shem server and its keep-alive (ticket 398): node:http with Node's default 5 s `keepAliveTimeout`,
// which Shem's servers keep, and the guard they put on it. It answers `GET /counter` with an empty page. It prints its
// port, then serves until killed. Run by test/integration/keep-alive.test.ts in a process of its own, so the test can
// hold its own event loop while this one closes the idle connection.
import { createServer } from "node:http"

const server = createServer((req, res) => {
  req.resume()
  res.writeHead(req.url?.startsWith("/counter") ? 200 : 404, { "content-type": "application/json" })
  res.end(JSON.stringify(req.url?.startsWith("/counter") ? { actor: "counter", actors: [], next: null } : { error: "not found" }))
})
// (Shem's servers' guard, code/shem/src/shem/internal/keep-alive.ts: an idle connection closed a turn after its
// timeout, only if nothing came in on it meanwhile)
server.on("timeout", (socket) => { const read = socket.bytesRead; setImmediate(() => { if (socket.bytesRead === read) socket.destroy() }) })
server.listen(0, "127.0.0.1", () => console.log(server.address().port))

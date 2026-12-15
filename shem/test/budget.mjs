// A CPU budget shared by several runners (test/run-file.mjs, and Golem's scripts/parallel.mjs) at once:
// `code/test-all.mjs` serves it on a Unix socket and gives its path to each part it starts (`SHEM_TEST_BROKER`). A
// runner asks for every file it will run, each with its weight (its measured CPU time over its wall time, in cores) and
// its measured wall time; the broker grants them longest first across every runner, each as soon as it fits in the
// budget (or at once while nothing runs: a file heavier than the budget still runs, alone), and a runner gives a file's
// weight back when it ends. A runner that goes (its socket closed) gives back all it held and asked for.
//
// An ask marked `first` (Golem's servers: the run's long pole) comes before every other, in the order asked, and holds
// the budget: while it does not fit, nothing after it is granted, so the cores that free up are kept for it rather than
// taken by the next short file. A grant's weight can change while it runs (`resize`: a Golem server weighs more while it
// deploys than after), so the budget is elastic both ways: what one part stops using, the others are granted.
//
// A file's start-up costs more than its average: Node loading its modules keeps about a core busy for the first half
// second (`start`), however little the file does after. Admitted many at once, files at their average weight took the
// machine past the budget (32 cores busy on a budget of 28 for 50 s, the start of a combined run, 2026-12-15). So each
// grant is charged at least each step's `w` cores until its `s` seconds from the grant (`start`, steps in order), then
// its own weight. (One step, 1.2 cores for a second, left the second second over: sampled per file in a combined run's
// first 120 s, files used 0.96 to 1.14 cores in their first second and 0.47 to 0.58 in their second, on a mean weight
// of 0.34, and under it after, 2026-12-15.)
// Messages are lines of JSON:
//
//   runner -> broker  {"t":"ask","id":<n>,"w":<cores>,"wall":<s>[,"first":true]}   {"t":"resize","id":<n>,"w":<cores>}
//                     {"t":"done","id":<n>}   {"t":"name","name":<s>} (what it is, for `now`'s load by runner)
//   broker -> runner  {"t":"grant","id":<n>}
import { createConnection, createServer } from "node:net"

const lines = (socket, each) => {
  let partial = ""
  socket.setEncoding("utf8")
  socket.on("data", (text) => {
    const parts = (partial + text).split("\n")
    partial = parts.pop()
    for (const p of parts) if (p !== "") each(JSON.parse(p))
  })
}

/** Serve a budget of `cores` at socket `path`, each grant charged at least each `start` step's `w` cores until its `s`
 *  seconds from the grant. Returns `{ close, now }` (`now`: the load granted, how many files run and wait, and the most granted at once
 *  so far). */
export const serveBudget = (path, cores, start = []) => new Promise((resolve, reject) => {
  const pending = [], granted = new Map(), names = new Map()
  let load = 0, order = 0, conns = 0, most = 0, due = false
  // (once the messages that have come are all read: asks that arrive together are weighed together, longest first)
  const pump = () => { if (!due) { due = true; setImmediate(grant) } }
  const grant = () => {
    due = false
    pending.sort((a, b) => (b.first ? 1 : 0) - (a.first ? 1 : 0) || (a.first ? a.order - b.order : b.wall - a.wall || a.order - b.order))
    for (let i = 0; i < pending.length; i++) {
      const p = pending[i]
      const extra = Math.max(0, (start[0]?.w ?? 0) - p.w)
      if (granted.size > 0 && load + p.w + extra > cores + 1e-9) { if (p.first) break; continue }
      pending.splice(i, 1); i--
      load += p.w + extra
      most = Math.max(most, load)
      const g = { w: p.w, extra, timer: undefined, conn: p.conn }
      // (its start-up charge lowered at each step's end, and given back once it is past the last)
      const step = (k) => {
        const next = k + 1 < start.length ? Math.max(0, start[k + 1].w - g.w) : 0
        load -= g.extra - next; g.extra = next
        if (k + 1 < start.length && next > 0) g.timer = setTimeout(() => step(k + 1), (start[k + 1].s - start[k].s) * 1000)
        pump()
      }
      if (extra > 0) g.timer = setTimeout(() => step(0), start[0].s * 1000)
      granted.set(p.key, g)
      p.socket.write(`${JSON.stringify({ t: "grant", id: p.id })}\n`)
    }
  }
  const release = (key) => { const g = granted.get(key); clearTimeout(g.timer); load -= g.w + g.extra; granted.delete(key) }
  const server = createServer((socket) => {
    const conn = ++conns
    lines(socket, (m) => {
      const key = `${conn}:${m.id}`
      if (m.t === "name") names.set(conn, String(m.name))
      else if (m.t === "ask") pending.push({ key, conn, id: m.id, w: Math.max(0, Number(m.w) || 0), wall: Number(m.wall) || 0, first: m.first === true, order: order++, socket })
      else if (m.t === "resize" && granted.has(key)) { const g = granted.get(key), w = Math.max(0, Number(m.w) || 0); load += w - g.w; g.w = w; most = Math.max(most, load) }
      else if (m.t === "done" && granted.has(key)) release(key)
      pump()
    })
    const gone = () => {
      for (let i = pending.length - 1; i >= 0; i--) if (pending[i].key.startsWith(`${conn}:`)) pending.splice(i, 1)
      for (const k of [...granted.keys()]) if (k.startsWith(`${conn}:`)) release(k)
      pump()
    }
    socket.on("close", gone)
    socket.on("error", () => {})
  })
  server.on("error", reject)
  server.listen(path, () => resolve({
    close: () => new Promise((r) => { for (const g of granted.values()) clearTimeout(g.timer); server.close(() => r()) }),
    now: () => {
      const by = new Map()
      for (const g of granted.values()) { const n = names.get(g.conn) ?? `#${g.conn}`; by.set(n, (by.get(n) ?? 0) + g.w + g.extra) }
      return { load: Math.round(load * 100) / 100, running: granted.size, waiting: pending.length, most: Math.round(most * 100) / 100, by: Object.fromEntries([...by].map(([k, v]) => [k, Math.round(v * 100) / 100])) }
    }
  }))
})

/** Connect to the budget at `path`, as `name` (for the broker's load by runner). Returns `{ ask(id, w, wall, granted,
 *  first?), resize(id, w), done(id), end() }`; if the broker goes before the runner is done, `lost` is called. */
export const connectBudget = (path, lost, name) => new Promise((resolve, reject) => {
  const grants = new Map()
  const socket = createConnection(path)
  let ready = false, finished = false
  socket.on("error", (e) => { if (!ready) reject(e) })
  socket.on("close", () => { if (ready && !finished) lost() })
  lines(socket, (m) => { if (m.t === "grant") { const g = grants.get(m.id); grants.delete(m.id); g?.() } })
  socket.on("connect", () => {
    ready = true
    if (name !== undefined) socket.write(`${JSON.stringify({ t: "name", name })}\n`)
    resolve({
      ask: (id, w, wall, granted, first = false) => { grants.set(id, granted); socket.write(`${JSON.stringify({ t: "ask", id, w, wall, ...(first ? { first } : {}) })}\n`) },
      resize: (id, w) => socket.write(`${JSON.stringify({ t: "resize", id, w })}\n`),
      done: (id) => socket.write(`${JSON.stringify({ t: "done", id })}\n`),
      end: () => { finished = true; socket.end() }
    })
  })
})

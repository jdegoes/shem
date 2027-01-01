// router-post's check (setup part, offline; ticket 501): scripts/router-post.mjs's post settles on every way a request
// can finish, against a local server of this check's own:
// - P1: a whole answer settles with its status and body;
// - P2: a response cut before its end (headers and a first line, then the socket destroyed) settles with status 0 and
//   "cut before its end", within 5 s;
// - P3: no answer within `ms` settles with status 0, "no answer within";
// - P4: a connection refused settles with status 0.
// Mutant (`--mutants`): `cut-unsettled`, the post before ticket 501 (no settle on the response's close), which P2 must
// refuse: under it the cut post does not settle within 5 s.
//   node scripts/router-post-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const SOURCE = new URL("./router-post.mjs", import.meta.url)
const MUTANTS = {
  "cut-unsettled": ["  req.on(\"close\", () => done(", "  req.on(\"close\", () => clearTimeout(timer), () => done("]
}

const server = createServer((req, res) => {
  req.resume()
  req.on("end", () => {
    if (req.url === "/shem/whole") { res.writeHead(200, { "content-type": "text/plain" }); res.end("whole\n") }
    else if (req.url === "/shem/cut") { res.writeHead(200, { "content-type": "application/x-ndjson" }); res.write('{"element":1}\n'); setTimeout(() => res.socket.destroy(), 100) }
    // /shem/silent: no answer
  })
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const origin = `http://127.0.0.1:${server.address().port}`
const closed = createServer()
await new Promise((r) => closed.listen(0, "127.0.0.1", r))
const refused = `http://127.0.0.1:${closed.address().port}`
await new Promise((r) => closed.close(r))

const within = (p, ms) => Promise.race([p, new Promise((r) => { const t = setTimeout(() => r(undefined), ms); t.unref?.() })])

/** The rules' failures for the post of `module`: none when it keeps them. */
const judge = async (module) => {
  const { routerPost } = await import(module)
  const post = routerPost(origin), bad = []
  const p1 = await within(post("/whole", {}, 5_000), 10_000)
  if (p1?.status !== 200 || p1.text !== "whole\n") bad.push(`P1: a whole answer settled with ${JSON.stringify(p1)}`)
  const p2 = await within(post("/cut", {}, 30_000), 5_000)
  if (p2 === undefined) bad.push("P2: a response cut before its end did not settle within 5 s")
  else if (p2.status !== 0 || !p2.text.includes("cut before its end")) bad.push(`P2: a cut response settled with ${JSON.stringify(p2)}`)
  const p3 = await within(post("/silent", {}, 500), 5_000)
  if (p3?.status !== 0 || !p3.text.includes("no answer within 500 ms")) bad.push(`P3: no answer settled with ${JSON.stringify(p3)}`)
  const p4 = await within(routerPost(refused)("/whole", {}, 5_000), 10_000)
  if (p4?.status !== 0) bad.push(`P4: a connection refused settled with ${JSON.stringify(p4)}`)
  return bad
}

let failed = false
const bad = await judge(SOURCE.href)
if (bad.length === 0) console.log("ok - router-post: a post settles on a whole answer, a cut response, no answer and a refusal (P1-P4)")
else { failed = true; console.log(`not ok - router-post: ${bad.join("; ")}`) }

if (process.argv.includes("--mutants")) {
  const text = readFileSync(SOURCE, "utf8")
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (text.split(from).length !== 2) { failed = true; console.log(`not ok - router-post mutant ${name}: its edit does not apply once`); continue }
    const dir = mkdtempSync(join(tmpdir(), "router-post-mutant-"))
    try {
      const file = join(dir, "router-post.mjs")
      writeFileSync(file, text.replace(from, to))
      const got = await judge(pathToFileURL(file).href)
      if (got.some((b) => b.startsWith("P2: a response cut before its end did not settle"))) console.log(`ok - router-post mutant ${name} caught by P2: ${got.join("; ")}`)
      else { failed = true; console.log(`not ok - router-post mutant ${name}: not caught by P2 (${got.join("; ") || "no rule failed"})`) }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

server.closeAllConnections?.()
server.close()
process.exit(failed ? 1 : 0)

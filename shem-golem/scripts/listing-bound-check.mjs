// The listing's bound (ticket 602, decision 1412, on decision 1085's reasoning): a listing request through the router
// (`getListing`, scripts/inspection-checks.mjs: `GET /?calls...`) has no bound of its own. Golem's `workers/find` page
// costs what it costs (G54: about 20 ms an agent, the last page about a third of the walk, and many times that under
// load), so a bound the listing cannot meet judges Golem's cost, not Shem; the step's hang guard (test.sh's HANG_GUARD,
// scripts/progress.mjs) judges a listing that never answers, by its silence.
// Offline, over a fake router of its own (a local HTTP server): a listing answered after 20 s is taken, with its
// answer. Mutant (`--mutants`): `bound-back`, a 5 s bound put back on the listing, must fail it: its 5 s is 15 s ahead
// of the fake's answer, not a race of two timers a second apart (ticket 628); the child is stopped at 60 s.
//   node scripts/listing-bound-check.mjs [--mutants]
import { createServer } from "node:http"
import { readFileSync, writeFileSync, rmSync } from "node:fs"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

const here = new URL(".", import.meta.url)
const SLOW_MS = 20_000
const MUTANTS = {
  "bound-back": ["export const getListing = (path) => timed(path, fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } }))",
    "export const getListing = (path) => timed(path, fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5_000) }))"],
}

if (process.argv.includes("--child")) {
  // (the case itself, in a child whose environment names the fake router; `--module`: the inspection-checks to use)
  const module = process.argv[process.argv.indexOf("--module") + 1]
  const { getListing } = await import(new URL(module, here).href)
  const t = Date.now()
  try {
    const r = await getListing("/?calls&state=all&limit=1000")
    const body = await r.json()
    const ms = Date.now() - t
    if (r.status !== 200 || body.calls?.[0]?.handle !== "h-slow") { console.log(`not ok - listing-bound: answered ${r.status} ${JSON.stringify(body).slice(0, 200)}`); process.exit(1) }
    if (ms < SLOW_MS) { console.log(`not ok - listing-bound: answered in ${ms} ms, before the fake router's ${SLOW_MS} ms`); process.exit(1) }
    console.log(`ok - listing-bound: a listing answered after ${ms} ms is taken, with no bound of its own`)
  } catch (e) {
    console.log(`not ok - listing-bound: the listing answered after ${SLOW_MS} ms was cut at ${Date.now() - t} ms: ${e?.message ?? e}`)
    process.exit(1)
  }
  process.exit(0)
}

/** The case against `module` (a file in scripts/), over a fake router answering after SLOW_MS: its exit and output. */
const run = async (module) => {
  const server = createServer((req, res) => {
    if (!req.url.startsWith("/shem/?calls")) { res.writeHead(404).end(); return }
    setTimeout(() => res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ calls: [{ handle: "h-slow" }], next: null })), SLOW_MS)
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    return await new Promise((done) => {
      const env = { ...process.env, SHEM_GOLEM_HTTP: `http://127.0.0.1:${server.address().port}` }
      delete env.SHEM_GOLEM_SERVER_LOG
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", "--module", module], { env, stdio: ["ignore", "pipe", "pipe"] })
      let out = ""
      p.stdout.on("data", (d) => { out += d }); p.stderr.on("data", (d) => { out += d })
      const kill = setTimeout(() => p.kill("SIGKILL"), 60_000)
      p.on("close", (code) => { clearTimeout(kill); done({ code, out }) })
    })
  } finally { server.close() }
}

const plain = await run("./inspection-checks.mjs")
if (plain.code !== 0) { console.log(plain.out.trim() || `not ok - listing-bound: exit ${plain.code}`); process.exit(1) }
console.log(plain.out.trim().split("\n").filter((l) => l.startsWith("ok - ")).join("\n"))
if (process.argv.includes("--mutants")) {
  const src = readFileSync(new URL("inspection-checks.mjs", here), "utf8")
  let bad = 0
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (src.split(from).length !== 2) { console.log(`not ok - listing-bound mutant ${name}: its line is not found once in inspection-checks.mjs`); bad++; continue }
    const copy = new URL(`.listing-bound-mutant-${process.pid}.mjs`, here)
    writeFileSync(copy, src.replace(from, to))
    try {
      const m = await run(`./.listing-bound-mutant-${process.pid}.mjs`)
      const said = m.out.split("\n").find((l) => l.startsWith("not ok - listing-bound:"))
      if (m.code !== 0 && said !== undefined && said.includes("was cut at")) console.log(`ok - listing-bound mutant ${name} caught: ${said.slice("not ok - ".length)}`)
      else { console.log(`not ok - listing-bound mutant ${name} not caught (exit ${m.code}): ${m.out.trim().slice(0, 300)}`); bad++ }
    } finally { rmSync(copy, { force: true }) }
  }
  if (bad > 0) process.exit(1)
}

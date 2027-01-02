// Checks scripts/own-curl.mjs (ticket 494 part e) with a local HTTP server and a server log in Golem's format, no
// Golem: the curl runs with no -m of its own, and is cut once its bound has passed net of its request's own creations.
// - answers: a request answered within its bound passes curl's output and exit code through.
// - cut: one never answered is cut at its bound, exit 28, as curl's own -m.
// - own-creation: one answered past its bound, but within it net of its own router's creation (a `create_worker`
//   record for its path), passes.
// - others-creation: the same, with the creation another path's, is cut.
// The creation record is fed by the request's own progress, not by a timer (ticket 627, decision 1416's shape): the
// test server writes it when the curl's request reaches it, a creation from then until 20 s on, past the answer.
// own-curl follows the log before its curl can send, so the record comes after its watch began. A cut fails
// own-creation only if the record was written within the bound from the run's start, so that own-curl had read it
// before its bound could pass; a later write was the feed's stall (the curl started late under load), and the case
// goes on with its next run, said, with no count (a feed that never writes is stopped as hung by the silence guard).
// No case races two timers, nor judges a time from before a process start (ticket 628): `answers` is answered on
// arrival; `cut` is judged by its exit (a cut that never comes is stopped as hung); own-creation is answered 8 s in,
// under a creation of 20 s, so a plain 2 s timer (the `wall` mutant) cuts it 6 s before its answer; others-creation
// is never answered. A run not ended 60 s in is stopped as hung.
// Mutants (--mutants), each must fail a case: wall (a plain timer, no creations), exit-curls (the cut answered with
// the killed curl's code), no-kill (the curl left running past its bound).
//   node scripts/own-curl-check.mjs [--mutants]
import { spawn } from "node:child_process"
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(here, "own-curl.mjs"), "utf8")
const dir = mkdtempSync(join(tmpdir(), "own-curl-check-"))
// (answers /shem/slow/<ms>/<method> after <ms>; /shem/never/... never. A run's creation feed, `feeds`, keyed by its
// request's path, is written when that request arrives)
const feeds = new Map()
const server = createServer((req, res) => {
  const [, , what, ms] = req.url.split("/")
  feeds.get(req.url)?.()
  if (what === "never") return
  setTimeout(() => { res.end(`answered ${req.url}`) }, Number(ms))
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const H = `http://127.0.0.1:${server.address().port}`
const stamp = (ms) => new Date(ms).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z")
const routerRecord = (endMs, duration, uri) => [
  `  ${stamp(endMs)}  INFO golem_worker_service::service::worker::routing_logic: Call to executor succeeded, duration_ms: ${duration}, pod: "Some(Pod { ip: 127.0.0.1, port: 60130 })", op: "create_worker"`,
  '    in golem_worker_service::custom_api::http_session::http_invocation_session with agent: Some(AgentId { component_id: Some(ComponentId { value: Some(Uuid { high_bits: 1, low_bits: 2 }) }), name: "ShemHttp()" }), idempotency_key: "k"',
  `    in golem_worker_service::custom_api::poem_endpoint::HTTP execute with api: "execute", api_type: "http", otel.kind: "server", method: POST, uri: ${uri}`,
].join("\n") + "\n"
let n = 0
/** own-curl (text `src`) on `url` with a bound of `seconds`; `creation` (path) written to its log when the request
 *  arrives, as a router creation from then to 20 s on. Resolves { code, out, ms, wroteIn } (`wroteIn`: ms from the
 *  run's start to the record's write, none if it was not written). */
const runOne = (src, seconds, url, creation) => new Promise((resolve) => {
  const k = n++, file = join(here, `.own-curl-check-${process.pid}-${k}.mjs`), log = join(dir, `server-${k}.log`)
  writeFileSync(file, src)
  writeFileSync(log, `  ${stamp(Date.now() - 60_000)}  INFO golem_worker_service::check: start\n`)
  const began = Date.now()
  const child = spawn(process.execPath, [file, String(seconds), "curl", "-s", "-X", "POST", url], { env: { ...process.env, SHEM_GOLEM_SERVER_LOG: log }, stdio: ["ignore", "pipe", "pipe"], detached: true })
  // (a run not ended 60 s in is stopped with its curl, its process group: a hang, said as one)
  let hung = false
  const guard = setTimeout(() => { hung = true; try { process.kill(-child.pid, "SIGKILL") } catch { /* gone */ } }, 60_000)
  let out = ""
  child.stdout.on("data", (d) => { out += d })
  let wroteIn
  const path = new URL(url).pathname
  if (creation !== undefined) feeds.set(path, () => {
    feeds.delete(path)
    const at = Date.now()
    appendFileSync(log, routerRecord(at + 20_000, 20_000, creation) + `  ${stamp(at)}  INFO golem_worker_service::check: next\n`)
    wroteIn = at - began
  })
  child.on("close", (code) => { clearTimeout(guard); feeds.delete(path); rmSync(file, { force: true }); resolve({ code: hung ? "hung" : code, out, ms: Date.now() - began, wroteIn }) })
})
const CASES = [
  { name: "answers", seconds: 2, path: "/shem/slow/0/go", want: (r) => r.code === 0 && r.out === "answered /shem/slow/0/go" },
  { name: "cut", seconds: 1, path: "/shem/never/1/go", want: (r) => r.code === 28 },
  { name: "own-creation", seconds: 2, path: "/shem/slow/8000/go", creation: "/shem/slow/8000/go", want: (r) => r.code === 0 && r.out.startsWith("answered") },
  { name: "others-creation", seconds: 2, path: "/shem/never/2/other-go", creation: "/shem/slow/9/other", want: (r) => r.code === 28 },
]
/** A run of own-creation whose creation was written too late for own-curl to have read it before its bound: the feed's
 *  stall, no verdict on that run. */
const stalled = (c, r) => c.name === "own-creation" && r.code === 28 && !(r.wroteIn !== undefined && r.wroteIn <= c.seconds * 1000)
const check = async (src) => {
  const results = await Promise.all(CASES.map((c) => runOne(src, c.seconds, `${H}${c.path}`, c.creation)))
  for (const [i, c] of CASES.entries()) {
    while (stalled(c, results[i])) {
      console.log(`# own-curl-check: ${c.name}: cut at ${results[i].ms} ms, its creation written ${results[i].wroteIn ?? "never"} ms in, past its ${c.seconds * 1000} ms bound: the feed's stall, not the code's; going on with its next run`)
      results[i] = await runOne(src, c.seconds, `${H}${c.path}`, c.creation)
    }
  }
  return CASES.map((c, i) => [c, results[i]]).filter(([c, r]) => !c.want(r)).map(([c, r]) => `${c.name}: exit ${r.code} after ${r.ms} ms, ${JSON.stringify(r.out.slice(0, 60))}${r.wroteIn !== undefined ? ` (its creation written ${r.wroteIn} ms in)` : ""}`)
}
const MUTANTS = {
  wall: ["const cancel = ownDeadline(bound, routeOwn(url), (net) => {", "const cancel = ((b, o, f) => { const t = setTimeout(() => f(0), b); return () => clearTimeout(t) })(bound, routeOwn(url), (net) => {"],
  "exit-curls": ["process.exit(cut ? 28 : code ?? (signal ? 128 : 1))", "process.exit(code ?? (signal ? 137 : 1))"],
  "no-kill": ["  child.kill(\"SIGKILL\")\n", "  void child\n"],
}
let bad = 0
const failures = await check(SRC.replaceAll("./creations.mjs", join(here, "creations.mjs")).replaceAll("./route-own.mjs", join(here, "route-own.mjs")))
if (failures.length === 0) console.log(`ok - own-curl-check: ${CASES.map((c) => c.name).join(", ")}`)
else { bad++; for (const f of failures) console.log(`not ok - own-curl-check: ${f}`) }
if (process.argv.includes("--mutants")) {
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (!SRC.includes(from)) { bad++; console.log(`not ok - own-curl-check mutant ${name}: its text is not in scripts/own-curl.mjs`); continue }
    const f = await check(SRC.replace(from, () => to))
    if (f.length === 0) { bad++; console.log(`not ok - own-curl-check mutant ${name}: not caught`) }
    else console.log(`ok - own-curl-check mutant ${name}: caught (${f.join(" | ")})`)
  }
}
server.closeAllConnections?.()
server.close()
rmSync(dir, { recursive: true, force: true })
process.exit(bad === 0 ? 0 : 1)

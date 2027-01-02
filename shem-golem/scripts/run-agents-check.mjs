// scripts/run-agents.mjs's listing, judged by progress (ticket 490), offline, against a fake of Golem's REST listing
// (`POST /v1/components/<id>/workers/find`) and a fake `golem` CLI that resolves the component:
//   - slow-page-answers: a page answered after 31 s, past the 30 s bound a page had before, is listed, and the look
//     passes: a page's wait has no wall bound of its own;
//   - page-progress: each page answered says so (`# run-agents: <component>: page <n> answered, <k> agents so far`),
//     so under scripts/progress.mjs's deadline for silence a listing of many slow pages, each answered within the
//     deadline, passes, though the whole takes longer than the deadline;
//   - unanswered-fails: a page never answered fails the look under that deadline, hung, at the deadline and not after:
//     a server that answers nothing is a failure, never waited on;
//   - cursor-stuck: a page that answers its own cursor as the next fails at once, naming it;
//   - refused: a page answered 500 fails, naming the page;
//   - undici-limit (ticket 637): a page is listed though the look's global dispatcher ends an answer's headers after
//     0.5 s, a stand-in for Node's `fetch`, which ends them at 300 s: the page goes through core's `longFetch`, whose
//     dispatcher has no limit. Judged by order, not by a timer (decision 1426): once the page's headers are sent
//     (undici's `sendHeaders` channel), the look sends a probe, a plain `fetch` the fake never answers, and the fake
//     answers the page only once the probe's connection was cut. The page's limit started first, so a plain `fetch` of
//     it is cut first. A probe not cut (UND_ERR_HEADERS_TIMEOUT) gives no verdict.
// Mutants (--mutants), each must fail: page-bound (a 30 s bound on a page again), silent-pages (no line per page),
// heartbeat (a line said while a page is awaited, which would hide a hang), cursor-unchecked (a cursor that does not
// advance, listed on); and plain-fetch (the page sent with Node's `fetch`, as before ticket 637), which must fail
// exactly undici-limit.
//   node scripts/run-agents-check.mjs [--mutants]
import { spawn } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"

const SRC = readFileSync(new URL("./run-agents.mjs", import.meta.url), "utf8")
const SHEM_NODE = import.meta.resolve("shem/node")
/** undici, the npm package longFetch's dispatcher is of, as core resolves it (undici-limit's stand-in). */
const UNDICI = pathToFileURL(createRequire(new URL(SHEM_NODE)).resolve("undici")).href
/** The stand-in's limit on an answer's headers and a body's silence. */
const LIMIT_MS = 500
const PROGRESS = new URL("./progress.mjs", import.meta.url).pathname
const here = (f) => JSON.stringify(new URL(f, import.meta.url).href)
const COMPONENT = "c-490"
// (HANG: not a bound on the look, whose laws these cases check, but each case's own end: a look still running then
// never ends, as with the heartbeat mutant, and the case says so rather than hang)
const HANG = 60_000
// (the deadline for silence the cases run under, in minutes: 30 s, a page's delay here a tenth of it, or never.
// page-progress is judged from the fake's own writes (ticket 628): a run cut while a real gap between them, or
// before the first, reached the deadline was the feed's stall, not the look's, and the case goes on with its next
// run, said, with no count; a look that never ends is stopped as hung at HANG)
const SILENCE_MIN = 0.5
const SILENCE_MS = SILENCE_MIN * 60_000

/** A fake listing: `pages[i]` is `{ delay, n, cursor }` (ms before it answers, agents on it, the cursor it answers, or
 *  `"own"` for the one it was asked with), with `afterProbe` held until undici-limit's probe was cut, `{ never: true }`,
 *  or `{ status }`. Resolves to `{ url, close, asked }`. */
const fake = (pages) => new Promise((resolve) => {
  const asked = [], wrote = []
  let first = 0, probed = false
  const afterProbe = []
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => { body += c })
    req.on("end", () => {
      // (undici-limit's probe: never answered; its connection's close, the limit's cut, releases the pages held for it)
      if (req.url === "/held") { req.socket.on("close", () => { probed = true; for (const go of afterProbe.splice(0)) go() }); return }
      const cursor = JSON.parse(body || "{}").cursor
      const i = cursor === undefined ? 0 : Number(cursor.page)
      asked.push(i)
      const p = pages[Math.min(i, pages.length - 1)]
      if (p.never) return
      const answer = () => setTimeout(() => {
        if (p.status !== undefined) { res.writeHead(p.status); res.end("refused"); return }
        const workers = Array.from({ length: p.n }, () => ({ agentId: { agentId: `ShemCounter("a-${first++}")` } }))
        const next = p.cursor === "own" ? cursor : p.cursor === undefined ? undefined : { page: p.cursor }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ workers, ...(next === undefined ? {} : { cursor: next }) }))
        wrote.push(Date.now())
      }, p.delay ?? 0)
      if (p.afterProbe && !probed) afterProbe.push(answer)
      else answer()
    })
  })
  server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close() }, asked, wrote }))
})

/** Runs the look (`src`) in snapshot mode against `pages`, under the deadline for silence if `silence`; resolves to
 *  `{ code, out, err, ms, asked, gap }` (`gap`: the longest wait of the look on the fake, from its start to the first
 *  page written, between two written, or from the last to its end), or `{ hung: true }` if it has not ended by HANG. */
const look = async (src, pages, silence, limited = false) => {
  const dir = mkdtempSync(join(tmpdir(), "run-agents-check-"))
  const f = await fake(pages)
  try {
    const script = join(dir, "run-agents.mjs")
    writeFileSync(script, src.replace('"./env.mjs"', here("./env.mjs")).replace('"./agent-types.mjs"', here("./agent-types.mjs")).replace('"shem/node"', JSON.stringify(SHEM_NODE)))
    // (undici-limit's stand-in, loaded before the look: a global dispatcher ending an answer's headers at LIMIT_MS, and,
    // once the page's headers are sent, a probe under it that the fake never answers, its cut said on stderr)
    const preload = join(dir, "limit.mjs")
    writeFileSync(preload, `import { Agent, setGlobalDispatcher } from ${JSON.stringify(UNDICI)}
import diagnostics from "node:diagnostics_channel"
setGlobalDispatcher(new Agent({ headersTimeout: ${LIMIT_MS}, bodyTimeout: ${LIMIT_MS} }))
let sent = false
diagnostics.channel("undici:client:sendHeaders").subscribe(({ request }) => {
  if (sent || !String(request.path).includes("/workers/find")) return
  sent = true
  setImmediate(() => fetch(process.env.SHEM_GOLEM_API_URL + "/held").then(() => "answered", (e) => e?.cause?.code ?? String(e))
    .then((got) => console.error("# stand-in: a probe sent after the page's headers: " + got)))
})
`)
    const golem = join(dir, "golem")
    writeFileSync(golem, `#!/bin/sh\necho "Selected app: fake"\necho '{"componentId":"${COMPONENT}"}'\n`)
    chmodSync(golem, 0o755)
    const cmd = silence ? [PROGRESS, "run-agents-snapshot", String(SILENCE_MIN), "--", process.execPath, script] : [script]
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, SHEM_GOLEM_API_URL: f.url, SHEM_GOLEM_COMPONENTS: "fake:main" }
    if (limited) env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(preload).href}`
    delete env.SHEM_GOLEM_PROGRESS
    delete env.SHEM_GOLEM_HTTP
    const t = Date.now()
    const child = spawn(process.execPath, [...cmd, "snapshot", join(dir, "before.json")], { env, stdio: ["ignore", "pipe", "pipe"], detached: true })
    let out = "", err = ""
    child.stdout.on("data", (c) => { out += c })
    child.stderr.on("data", (c) => { err += c })
    let hang
    const r = await Promise.race([
      new Promise((res) => child.on("close", (code) => {
        const end = Date.now(), at = [t, ...f.wrote.filter((w) => w <= end), end]
        res({ code, out, err, ms: end - t, asked: f.asked, gap: Math.max(...at.slice(1).map((w, i) => w - at[i])) })
      })),
      new Promise((res) => { hang = setTimeout(() => res({ hung: true, out, err }), HANG) }),
    ])
    clearTimeout(hang)
    if (r.hung) try { process.kill(-child.pid, "SIGKILL") } catch {}
    return r
  } finally { f.close(); rmSync(dir, { recursive: true, force: true }) }
}

const pageLines = (err) => err.split("\n").filter((l) => /^# run-agents: c-490: page \d+ answered, \d+ agents so far, in \d+\.\d s$/.test(l))
const said = (r) => `exit ${r.code}${r.hung ? " (still running)" : ""}; stdout ${JSON.stringify(r.out.slice(-300))}; stderr ${JSON.stringify(r.err.slice(-300))}`

const check = async (src) => {
  const cases = {
    "slow-page-answers": async () => {
      const r = await look(src, [{ n: 500, cursor: 1 }, { n: 500, cursor: 2 }, { delay: 31_000, n: 7 }])
      if (r.hung || r.code !== 0 || !r.out.includes("# agents before the run: 1007")) return `a page answered after 31 s: ${said(r)}`
      if (pageLines(r.err).length !== 3) return `a page answered after 31 s: ${pageLines(r.err).length} page lines, not 3: ${said(r)}`
    },
    "page-progress": async () => {
      // (the first page at once, so that the look's own start is all that precedes its line, then 12 pages of 3 s
      // each: 36 s in all, past the 30 s deadline for silence, each page within it)
      const pages = [{ n: 100, cursor: 1 }, ...Array.from({ length: 11 }, (_, i) => ({ delay: 3_000, n: 100, cursor: i + 2 })), { delay: 3_000, n: 100 }]
      for (;;) {
        const r = await look(src, pages, true)
        if (!r.hung && r.code === 124 && r.gap >= SILENCE_MS) {
          console.log(`# run-agents-check: page-progress: cut after ${r.ms} ms, the fake's own writes ${r.gap} ms apart, past the ${SILENCE_MS} ms deadline: the feed's stall, not the look's; going on with its next run`)
          continue
        }
        if (r.hung || r.code !== 0) return `a page at once, then 12 of 3 s, under a 30 s deadline for silence: ${said(r)}${r.gap !== undefined ? ` (the fake's writes at most ${r.gap} ms apart)` : ""}`
        const lines = pageLines(r.err)
        if (lines.length !== 13 || !lines[12].includes("page 13 answered, 1300 agents so far")) return `13 pages said as ${JSON.stringify(lines)}`
        return
      }
    },
    "unanswered-fails": async () => {
      const r = await look(src, [{ n: 100, cursor: 1 }, { never: true }], true)
      if (r.hung) return `a page never answered, under a 30 s deadline for silence: still running after ${HANG / 1000} s: ${said(r)}`
      if (r.code !== 124 || !r.out.includes("not ok - run-agents-snapshot: no progress for 0.5 min")) return `a page never answered: ${said(r)}`
    },
    "cursor-stuck": async () => {
      const r = await look(src, [{ n: 100, cursor: 1 }, { n: 100, cursor: "own" }])
      if (r.hung || r.code !== 1 || !r.out.includes("answered page 2's own cursor")) return `a page answering its own cursor: ${said(r)}`
    },
    "undici-limit": async () => {
      const r = await look(src, [{ afterProbe: true, n: 9 }], false, true)
      const probe = /# stand-in: a probe sent after the page's headers: (\S+)/.exec(r.err)?.[1]
      if ((r.code === 0 || probe !== undefined) && probe !== "UND_ERR_HEADERS_TIMEOUT") return `no verdict: the probe was ${probe}, not cut UND_ERR_HEADERS_TIMEOUT: the stand-in for undici's limit is not in force: ${said(r)}`
      if (r.hung || r.code !== 0 || !r.out.includes("# agents before the run: 9")) return `a page answered once a probe sent after it was cut at ${LIMIT_MS} ms, its headers' limit: ${said(r)}`
    },
    "refused": async () => {
      const r = await look(src, [{ n: 100, cursor: 1 }, { status: 500 }])
      if (r.hung || r.code !== 1 || !r.out.includes("was refused at page 2: 500")) return `a page refused: ${said(r)}`
    },
  }
  const results = await Promise.all(Object.entries(cases).map(async ([name, f]) => [name, await f()]))
  return results.filter(([, why]) => why !== undefined).map(([name, why]) => `${name}: ${why}`)
}

const MUTANTS = {
  "page-bound": ["body: JSON.stringify({ count: 500, precise: true, ...(cursor ? { cursor } : {}) }) })", "body: JSON.stringify({ count: 500, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(30_000) })"],
  "silent-pages": ["console.error(`# run-agents: ${c}: page", "void (`# run-agents: ${c}: page"],
  "heartbeat": ["const t = Date.now()\n      // (no wall bound", "const t = Date.now(); setInterval(() => console.error(\"# run-agents: waiting\"), 500).unref()\n      // (no wall bound"],
  "cursor-unchecked": ["if (JSON.stringify(page.cursor) === JSON.stringify(cursor)) fail(", "if (false) fail("],
  "plain-fetch": ["const r = await longFetch(`${api}/v1/components/${c}/workers/find`", "const r = await fetch(`${api}/v1/components/${c}/workers/find`"],
}
/** The cases a mutant must fail, and no other (ticket 637's; the others are judged by a failure, as before). */
const EXACT = { "plain-fetch": ["undici-limit"] }

let bad = 0
const failures = await check(SRC)
if (failures.length === 0) console.log("ok - run-agents-check: slow-page-answers, page-progress, unanswered-fails, cursor-stuck, refused, undici-limit")
else { bad++; for (const f of failures) console.log(`not ok - run-agents-check: ${f}`) }
if (process.argv.includes("--mutants")) {
  const runs = await Promise.all(Object.entries(MUTANTS).map(async ([name, [from, to]]) => {
    if (!SRC.includes(from)) return [name, undefined]
    return [name, await check(SRC.replace(from, to))]
  }))
  for (const [name, f] of runs) {
    if (f === undefined) { bad++; console.log(`not ok - run-agents-check mutant ${name}: its text is not in scripts/run-agents.mjs`) }
    else if (f.length === 0) { bad++; console.log(`not ok - run-agents-check mutant ${name}: not caught`) }
    else if (f.some((x) => x.includes("no verdict"))) { bad++; console.log(`not ok - run-agents-check mutant ${name}: NO VERDICT: ${f.join(" | ").slice(0, 300)}`) }
    else if (EXACT[name] !== undefined && JSON.stringify(f.map((x) => x.slice(0, x.indexOf(":"))).sort()) !== JSON.stringify([...EXACT[name]].sort())) { bad++; console.log(`not ok - run-agents-check mutant ${name}: failed ${f.map((x) => x.slice(0, x.indexOf(":"))).join(", ")}, not exactly ${EXACT[name].join(", ")}`) }
    else console.log(`ok - run-agents-check mutant ${name}: caught (${f.map((x) => x.slice(0, 120)).join(" | ")})`)
  }
}
process.exit(bad === 0 ? 0 : 1)

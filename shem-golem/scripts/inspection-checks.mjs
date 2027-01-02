// The parts the Golem inspection checks share (scripts/actors, inspect, calls, events, history, cancel and timers:
// tickets 65 to 71), so none of them waits unbounded or runs another Shem than the one under test:
// - `shem`: the core's bin, `../../shem/bin/shem.mjs` from here, as scripts/restart-actor.mjs runs it. Not
//   node_modules/shem's: Golem's installed copy of Shem has the library's dependencies only, not the CLI's
//   (`@effect/platform-node-shared`), so its bin cannot start.
// - `get` sends the inspection token; `getAnon` sends no credentials at all (it builds the request with no headers and
//   fails if it carries an Authorization header), and `withToken` a given one. (Three functions, not one with a
//   default: `get(path, undefined)` with `auth = token` as a default sent the token, so the checks' "without
//   credentials" requests were authenticated, and answered 200, 500 and 501.)
// - Every request and every process is bounded: a fetch by `REQUEST_MS`, a process by its `timeout`, killed then,
//   each net of the time Golem spent creating its own requests' routers (ticket 467, scripts/creations.mjs): a
//   fetch's, its path; a `shem` CLI run's, the router paths it asks (`own`).
// - `checks(body)` runs a script's checks under the core's test/children.js (`runWithChildren`): every process a
//   check spawns (`command`, `spawn`) is stopped and waited for when the script ends, however it ends; the script exits
//   1 if a check failed.
import { fileURLToPath } from "node:url"
import { need } from "./env.mjs"
import { runWithChildren } from "../../shem/dist/test/children.js"
import { followLog, ownDeadline, ownOf, ownSignal } from "./creations.mjs"

followLog()

export const shem = fileURLToPath(new URL("../../shem/bin/shem.mjs", import.meta.url))
export const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
/** The inspection routes' bearer token (src/main.ts). */
export const token = "shem-inspect-test"
/** A request's bound: one through the router answers within Golem's 60 s, or the check fails saying so. */
export const REQUEST_MS = 90_000
export const sleep = (ms) => new Promise((go) => setTimeout(go, ms))

const bounded = (url, init = {}) => ({ ...init, signal: ownSignal(REQUEST_MS, ownOf(url)) })
/** A request's time said (`# <path> answered <status> in <ms> ms`) once it is over SAID_MS: a listing is one
 *  `workers/find` listing of every agent of its types (decision 502), about 21 s in a full suite's server, so a check
 *  that walks a few of them says each, never silent past test.sh's progress bound (solo8 on 364ed8c4:
 *  golem-actors-paged and golem-calls-scope were stopped as hung, each listing taking 21 s, none said). */
export const SAID_MS = 5_000
const timed = (path, answer) => {
  const t = Date.now()
  return answer.then((r) => { const ms = Date.now() - t; if (ms > SAID_MS) console.log(`# ${path.slice(0, 120)} answered ${r.status} in ${ms} ms`); return r })
}
/** `GET <base><path>` with the inspection token. */
export const get = (path) => timed(path, fetch(`${base}${path}`, bounded(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } })))
/** A listing, `GET <base><path>` with the inspection token and no bound of its own (ticket 602, decision 1412, as
 *  decision 1085 judges the run's agent listing): each of its pages is a Golem `workers/find` page, which costs about
 *  20 ms an agent and many times that under load (G54; a 92 s page seen at a load of 214), so a bound the listing cannot
 *  meet would judge Golem's cost. A listing that never answers leaves its check silent, and the step's hang guard
 *  (test.sh's HANG_GUARD, scripts/progress.mjs) stops it as hung. Said once answered past SAID_MS, as `get`'s. */
export const getListing = (path) => timed(path, fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } }))
/** `GET <base><path>` with no credentials at all: the request is built with no headers, and checked to carry no
 *  Authorization header before it is sent. */
export const getAnon = (path) => {
  const request = new Request(`${base}${path}`, bounded(`${base}${path}`))
  if (request.headers.has("authorization")) throw new Error(`getAnon(${path}): the request carries an Authorization header`)
  return fetch(request)
}
/** `GET <base><path>` with `Authorization: Bearer <given>`. */
export const withToken = (path, given) => fetch(`${base}${path}`, bounded(`${base}${path}`, { headers: { authorization: `Bearer ${given}` } }))
/** A request to the router, bounded (`fetch`'s arguments, its path under `base`). */
export const request = (path, init = {}) => timed(path, fetch(`${base}${path}`, bounded(`${base}${path}`, init)))

let failed = 0
/** One check: `ok - <name>`, or `not ok - <name>: <why>` (its first lines). */
export const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed++; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 8).join(" | ")}`) }
}

let spawnIn
/** A process the script's scope owns (children.js): stopped and waited for when the script ends. */
export const spawn = (file, args, options) => {
  if (spawnIn === undefined) throw new Error("spawn outside checks(...)")
  return spawnIn(file, args, options)
}
/** A process run to its end, or killed at `timeout` ms (of silence from `own`'s agents, if given: `ownDeadline`): its exit
 *  status (`null` if killed), stdout and stderr. */
export const command = (file, args, { timeout = 120_000, env, own } = {}) => new Promise((done) => {
  const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], ...(env === undefined ? {} : { env }) })
  let stdout = "", stderr = ""
  child.stdout.on("data", (b) => { stdout += b })
  child.stderr.on("data", (b) => { stderr += b })
  const kill = (why) => { stderr += `\n(killed: still running after ${why})`; child.kill("SIGKILL") }
  const timer = own === undefined ? setTimeout(() => kill(`${timeout} ms`), timeout) : undefined
  const cancel = own === undefined ? () => {} : ownDeadline(timeout, own, (said) => kill(`${timeout} ms of silence from its requests' own agents (${said})`))
  child.on("close", (status) => { clearTimeout(timer); cancel(); done({ status, stdout, stderr }) })
})
/** The own agents of a `shem` CLI run against `base`: the routers of its requests whose path and query begin with
 *  `prefix` under it (such as `/?calls&actor=counter`), which the check names as the CLI sends them. */
const escaped = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
export const cliOwn = (prefix) => ({ uris: [new RegExp(`^${escaped(`${new URL(base).pathname}${prefix}`)}`)] })
/** The core's `shem` with these arguments, to its end (`command`). */
export const runShem = (args, options) => command(process.execPath, [shem, ...args], options)

/** The script's checks, under children.js's scope; exits 1 if any failed. */
export const checks = (body) => runWithChildren(async (spawnScoped) => {
  spawnIn = spawnScoped
  await body()
  if (failed > 0) throw new Error(`${failed} check(s) failed (said above)`)
})

// The deploy's move (update-agents.mjs, the deploy library's step 5) against a fake of Golem's REST API, no server: what it lists, asks and
// reports, every case decided by the fake, so nothing here waits on a clock.
// - update-agents-pages: a component of 2 * PAGE + 7 agents is listed over three pages, Golem's cursor carried from
//   each to the next, and every agent below the revision is asked its update (mutant `cursor-dropped`: the second page
//   asked without its cursor, so the first is read again and the third never).
// - update-agents-page-fails: a page that fails ends the move with an error naming the page and the cursor it had
//   reached, and asks no update (mutant `page-failure-swallowed`: the failed page taken as the last, the agents
//   listed so far moved as if they were all).
// - update-agents-manual-only: every Shem agent, of every kind, is asked a manual update with wake-up disabled, never
//   an automatic one (decision 669: an automatic update replays the agent's inputs, which the protocol guard refuses
//   across a protocol change): an idle function worker too, and one suspended in its run or running (its update
//   queued behind its run, which ends on its code), each mid-invocation one named in the report (mutant
//   `fn-automatic`: an idle function worker asked an automatic update, as the move did before decision 669).
// - update-agents-helpers: Shem's helper agents are found from the component's own types, by its reaper
//   (`<prefix>Reaper`, with `revision`), with no scope: its inboxes, senders, log and wakers are moved, a waker asleep
//   among them (named, queued); its ephemeral reaper, creator and per-call agents are not; and `only: "helpers"` moves
//   them alone, the actors left (mutants `helpers-unmoved`, no helper type found, as the move did before decision 669,
//   and `waker-unmoved`, every helper type but the waker's).
// - update-agents-units: decision 672, an owner and its wakers move as one unit. Each waker's owner is derived from it
//   (an actor's by its actor name, read from its `deliver`'s description, its key and an index; a record's from its
//   `rc:` key), past a gap one deleted by hand left; a waker moves only after its owner is on the revision, stays with
//   an owner left behind (named, agents-left), is held with an owner whose update is queued, that `only` does not move
//   or that `leave` names, and fails the move by name when no owner accounts for it; one whose record is gone is moved
//   (mutants `waker-unowned`, every waker moved as a plain helper, as before; `actor-moves-alone`, a moved actor's
//   wakers held; `unaccounted-moved`, a waker no owner accounts for moved; `gap-stops`, the derivation stopping at a
//   gap).
// - update-agents-page-bound: a page Golem never answers ends the move within its bound (`pageBound`, here 200 ms;
//   ticket 104's PAGE_BOUND in a deploy), naming the page (mutant `page-bound-unbounded`: the page asked with no
//   bound, so the move waits for good, caught by this check's own 5 s).
// - update-agents-page-progress: each page says its component, number, agents so far and seconds.
// - update-agents-permanent-fails: a permanent answer (a validation error, any 4xx but 404, 408 and 429) ends the wait
//   for its agent at once, named, asked once; a transient one (a timeout, a 503, an agent not found yet) is asked
//   again; and `answerKind` reads the CLI's "Wrong number of parameters" as permanent (mutant `permanent-retried`: every
//   answer taken as transient, so the validation answer is asked again until the bound).
// - update-agents-pending-queued: decision 676, a 400 for an agent whose metadata shows its update to this same
//   revision pending already (Golem's "The same update is already in progress", a waker asleep with an earlier move's
//   update queued) is counted queued and named; one pending to another revision, and a plain 400, stay refusals,
//   agents-left (mutants `pending-refused`, the pending one refused, as before; `pending-any-target`, a pending update
//   to any revision taken as this one's).
//   node scripts/update-agents-check.mjs [--mutants]
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHash } from "node:crypto"

const source = readFileSync(new URL("../update-agents.mjs", import.meta.url), "utf8")
// (answerKind lives in scripts/answer-kind.mjs, which the copy imports by its full path; `permanent-retried` mutates it)
const kindSource = readFileSync(new URL("./answer-kind.mjs", import.meta.url), "utf8")
const KIND_MUTANTS = new Set(["permanent-retried"])
// (decision 672's mutants, shared with receipt-retention-mutants.mjs, which applies them to a live move: `waker-unowned`,
// every waker moved as a plain helper, with its owner or not, as the move did before; `actor-moves-alone`, an actor
// moved and its wakers held back)
export const UNOWNED_FROM = '    const owned = old.filter((a) => a.kind === "waker")\n    const watched = await ask(old.filter((a) => a.kind !== "waker" && !leave.has(a.name)))\n'
export const UNOWNED_TO = '    const owned = []\n    const watched = await ask(old.filter((a) => !leave.has(a.name)))\n'
export const ALONE_FROM = "      else if (onRevision.has(owner) || applied.has(owner) || already.includes(owner)) follow.push(w)\n"
export const ALONE_TO = "      else if (onRevision.has(owner) || applied.has(owner) || already.includes(owner)) held.push(`${w.name} (with ${owner})`)\n"
const MUTANTS = {
  "cursor-dropped": ["...(cursor ? { cursor } : {})", "...({})"],
  "page-failure-swallowed": ["      catch (e) { throw new Error(`${c.name}: the listing", "      catch (e) { page = undefined; if (false) throw new Error(`${c.name}: the listing"],
  "page-bound-unbounded": [", signal: AbortSignal.timeout(pageBound) }) }", " }) }"],
  "permanent-retried": ['export const answerKind = (said) => {\n', 'export const answerKind = (said) => {\n  if (said !== null) return "transient"\n'],
  "fn-automatic": ['body: JSON.stringify({ mode: "manual",', 'body: JSON.stringify({ mode: a.kind === "function" && a.status === "Idle" ? "automatic" : "manual",'],
  "helpers-unmoved": ["    for (const [type, k] of helperKinds(c.types)) kinds.set(type, k)\n", ""],
  "waker-unmoved": ['    if (named.has(`${prefix}Waker`)) kinds.set(`${prefix}Waker`, "waker")\n', ""],
  "waker-unowned": [UNOWNED_FROM, UNOWNED_TO],
  "actor-moves-alone": [ALONE_FROM, ALONE_TO],
  "unaccounted-moved": ["      if (owner === undefined) {\n", "      if (owner === undefined) { follow.push(w); continue }\n      if (owner === undefined) {\n"],
  "gap-stops": ["  if (owners.size < wakers.size) derive(wakers.size)\n", ""],
  "pending-refused": ["          else if (/: 400 /.test(why) && (m?.updates", "          else if (false && (m?.updates"],
  "pending-any-target": ['u.type === "PendingUpdate" && Number(u.targetRevision) === Number(c.revision)', 'u.type === "PendingUpdate"']
}
const scratch = mkdtempSync(join(tmpdir(), "update-agents-check-"))
/** update-agents.mjs, as it is or with a mutant, imported from a copy. */
const load = async (mutant) => {
  let text = source, kind = kindSource
  if (mutant !== undefined) {
    const [from, to] = MUTANTS[mutant]
    const into = KIND_MUTANTS.has(mutant) ? kind : text
    if (into.split(from).length !== 2) throw new Error(`mutant ${mutant}: its line is not found once (the source changed)`)
    if (KIND_MUTANTS.has(mutant)) kind = kind.replace(from, to); else text = text.replace(from, to)
  }
  const kindFile = join(scratch, `answer-kind-${mutant ?? "real"}.mjs`)
  writeFileSync(kindFile, kind)
  if (text.split('"./scripts/answer-kind.mjs"').length !== 2) throw new Error("update-agents.mjs no longer imports ./scripts/answer-kind.mjs once")
  text = text.replace('"./scripts/answer-kind.mjs"', JSON.stringify(kindFile))
  // (and the actor tag's parse, src/actor-tag.ts as built, by its full path too)
  if (text.split('"./dist/actor-tag.js"').length !== 2) throw new Error("update-agents.mjs no longer imports ./dist/actor-tag.js once")
  text = text.replace('"./dist/actor-tag.js"', JSON.stringify(new URL("../dist/actor-tag.js", import.meta.url).pathname))
  const file = join(scratch, `update-agents-${mutant ?? "real"}.mjs`)
  writeFileSync(file, text)
  return import(file)
}
const actorType = { type_name: "ShemCounter", methods: [{ name: "deliver" }, { name: "exists" }, { name: "waiting" }] }
const fnType = { type_name: "ShemFunction", methods: [{ name: "run" }, { name: "arm" }, { name: "cancelTimed" }, { name: "timedLook" }], description: "Runs one Shem function call" }
const component = { name: "shemgolem:test", id: "c1", revision: 2, types: [actorType, fnType] }
/** A fake of Golem's REST API over `agents` (`{ name, status, revision }`): `workers/find` pages them by an opaque
 *  cursor (the index, in base 36, behind a prefix), failing at page `failAt`; an update moves an actor at once. */
// (`answers`: by agent name, what its metadata reads answer, in turn, before its own: an Error's message, thrown)
// (`pending`: by agent name, the revision of an update Golem already holds pending for it, which a new update to
// any revision answers 400 "The same update is already in progress", as Golem 1.6.5 did in DG17)
const fake = (agents, { failAt, stallAt, answers = {}, refuse = new Set(), pending = {}, revision = component.revision } = {}) => {
  const reads = new Map()
  const updates = [], finds = []
  const rest = async (path, init = {}) => {
    if (path.endsWith("/workers/find")) {
      const body = JSON.parse(init.body)
      const from = body.cursor === undefined ? 0 : parseInt(String(body.cursor).slice("k".length), 36)
      finds.push(body.cursor)
      // (a bound on the pages: a listing that never ends is caught, not waited on)
      if (finds.length > 10) throw new Error(`more than 10 pages asked for ${agents.length} agents`)
      if (failAt !== undefined && finds.length === failAt) throw new Error("POST workers/find: The operation was aborted due to timeout")
      // (a page Golem never answers: it ends only when the caller's bound aborts it, as fetch does)
      if (stallAt !== undefined && finds.length === stallAt) return new Promise((_, reject) => { init.signal?.addEventListener("abort", () => reject(new Error("POST workers/find: The operation was aborted due to timeout"))) })
      const to = Math.min(from + body.count, agents.length)
      return { workers: agents.slice(from, to).map((a) => ({ agentId: { agentId: a.name }, componentRevision: a.revision, status: a.status })), ...(to < agents.length ? { cursor: `k${to.toString(36)}` } : {}) }
    }
    const m = /workers\/([^/]+)(\/update)?$/.exec(path)
    const name = decodeURIComponent(m[1])
    const a = agents.find((x) => x.name === name)
    if (m[2] !== undefined) { const b = JSON.parse(init.body); if (refuse.has(name)) throw new Error(`POST ${path}: 400 the update was refused`); if (pending[name] !== undefined) throw new Error(`POST ${path}: 400 {"error":"The same update is already in progress"}`); updates.push({ name, mode: b.mode, ...(b.disableWakeup === true ? {} : { wakes: true }) }); if (a.status === "Idle") a.revision = revision; return undefined }
    if (init.method === undefined) {
      const n = (reads.get(name) ?? 0) + 1
      reads.set(name, n)
      const given = answers[name]?.[n - 1]
      if (given !== undefined) throw new Error(`GET ${path}: ${given}`)
    }
    return { componentRevision: a.revision, status: a.status, updates: pending[name] === undefined ? [] : [{ type: "PendingUpdate", targetRevision: pending[name] }] }
  }
  return { rest, updates, finds, reads }
}
const move = async (mod, agents, options) => {
  const f = fake(agents, options), said = []
  const run = mod.updateAgents({ rest: f.rest, say: (s) => said.push(s), err: (s) => said.push(s), components: [component], bound: 1000, pageBound: 200, sleep: async () => {} })
  return { ...f, said, run }
}
const many = (n) => Array.from({ length: n }, (_, i) => ({ name: `ShemCounter("k${i}")`, status: "Idle", revision: 1 }))

const checks = {
  "update-agents-pages": async (mod) => {
    const agents = many(2 * mod.PAGE + 7)
    const m = await move(mod, agents)
    await m.run
    assert.equal(m.finds.length, 3, `${m.finds.length} pages asked for, not 3`)
    assert.equal(new Set(m.updates.map((u) => u.name)).size, agents.length, `${new Set(m.updates.map((u) => u.name)).size} of ${agents.length} agents asked their update`)
  },
  "update-agents-page-fails": async (mod) => {
    const m = await move(mod, many(2 * mod.PAGE + 7), { failAt: 2 })
    const e = await m.run.then(() => undefined, (x) => x)
    assert.ok(e instanceof Error, `the move went on past a failed page: ${m.updates.length} updates asked, said ${m.said.join(" | ")}`)
    assert.match(e.message, /failed at page 2 \(cursor "k[0-9a-z]+", 100 agents listed before it\)/)
    assert.equal(m.updates.length, 0, "updates asked from a listing that failed")
  },
  "update-agents-page-bound": async (mod) => {
    const m = await move(mod, many(2 * mod.PAGE + 7), { stallAt: 2 })
    const e = await Promise.race([m.run.then(() => "went on", (x) => x), new Promise((r) => setTimeout(() => r("still waiting after 5 s"), 5000))])
    assert.ok(e instanceof Error, `a page that never answers: the move ${typeof e === "string" ? e : "went on"}`)
    assert.match(e.message, /failed at page 2 /)
  },
  "update-agents-permanent-fails": async (mod) => {
    // (an update asked that Golem has not applied yet: its agent's reads answer a validation error, then a 503 for the
    // other, then its move; the first fails at once, named, read once; the other is read again and moves)
    const bad = 'ShemCounter("bad")', slow = 'ShemCounter("slow")'
    const agents = [{ name: bad, status: "Idle", revision: 1 }, { name: slow, status: "Idle", revision: 1 }]
    const f = fake(agents, { answers: { [bad]: ['400 {"error":"Invalid value for parameter"}', '400 {"error":"Invalid value for parameter"}', '400 {"error":"Invalid value for parameter"}'], [slow]: ["503 Service Unavailable"] } })
    // (the update leaves them below the revision, so the wait reads them)
    const rest = (path, init) => path.endsWith("/update") ? Promise.resolve(undefined) : f.rest(path, init)
    const left = (await mod.updateAgents({ rest, say: () => {}, err: () => {}, components: [component], bound: 1000, pageBound: 200, sleep: async () => {} })).failed.map((l) => `${l.agent}: ${l.reason}`)
    assert.equal(f.reads.get(bad), 1, `the validation answer was asked again: ${f.reads.get(bad)} reads`)
    assert.ok(left.some((l) => l.includes(bad) && /answered permanently \(not retried\): GET .*400/.test(l)), `the permanent answer not named: ${left.join(" | ")}`)
    assert.ok((f.reads.get(slow) ?? 0) >= 2, `the 503 was not tried again: ${f.reads.get(slow)} reads`)
    for (const [said, kind] of [["Wrong number of parameters: expected 3, got 2", "permanent"], ["The operation was aborted due to timeout", "transient"], ["GET x: 404 not found", "transient"], ["Worker not found: c/ShemOtherReaper()", "transient"], ["GET x: 409 conflict", "permanent"], ["GET x: 503 busy", "transient"], ["", "transient"], ["error: Failed to connect to the server", "transient"], ["(stopped at its bound, 300000 ms)", "transient"]])
      assert.equal(mod.answerKind(said), kind, `${said}: ${mod.answerKind(said)}, not ${kind}`)
  },
  "update-agents-pending-queued": async (mod) => {
    // (decision 676: a 400 for an agent whose update to this same revision is pending already is counted queued; one
    // whose pending update is to another revision, and a plain 400, stay refusals, named, agents-left)
    const same = 'ShemCounter("same")', other = 'ShemCounter("other")', plain = 'ShemCounter("plain")'
    const m = await move(mod, [{ name: same, status: "Suspended", revision: 1 }, { name: other, status: "Suspended", revision: 1 }, { name: plain, status: "Idle", revision: 1 }], { pending: { [same]: component.revision, [other]: component.revision + 1 }, refuse: new Set([plain]) })
    const { clean, failed } = await m.run
    assert.deepEqual(failed.map((l) => l.agent).sort(), [other, plain].sort(), `left behind: ${failed.map((l) => `${l.agent}: ${l.reason}`).join(" | ")}`)
    assert.equal(clean, false, "a refusal counted clean")
    const line = m.said.find((s) => /Shem agents below revision/.test(s)) ?? ""
    assert.ok(line.includes(`1 with their update to it pending already when asked, queued (${same})`), `the pending one not named queued: ${line}`)
    assert.ok(line.includes("1 updates asked") && line.includes("1 queued"), `not counted queued: ${line}`)
  },
  "update-agents-page-progress": async (mod) => {
    const m = await move(mod, many(mod.PAGE + 3))
    await m.run
    const lines = m.said.filter((s) => /listing page/.test(s))
    assert.equal(lines.length, 2, `page lines: ${lines.join(" | ")}`)
    assert.match(lines[1], /^shemgolem:test: listing page 2: 103 agents so far, in \d+\.\d s$/)
  },
  "update-agents-manual-only": async (mod) => {
    const sleeping = 'ShemFunction("http-sleeping")', idle = 'ShemFunction("ft-t-idle")', running = 'ShemFunction("http-running")', actor = 'ShemCounter("a")'
    const m = await move(mod, [{ name: sleeping, status: "Suspended", revision: 1 }, { name: idle, status: "Idle", revision: 1 }, { name: running, status: "Running", revision: 1 }, { name: actor, status: "Idle", revision: 1 }])
    const { clean } = await m.run
    assert.deepEqual(m.updates, [sleeping, idle, running, actor].map((name) => ({ name, mode: "manual" })), "the updates asked: not every one manual, with wake-up disabled")
    const line = m.said.find((s) => /Shem agents below revision/.test(s)) ?? ""
    assert.ok(line.includes(`2 mid-invocation, each finishing on its code and moved when it ends (${sleeping} (Suspended), ${running} (Running))`), `not named in the report: ${line}`)
    assert.ok(clean, "a queued update counted as left behind")
  },
  "update-agents-units": async (mod) => {
    // (decision 672: each waker moves after its owner, stays with an owner left behind, is held with an owner whose
    // update is queued or that this move leaves, and fails the move, by name, when no owner accounts for it)
    const sha = (t) => createHash("sha256").update(t).digest("hex")
    const w = (actor, key, i) => `ShemWaker("${sha(JSON.stringify([actor, key, i]))}")`
    const actor = { type_name: "ShemCounter", methods: [{ name: "deliver", description: 'Deliver one Shem wire to the actor "counter"' }, { name: "exists" }, { name: "waiting" }] }
    const types = [actor, ...["Reaper", "Inbox", "Waker"].map((h) => ({ type_name: `Shem${h}`, methods: h === "Reaper" ? [{ name: "reap" }, { name: "revision" }] : [{ name: "x" }] }))]
    const A = 'ShemCounter("a")', B = 'ShemCounter("b")', C = 'ShemCounter("c")', D = 'ShemCounter("d")', E = 'ShemCounter("e")', R = 'ShemInbox("r1")'
    const orphan = w("counter", "zz", 0)
    const agents = [
      [A, "Idle", 1], [w("counter", "a", 0), "Idle", 1], [w("counter", "a", 1), "Suspended", 1],
      [B, "Idle", 1], [w("counter", "b", 0), "Idle", 1],
      [C, "Running", 1], [w("counter", "c", 0), "Idle", 1],
      [D, "Idle", 2], [w("counter", "d", 0), "Idle", 1],
      // (a gap: E's waker 1 deleted by hand, its waker 2 still found)
      [E, "Idle", 1], [w("counter", "e", 0), "Idle", 1], [w("counter", "e", 2), "Idle", 1],
      [R, "Idle", 1], ['ShemWaker("rc:r1")', "Idle", 1], ['ShemWaker("rc:r1:p6")', "Idle", 1], ['ShemWaker("rc:gone")', "Idle", 1],
      [orphan, "Idle", 1]
    ].map(([name, status, revision]) => ({ name, status, revision }))
    const run = async (options = {}) => {
      const f = fake(agents.map((a) => ({ ...a })), { refuse: new Set([B]) })
      const said = []
      const r = await mod.updateAgents({ rest: f.rest, say: (x) => said.push(x), err: (x) => said.push(x), components: [{ ...component, types }], bound: 300, pageBound: 200, sleep: async () => {}, ...options })
      return { order: f.updates.map((u) => u.name), said: said.join(" | "), r }
    }
    const all = await run()
    const at = (n) => all.order.indexOf(n)
    for (const [owner, ws] of [[A, [w("counter", "a", 0), w("counter", "a", 1)]], [E, [w("counter", "e", 0), w("counter", "e", 2)]], [R, ['ShemWaker("rc:r1")', 'ShemWaker("rc:r1:p6")']]])
      for (const x of ws) assert.ok(at(owner) >= 0 && at(x) > at(owner), `${x} not moved after its owner ${owner}: ${all.order.join(", ")}`)
    assert.ok(at(w("counter", "d", 0)) >= 0, `the waker of an actor on the revision already not moved: ${all.order.join(", ")}`)
    assert.ok(at('ShemWaker("rc:gone")') >= 0 && /whose record is gone, moved \(ShemWaker\("rc:gone"\)\)/.test(all.said), `a waker whose record is gone: ${all.said}`)
    assert.ok(at(w("counter", "b", 0)) < 0, `the waker of an actor left behind was moved: ${all.order.join(", ")}`)
    assert.ok(all.r.failed.some((l) => l.agent === w("counter", "b", 0) && l.reason.includes(`its owner ${B} stays on its old revision`)), `the waker left with its owner not named: ${JSON.stringify(all.r.failed)}`)
    assert.ok(at(w("counter", "c", 0)) < 0 && all.said.includes(`${w("counter", "c", 0)} (with ${C})`), `the waker of an actor whose update is queued: moved, or not named as held: ${all.said}`)
    assert.ok(!all.r.failed.some((l) => l.agent === w("counter", "c", 0)), "a held waker counted as left behind")
    assert.ok(at(orphan) < 0 && all.r.failed.some((l) => l.agent === orphan && /no actor or record of this component accounts for it/.test(l.reason)), `the waker no owner accounts for: moved, or not failed by name: ${JSON.stringify(all.r.failed)}`)
    // (only the helpers: the actors left, their wakers held with them; the record and its wakers moved)
    const helpers = await run({ only: "helpers" })
    assert.ok(!helpers.order.some((n) => n.startsWith("ShemCounter") || [w("counter", "a", 0), w("counter", "e", 0)].includes(n)), `only helpers: an actor or its waker moved: ${helpers.order.join(", ")}`)
    assert.ok(helpers.order.includes('ShemWaker("rc:r1")'), `only helpers: the record's waker not moved: ${helpers.order.join(", ")}`)
    // (`leave`: an owner left by the caller keeps its wakers, held)
    const left = await run({ leave: [A, R] })
    for (const n of [A, w("counter", "a", 0), R, 'ShemWaker("rc:r1")', 'ShemWaker("rc:r1:p6")']) assert.ok(!left.order.includes(n), `left by the caller, ${n} moved: ${left.order.join(", ")}`)
  },
  "update-agents-helpers": async (mod) => {
    const helpers = ["Reaper", "Inbox", "Sender", "Log", "Waker", "Creator", "Call"].map((h) => ({ type_name: `ShemOther${h}`, methods: h === "Reaper" ? [{ name: "reap" }, { name: "revision" }] : [{ name: "x" }] }))
    // (the wakers a record's, `rc:` and its handle: moved after it, decision 672)
    const asleep = 'ShemOtherWaker("rc:rc-1:p6")'
    const agents = [...["Inbox(\"pool-3-0\")", "Inbox(\"rc-1\")", "Sender(\"pool-2-0\")", "Log(\"router\")", "Waker(\"rc:rc-1\")", "Reaper()", "Creator()", "Call(\"c\")"].map((n) => ({ name: `ShemOther${n}`, status: "Idle", revision: 1 })),
      { name: asleep, status: "Suspended", revision: 1 }, { name: 'ShemCounter("a")', status: "Idle", revision: 1 }]
    const types = [actorType, fnType, ...helpers]
    const run = async (only) => {
      const f = fake(agents.map((a) => ({ ...a })))
      const said = []
      const r = await mod.updateAgents({ rest: f.rest, say: (s) => said.push(s), components: [{ ...component, types }], bound: 1000, pageBound: 200, sleep: async () => {}, ...(only === undefined ? {} : { only }) })
      return { asked: f.updates.map((u) => u.name).sort(), said, r }
    }
    const all = await run()
    const want = ['ShemCounter("a")', 'ShemOtherInbox("pool-3-0")', 'ShemOtherInbox("rc-1")', 'ShemOtherLog("router")', 'ShemOtherSender("pool-2-0")', 'ShemOtherWaker("rc:rc-1")', asleep].sort()
    assert.deepEqual(all.asked, want, "the agents asked their update")
    assert.ok(all.said.some((l) => l.includes(`(${asleep} (Suspended))`)), `the waker asleep not named: ${all.said.join(" | ")}`)
    const helpersOnly = await run("helpers")
    assert.deepEqual(helpersOnly.asked, want.filter((n) => n !== 'ShemCounter("a")'), "only helpers: the agents asked")
  }
}

let failed = false
const report = (ok, name, why) => { if (!ok) failed = true; console.log(ok ? `ok - ${name}` : `not ok - ${name}: ${why}`) }
try {
  const real = await load()
  for (const [name, f] of Object.entries(checks)) {
    try { await f(real); report(true, name) } catch (e) { report(false, name, String(e?.message ?? e).split("\n")[0]) }
  }
  if (process.argv.includes("--mutants")) {
    const catches = { "permanent-retried": "update-agents-permanent-fails", "page-bound-unbounded": "update-agents-page-bound", "cursor-dropped": "update-agents-pages", "page-failure-swallowed": "update-agents-page-fails", "fn-automatic": "update-agents-manual-only", "helpers-unmoved": "update-agents-helpers", "waker-unmoved": "update-agents-helpers", "waker-unowned": "update-agents-units", "actor-moves-alone": "update-agents-units", "unaccounted-moved": "update-agents-units", "gap-stops": "update-agents-units", "pending-refused": "update-agents-pending-queued", "pending-any-target": "update-agents-pending-queued" }
    for (const [mutant, by] of Object.entries(catches)) {
      const mod = await load(mutant)
      const caught = await checks[by](mod).then(() => false, () => true)
      report(caught, `update-agents mutant ${mutant} caught by ${by}`, "it passed")
    }
  }
} finally { rmSync(scratch, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)

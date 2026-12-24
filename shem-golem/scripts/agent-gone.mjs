// Every read that decides whether a Golem agent is gone decides it in one place, `agentGone` (src/oplog-page.ts): a
// 404, or the 400 Golem 1.6.4 answers for a deleted agent's oplog (G44), read by its text, since its code
// (`VALIDATION_ERROR`) is that of any refused request. This pins that function to what Golem really answers, as GD10
// pins `shem deploy golem` to the deploy script's own lines.
// Offline (test.sh's setup): `agentGone` reads the body a server answered, captured in scripts/agent-gone-400.json,
// as gone; a 404 as gone; Golem's other validation errors, and the same body with another wording, not. And no other
// code reads "does not exist" itself (src/*.ts, scripts/*.mjs): each imports `agentGone`. Mutants (`--mutants`):
// `gone-404-only` (`agentGone` reads only a 404), `own-text-read` (a script reads the text itself again, as
// watch-events.mjs did and missed it, the text cut at 200 characters, solo4's deleting-none on 417edf79).
// On a server (`--server <run>`): an agent of the log type (`ShemLog("agent-gone-<run>")`) is made, by a read of it,
// and deleted through Golem's REST API; its oplog's answer, and its metadata's, must be read as gone, and the oplog's
// body, its ids put back as the fixture writes them (`<agent>`), must be the fixture's: a change in Golem's wording
// fails here, not in a deletion run. `--capture <run>` writes the fixture from a server instead (then read it, and
// run this offline, before committing it).
//   node scripts/agent-gone.mjs [--mutants] | --server <run> | --capture <run>
import { readFileSync, writeFileSync, readdirSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { agentGone } from "../src/oplog-page.ts"
import "./env.mjs"

const here = new URL(".", import.meta.url).pathname
const fixtureFile = `${here}agent-gone-400.json`
const args = process.argv.slice(2)
const REST_BOUND = 10_000, CLI_BOUND = 60_000, GONE_SEEN = 30_000
let failed = false
const report = (name, wrong) => {
  if (wrong.length === 0) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) }
}

/** What the offline check finds wrong with a reading (`gone`) and the sources (`files`: name -> text). */
const offline = (gone, files) => {
  const wrong = []
  const fixture = JSON.parse(readFileSync(fixtureFile, "utf8"))
  if (!gone(fixture.status, fixture.body)) wrong.push(`Golem's captured answer for a deleted agent's oplog (${fixture.status} ${fixture.body.slice(0, 160)}) is not read as gone`)
  if (!gone(404, "")) wrong.push("a 404 is not read as gone")
  const other = JSON.stringify({ code: "VALIDATION_ERROR", errors: ["Invalid request: count must be positive"] })
  if (gone(400, other)) wrong.push(`another validation error (${other}) is read as gone`)
  const reworded = fixture.body.replace(/does not exist/g, "was not found")
  if (gone(400, reworded)) wrong.push("the captured answer reworded is still read as gone: the reading does not read the wording, so it cannot pin it")
  if (gone(500, fixture.body)) wrong.push("a 500 is read as gone")
  for (const [name, text] of Object.entries(files)) {
    text.split("\n").forEach((l, i) => {
      if (/^\s*(\/\/|\*|\/\*\*)/.test(l)) return
      if (/includes\(\s*["'`][^"'`]*does not exist|\/[^/\n]*does not exist[^/\n]*\/[a-z]*\.test\(/.test(l)) wrong.push(`${name}:${i + 1}: reads "does not exist" itself, not through agentGone: ${l.trim().slice(0, 120)}`)
    })
  }
  return wrong
}
const sources = () => {
  const out = {}
  for (const f of readdirSync(`${here}../src`)) if (f.endsWith(".ts") && f !== "oplog-page.ts") out[`src/${f}`] = readFileSync(`${here}../src/${f}`, "utf8")
  for (const f of readdirSync(here)) if (f.endsWith(".mjs") && f !== "agent-gone.mjs") out[`scripts/${f}`] = readFileSync(`${here}${f}`, "utf8")
  return out
}

if (args[0] === "--server" || args[0] === "--capture") {
  const run = args[1] ?? String(Date.now() % 1_000_000)
  const need = (k) => { const v = process.env[k]; if (!v) { console.log(`not ok - agent-gone-server: ${k} is not set`); process.exit(1) } return v }
  const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
  const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
  const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
  const cwd = new URL("..", import.meta.url).pathname
  const cli = (a) => spawnSync("golem", a, { cwd, encoding: "utf8", timeout: CLI_BOUND, killSignal: "SIGKILL" })
  const said = (r) => String(r.error?.message ?? `${r.stdout ?? ""}${r.stderr ?? ""}`).replace(/\s+/g, " ").slice(-300)
  const c = cli(["component", "get", ...where, "shemgolem:effect-main", "--format", "json"])
  if (c.status !== 0) { console.log(`not ok - agent-gone-server: the component: ${said(c)}`); process.exit(1) }
  const comp = JSON.parse(c.stdout.slice(c.stdout.indexOf("{"))).componentId
  const agent = `ShemLog("agent-gone-${run}")`
  const path = `${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}`
  const rest = async (url, o = {}) => {
    const r = await fetch(url, { ...o, headers: auth, signal: AbortSignal.timeout(REST_BOUND) })
    return { status: r.status, text: await r.text() }
  }
  const made = cli(["agent", "invoke", ...where, "--format", "json", agent, "recentJson"])
  if (made.status !== 0) { console.log(`not ok - agent-gone-server: ${agent} could not be made: ${said(made)}`); process.exit(1) }
  const del = await rest(path, { method: "DELETE" })
  if (del.status !== 200 && del.status !== 204) { console.log(`not ok - agent-gone-server: DELETE ${agent}: ${del.status} ${del.text.slice(0, 200)}`); process.exit(1) }
  // (its metadata says gone at once or soon: the deletion's own bound, `GONE_SEEN`)
  let meta, by = Date.now() + GONE_SEEN
  for (; Date.now() < by; await new Promise((r) => setTimeout(r, 500))) { meta = await rest(path); if (meta.status !== 200) break }
  const op = await rest(`${path}/oplog?count=10&from=1`)
  // (the ids as the fixture writes them: the agent's whole id, environment and component, as `<agent>`)
  const normal = (t) => t.replace(/agent \S+\/\S+\/ShemLog\(\\?"agent-gone-[0-9]+\\?"\)/g, "agent <agent>")
  if (args[0] === "--capture") {
    writeFileSync(fixtureFile, `${JSON.stringify({ golem: cli(["--version"]).stdout.trim(), status: op.status, body: normal(op.text) }, null, 2)}\n`)
    console.log(`# captured ${op.status} ${normal(op.text)} into ${fixtureFile}`)
    process.exit(0)
  }
  const fixture = JSON.parse(readFileSync(fixtureFile, "utf8"))
  const wrong = []
  if (!agentGone(meta.status, meta.text)) wrong.push(`its metadata after the DELETE (${meta.status} ${meta.text.slice(0, 160)}) is not read as gone`)
  if (!agentGone(op.status, op.text)) wrong.push(`its oplog after the DELETE (${op.status} ${op.text.slice(0, 300)}) is not read as gone`)
  if (op.status !== fixture.status || normal(op.text) !== fixture.body) wrong.push(`Golem's answer for a deleted agent's oplog is not the one captured (${fixture.golem}): ${op.status} ${normal(op.text).slice(0, 300)}, not ${fixture.status} ${fixture.body.slice(0, 300)}`)
  report(`agent-gone-server: a deleted agent's metadata (${meta.status}) and oplog (${op.status}) are read as gone, its oplog's answer the one captured`, wrong)
  process.exit(failed ? 1 : 0)
}

report("agent-gone: every gone read is agentGone's, and it reads Golem's captured answer for a deleted agent as gone (G44)", offline(agentGone, sources()))
if (args.includes("--mutants")) {
  const mutants = {
    "gone-404-only": () => offline((s) => s === 404, sources()),
    "own-text-read": () => offline(agentGone, { ...sources(), "scripts/watch-events.mjs": `${sources()["scripts/watch-events.mjs"]}\nconst g = (r, text) => r.status === 400 && /does not exist/i.test(text)\n` })
  }
  for (const [name, f] of Object.entries(mutants)) {
    const caught = f()
    if (caught.length > 0) console.log(`ok - agent-gone mutant ${name} caught: ${caught[0].slice(0, 200)}`)
    else { failed = true; console.log(`not ok - agent-gone mutant ${name}: not caught`) }
  }
}
process.exit(failed ? 1 : 0)

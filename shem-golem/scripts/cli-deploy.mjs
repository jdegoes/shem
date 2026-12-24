// `shem deploy golem` against a throwaway Golem server (ticket 76; the command is code/shem/src/shem/cli/deploy.ts, its
// own part checked by code/shem/test/cli-deploy-golem.ts over a fake deploy). This package's own golem.yaml and
// components are deployed with the command, which calls this package's deploy library as `npm run deploy` does; the versions of
// ticket 13's actors (src/deploys-app.ts, `dpl`) are switched as scripts/deploys.mjs switches them (its version file,
// its cards written into golem.yaml, `golem build`), and golem.yaml and the version file are put back at the end.
//
//   CLI-D1  `shem deploy golem -L --yes --json` exits 0 with one object (provider golem, environment local, the router's
//           URL, the deployment, the components' revisions, agents, held), the URL the server's (SHEM_GOLEM_HTTP/shem),
//           and `shem call --url` on it answers (criteria 1 and 10).
//   CLI-D2  a second deploy, after a method change (v1 to compatible), leaves golem.yaml as it was, counts the moved
//           agents (agents.moved at least the actor made by the first), and that actor answers with the new code
//           (criterion 2); traffic was held (held true, criterion 3; deploy-check proves the hold itself).
//   CLI-D3  --skip-agent-updates says "agent updates skipped" and --json has skipped true (criterion 4).
//   CLI-D4  --plan exits 0 and changes nothing: the current deployment is the same after it (criterion 5).
//   CLI-D5  an agent whose update Golem refuses (a REST proxy of this script's own refuses `dpl` agents' updates) makes
//           the deploy exit 1, naming the agent on stderr and in agents.failed (criterion 6, as the spec says it;
//           decision 508).
//   CLI-D6  no Golem server answering exits 3 naming `golem server run` (criterion 9).
//
// Run by test.sh's deploy part, after deploy-check. Needs the core built (`npm run build` in ../shem) and the
// environment scripts/golem-server.mjs sets.
//   node scripts/cli-deploy.mjs
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { need } from "./env.mjs"
import { treeCopy } from "./tree-copy.mjs"

// (every revision built and deployed from a copy of the package made now, scripts/tree-copy.mjs, and only the copy
// written: a write to the tree under test voids the run, ticket 32's R10; Shem's CLI is the tree's, read only)
const dir = treeCopy()
const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "shem", "bin", "shem.mjs")
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const yamlFile = join(dir, "golem.yaml"), versionFile = join(dir, "src", "deploys-version.ts")
const yaml = readFileSync(yamlFile, "utf8"), versionText0 = readFileSync(versionFile, "utf8")
const writeYaml = (text) => { writeFileSync(`${yamlFile}.${process.pid}.tmp`, text); renameSync(`${yamlFile}.${process.pid}.tmp`, yamlFile) }
const versionText = (v) => versionText0.replace(/DEPLOYS_VERSION: Version = "[^"]*"/, `DEPLOYS_VERSION: Version = "${v}"`)
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")

/** `shem` run in this package's folder: its exit code, stdout's and stderr's lines. */
const shem = (args, env = {}) => new Promise((done) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd: dir, env: { ...process.env, ...env } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
/** Version `v` of ticket 13's actors written, its cards made into golem.yaml, and built (as scripts/deploys.mjs). */
const prepare = (v) => {
  writeFileSync(versionFile, versionText(v))
  const cards = spawnSync("npm", ["run", "cards", "--silent"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (cards.status !== 0 || !cards.stdout.startsWith("agents:")) throw new Error(`${v}: npm run cards exited ${cards.status}: ${(cards.stderr || cards.stdout).slice(-600)}`)
  writeYaml(yaml.slice(0, yaml.indexOf("\nagents:\n") + 1) + cards.stdout)
  const built = spawnSync("golem", ["build", "--skip-check", "-Y"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (built.status !== 0) throw new Error(`${v}: golem build exited ${built.status}: ${(built.stderr || built.stdout).slice(-600)}`)
  return readFileSync(yamlFile, "utf8")
}
const rest = async (path) => {
  const r = await fetch(`${api}/v1/${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`GET ${path}: ${r.status}`)
  return r.json()
}
const currentDeployment = async () => {
  const out = spawnSync("golem", ["component", "list", "-L", "--format", "json"], { cwd: dir, encoding: "utf8" }).stdout
  const env = JSON.parse(out.slice(out.indexOf("{"))).components?.[0]?.environmentId
  return (await rest(`envs/${env}`)).currentDeployment.deploymentRevision
}
/** The main component's ShemDpl agents, by Golem's paged `workers/find` listing (tests only). */
const dplAgents = async () => {
  const out = spawnSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { cwd: dir, encoding: "utf8" }).stdout
  const component = JSON.parse(out.slice(out.indexOf("{"))).componentId
  const found = []
  for (let cursor, n = 0; n < 1000; n++) {
    const r = await fetch(`${api}/v1/components/${component}/workers/find`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ count: 500, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(30_000) })
    if (!r.ok) throw new Error(`workers/find: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const page = await r.json()
    for (const w of page.workers ?? []) if (String(w.agentId?.agentId).startsWith("ShemDpl(")) found.push(w.agentId.agentId)
    if (!page.cursor) return found
    cursor = page.cursor
  }
  throw new Error("workers/find did not end within 1000 pages")
}
const deployJson = async (flags = [], env = {}) => {
  const r = await shem(["deploy", "golem", "-L", "--yes", "--json", ...flags], env)
  return { ...r, doc: r.out.length === 1 ? JSON.parse(r.out[0]) : undefined }
}

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const KEY = JSON.stringify({ id: `cli-deploy-${Date.now()}` })

try {
  let url
  await check("CLI-D1 shem deploy golem -L --yes --json deploys this package's golem.yaml, prints one object with the router's URL, and shem call --url answers on it", async () => {
    prepare("v1")
    const r = await deployJson()
    assert.equal(r.code, 0, `exit ${r.code}: ${r.err.slice(-8).join("\n")}`)
    assert.equal(r.doc.provider, "golem")
    assert.equal(r.doc.environment, "local")
    assert.equal(r.doc.url, `${http}/shem`)
    assert.ok(r.doc.components.length >= 1 && r.doc.components.every((c) => Number.isInteger(c.revision)), JSON.stringify(r.doc.components))
    url = r.doc.url
    const called = await shem(["call", "dpl", KEY, "version", "--url", url])
    assert.deepEqual([called.code, called.out], [0, ['"v1"']], called.err.join("\n"))
  })
  await check("CLI-D2 a second deploy after a method change leaves golem.yaml unchanged, moves the actor made by the first (agents.moved), which answers with the new code; traffic held", async () => {
    const before = prepare("compatible")
    const r = await deployJson()
    assert.equal(r.code, 0, `exit ${r.code}: ${r.err.slice(-8).join("\n")}`)
    assert.equal(readFileSync(yamlFile, "utf8"), before, "golem.yaml byte for byte as before the deploy")
    assert.ok(r.doc.agents.moved >= 1, `agents.moved ${r.doc.agents.moved}`)
    assert.deepEqual([r.doc.agents.skipped, r.doc.agents.failed], [false, []])
    assert.equal(r.doc.held, true, `held (window ${r.doc.window})`)
    const called = await shem(["call", "dpl", KEY, "version", "--url", url])
    assert.deepEqual([called.code, called.out], [0, ['"compatible"']], called.err.join("\n"))
  })
  await check("CLI-D3 --skip-agent-updates says agent updates skipped on stderr; --json has skipped true", async () => {
    prepare("v1")
    const r = await deployJson(["--skip-agent-updates"])
    assert.equal(r.code, 0, `exit ${r.code}: ${r.err.slice(-8).join("\n")}`)
    assert.ok(r.err.some((l) => l.includes("agent updates skipped")))
    assert.equal(r.doc.agents.skipped, true)
  })
  await check("CLI-D4 --plan exits 0 and changes nothing", async () => {
    const before = await currentDeployment()
    prepare("compatible")
    const r = await shem(["deploy", "golem", "-L", "--plan"])
    assert.equal(r.code, 0, `exit ${r.code}: ${r.err.slice(-8).join("\n")}`)
    assert.equal(await currentDeployment(), before, "the same deployment current")
  })
  await check("CLI-D5 an agent whose update Golem refuses makes the deploy exit 1, naming it on stderr and in agents.failed", async () => {
    // (a proxy of Golem's REST API that refuses the updates of `dpl` agents, Golem's ShemDpl(...), as Golem refuses one;
    // the deploy is of a changed version, so that the agents are below the new revision and their updates are asked)
    const proxy = await new Promise((resolve) => {
      const server = createServer(async (req, res) => {
        const chunks = []
        for await (const c of req) chunks.push(c)
        if (req.method === "POST" && /\/workers\/ShemDpl\([^/]*\/update$/.test(decodeURIComponent(req.url ?? ""))) { res.writeHead(409); res.end("refused by the test's proxy"); return }
        try {
          const r = await fetch(`${api}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization ?? "", ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}) }, body: chunks.length > 0 ? Buffer.concat(chunks) : undefined })
          res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
          res.end(Buffer.from(await r.arrayBuffer()))
        } catch (e) { res.writeHead(502); res.end(String(e)) }
      })
      server.listen(0, "127.0.0.1", () => resolve(server))
    })
    try {
      // (its precondition, said by name: a ShemDpl agent there for the proxy to refuse the update of, made by CLI-D1 and
      // CLI-D2's revisions. With none (window8: those checks failed at their build), the deploy rightly exits 0, which
      // read as a wrong exit code)
      const dpl = await dplAgents()
      if (dpl.length === 0) throw new Error("no dpl agent to refuse: CLI-D1 and CLI-D2 made none (ShemDpl, by Golem's workers/find listing)")
      const r = await deployJson([], { SHEM_GOLEM_API_URL: `http://127.0.0.1:${proxy.address().port}` })
      assert.equal(r.code, 1, `exit ${r.code}: ${r.err.slice(-8).join("\n")}`)
      const named = r.doc.agents.failed.find((f) => f.agent.startsWith("ShemDpl("))
      assert.ok(named !== undefined && /refused by the test's proxy/.test(named.reason), JSON.stringify(r.doc.agents.failed))
      // (with --json, each of shem's stderr lines is a JSON object: {"shem": <text>, "kind": <kind>})
      const said = r.err.flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
      assert.ok(said.some((l) => l.kind === "failed" && l.shem?.startsWith("left on its old code: ") && l.shem.includes(named.agent)), r.err.slice(-8).join("\n"))
    } finally { proxy.close() }
  })
  await check("CLI-D6 no Golem server answering exits 3 naming golem server run", async () => {
    const r = await shem(["deploy", "golem", "-L", "--yes"], { GOLEM_BUILTIN_LOCAL_URL: "http://127.0.0.1:1" })
    assert.deepEqual([r.code, r.out], [3, []])
    assert.match(r.err.join("\n"), /golem server run/)
  })
} finally {
  // (v1 put back, the version the rest of the suite runs, its agents left where they are)
  try { prepare("v1"); await deployJson(["--skip-agent-updates"]) } catch (e) { failed = true; console.log(`not ok - put v1 back: ${String(e?.message ?? e)}`) }
  writeFileSync(versionFile, versionText0)
  writeYaml(yaml)
}
process.exit(failed ? 1 : 0)

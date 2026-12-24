// Decision 672's actor tag (src/actor-tag.ts, as built, dist/actor-tag.js): the deploy's move reads an actor type's
// Shem name from its `deliver` description to derive its wakers' keys, so that field is written and read by one module.
// - actor-tag-parses: every actor of the application (both components, `npm run cards -- --actor-names`, from the
//   implementations) has a tag that parses back to its name (mutant `tag-unparsed`: the parse keeps the JSON quotes);
// - actor-tag-written: the actor's agent definition (src/shem-golem.ts's `actorAgent`) gives `deliver` the tag as its
//   description, and nothing else (mutant `description-literal`: the description edited to prose).
//   node scripts/actor-tag-check.mjs [--mutants]
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = join(dirname(fileURLToPath(import.meta.url)), "..")
const tagSource = readFileSync(join(here, "dist", "actor-tag.js"), "utf8")
const hostSource = readFileSync(join(here, "src", "shem-golem.ts"), "utf8")
const listed = spawnSync("npm", ["run", "cards", "--silent", "--", "--actor-names"], { cwd: here, encoding: "utf8" })
if (listed.status !== 0) { console.log(`not ok - actor-tag-check: npm run cards -- --actor-names failed: ${(listed.stdout + listed.stderr).slice(0, 400)}`); process.exit(1) }
const names = Object.values(JSON.parse(listed.stdout.trim().split("\n").pop())).flat()
const WRITTEN = "    deliver: method({ input: B.actor.deliver, success: Schema.Void, description: actorTag(name) }),\n"
const MUTANTS = {
  "tag-unparsed": ["tag", "const name = JSON.parse(description.slice(ACTOR_TAG.length));", "const name = description.slice(ACTOR_TAG.length);"],
  "description-literal": ["host", WRITTEN, '    deliver: method({ input: B.actor.deliver, success: Schema.Void, description: "Deliver one Shem wire" }),\n']
}
const scratch = mkdtempSync(join(tmpdir(), "actor-tag-check-"))
const checks = {
  "actor-tag-parses": async ({ tag }) => {
    assert.ok(names.length > 0, "no actors listed")
    const file = join(scratch, `actor-tag-${Math.random().toString(36).slice(2)}.mjs`)
    writeFileSync(file, tag)
    const m = await import(pathToFileURL(file).href)
    for (const n of names) assert.equal(m.actorOfTag(m.actorTag(n)), n, `the tag of ${n} parses to ${JSON.stringify(m.actorOfTag(m.actorTag(n)))}`)
    for (const other of ["Deliver one Shem wire", "", undefined, `${m.ACTOR_TAG}not json`]) assert.equal(m.actorOfTag(other), undefined, `${JSON.stringify(other)} parsed as a tag`)
  },
  "actor-tag-written": async ({ host }) => {
    const at = host.indexOf("const actorAgent = (name: string")
    assert.ok(at >= 0, "src/shem-golem.ts has no actorAgent")
    const block = host.slice(at, host.indexOf("\n})\n", at))
    assert.equal(block.split(WRITTEN).length, 2, "actorAgent's deliver is not described by actorTag(name), once")
    assert.ok(/^import \{ actorTag \} from "\.\/actor-tag\.js"$/m.test(host), "src/shem-golem.ts does not import actorTag from ./actor-tag.js")
  }
}
let failed = false
const report = (ok, name, why) => { if (!ok) failed = true; console.log(ok ? `ok - ${name}` : `not ok - ${name}: ${why}`) }
try {
  const real = { tag: tagSource, host: hostSource }
  for (const [name, f] of Object.entries(checks)) { try { await f(real); report(true, `${name}: ${names.length} actors`) } catch (e) { report(false, name, String(e?.message ?? e).split("\n")[0]) } }
  if (process.argv.includes("--mutants")) {
    const by = { "tag-unparsed": "actor-tag-parses", "description-literal": "actor-tag-written" }
    for (const [mutant, [which, from, to]] of Object.entries(MUTANTS)) {
      const text = real[which]
      if (text.split(from).length !== 2) { report(false, `actor-tag mutant ${mutant}`, "its line is not found once (the source changed)"); continue }
      const caught = await checks[by[mutant]]({ ...real, [which]: text.replace(from, to) }).then(() => false, () => true)
      report(caught, `actor-tag mutant ${mutant} caught by ${by[mutant]}`, "it passed")
    }
  }
} finally { rmSync(scratch, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)

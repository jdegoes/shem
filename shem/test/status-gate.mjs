// The 503 gate (decision 635, ticket 32): every 503 on every provider is core's one mapping's (`endStatus`,
// src/shem/internal/end-status.ts), so it carries `unavailable` with a typed reason, and a client (`Http.provider`,
// `shem try`) reads one shape: a 503 without one can only mean the server is not Shem's.
//
// Rules, with no exception, over the source of core (src/shem, its CLI's `serve --watch` version switcher too), Golem's
// router (../shem-golem/src), Cloudflare's Worker (../shem-cloudflare/src) and Cluster (../shem-cluster/src), each
// package's that exists here:
// - rule 503: no 503 answered in code but `endStatus`'s (comments and string contents are not code: "decision 503"
//   is no status; a client comparing a status it was answered, `=== 503`, answers none);
// - rule too-many: a Golem listing past what one listing reads answers 501 Unsupported (`tooMany`), never 503: it is no
//   call's end and not transient.
// Each refusal starts with its rule's label (`rule 503:`, `rule too-many:`).
//
//   node test/status-gate.mjs             checks; exits 1 with one line per refusal
//   node test/status-gate.mjs --mutants   also: a control (the sources as they are, refused by none), then each mutant,
//                                         edited in memory, must be refused by its own rule in its own words; the
//                                         self-test (a status that is not 503 changed) must be refused by none
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const code = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const ENDSTATUS = join("shem", "src", "shem", "internal", "end-status.ts")
const GOLEM = join("shem-golem", "src", "shem-golem.ts")
const CLOUDFLARE = join("shem-cloudflare", "src", "shem-cloudflare.ts")
const CORE_HTTP = join("shem", "src", "shem", "Http.ts")
const SWITCHER = join("shem", "src", "shem", "cli", "versions.ts")

/** Every .ts file under `dir` (relative to code/), recursively; none if it does not exist. */
const tsUnder = (dir) => {
  const at = join(code, dir)
  if (!existsSync(at)) return []
  return readdirSync(at, { recursive: true }).map(String).filter((f) => f.endsWith(".ts")).map((f) => join(dir, f))
}
const sources = () => new Map([...tsUnder(join("shem", "src")), ...tsUnder(join("shem-golem", "src")), ...tsUnder(join("shem-cloudflare", "src")),
  ...tsUnder(join("shem-cluster", "src"))].map((f) => [f, readFileSync(join(code, f), "utf8")]))

/** A line's code: its comments and the contents of its string literals left out (one line at a time; a block
 *  comment's lines carried by `inBlock`). */
const codeOf = (line, state) => {
  let out = "", i = 0
  while (i < line.length) {
    if (state.inBlock) { const end = line.indexOf("*/", i); if (end < 0) return out; state.inBlock = false; i = end + 2; continue }
    const c = line[i]
    if (c === "/" && line[i + 1] === "*") { state.inBlock = true; i += 2; continue }
    if (c === "/" && line[i + 1] === "/") return out
    if (c === "\"" || c === "'" || c === "`") {
      let j = i + 1
      while (j < line.length && line[j] !== c) j += line[j] === "\\" ? 2 : 1
      out += c + c; i = j + 1; continue
    }
    out += c; i++
  }
  return out
}

/** The refusals of `files` (path → text), each labelled by its rule. */
export const refusals = (files) => {
  const out = []
  for (const [path, text] of files) {
    if (path === ENDSTATUS) continue
    const state = { inBlock: false }
    text.split("\n").forEach((line, i) => {
      if (/\b503\b/.test(codeOf(line, state).replace(/[!=]==?\s*503\b/g, ""))) out.push(`rule 503: a 503 not from endStatus: ${path}:${i + 1}: ${line.trim().slice(0, 160)}`)
    })
  }
  const golem = files.get(GOLEM)
  if (golem !== undefined) {
    const lines = golem.split("\n")
    lines.forEach((line, i) => {
      if (line.includes("listed.value === \"too many\"") && !line.includes("respond(501, tooMany("))
        out.push(`rule too-many: a listing past its limit not answered 501 Unsupported: ${GOLEM}:${i + 1}: ${line.trim().slice(0, 160)}`)
    })
    if (lines.filter((l) => l.includes("respond(501, tooMany(")).length !== 2) out.push(`rule too-many: ${GOLEM}'s two listings (calls, actors) do not both answer tooMany 501`)
  }
  // (the gate reads the mapping it defers to: endStatus still answers 503 there)
  const mapping = files.get(ENDSTATUS)
  if (mapping === undefined || !/status: 503/.test(mapping)) out.push(`rule 503: ${ENDSTATUS} has no 503: the gate does not read core's mapping`)
  return out
}

const files = sources()
const found = refusals(files)
for (const r of found) console.log(`not ok - status-gate: ${r}`)
if (found.length === 0) console.log(`ok - status-gate: no 503 but endStatus's in ${files.size} source files (core${files.has(GOLEM) ? ", Golem" : ""}${files.has(CLOUDFLARE) ? ", Cloudflare" : ""}${[...files.keys()].some((f) => f.startsWith("shem-cluster")) ? ", Cluster" : ""}); Golem's listings past their limit 501`)
let failed = found.length > 0

if (process.argv.includes("--mutants")) {
  const edited = (path, from, to) => {
    const text = files.get(path)
    if (text === undefined || text.split(from).length !== 2) return undefined
    return new Map([...files, [path, text.replace(from, to)]])
  }
  // (each mutant: the file, the edit, the rule that must refuse it and its words; selfTest: refused by none)
  const mutants = [
    { name: "too-many-503", rule: "rule 503", path: GOLEM, from: "respond(501, tooMany(\"calls\"))", to: "respond(503, tooMany(\"calls\"))", expect: `a 503 not from endStatus: ${GOLEM}` },
    { name: "still-building-503", rule: "rule 503", path: CLOUDFLARE, from: "if (e instanceof GoneAway) return answerEnd({ interrupted: true })", to: "if (e instanceof GoneAway) return new Response(\"{}\", { status: 503 })", expect: `a 503 not from endStatus: ${CLOUDFLARE}` },
    { name: "switcher-bare-503", rule: "rule 503", path: SWITCHER, from: "if (now._tag === \"None\") return notServing(at.pathname, now.why)", to: "if (now._tag === \"None\") return new Response(now.why, { status: 503 })", expect: `a 503 not from endStatus: ${SWITCHER}` },
    { name: "too-many-500", rule: "rule too-many", path: GOLEM, from: "respond(501, tooMany(\"actors\"))", to: "respond(500, tooMany(\"actors\"))", expect: "a listing past its limit not answered 501 Unsupported" },
    { name: "self-test-other-status", rule: "rule 503", path: CORE_HTTP, from: "json(500, { defect: \"the actors could not be listed\" })", to: "json(502, { defect: \"the actors could not be listed\" })", selfTest: true }
  ]
  if (found.length > 0) console.log("not ok - status-gate mutants: HARNESS ERROR, the control (the sources as they are) is refused; no verdict counts")
  else for (const m of mutants) {
    if (!files.has(m.path)) { console.log(`skip - status-gate mutant ${m.name}: ${m.path} is not here`); continue }
    const changed = edited(m.path, m.from, m.to)
    if (changed === undefined) { failed = true; console.log(`not ok - status-gate mutant ${m.name}: does not apply (its text is not in ${m.path} exactly once)`); continue }
    const got = refusals(changed)
    const unlabelled = got.filter((r) => !/^rule (503|too-many):/.test(r))
    if (unlabelled.length > 0) { failed = true; console.log(`not ok - status-gate mutant ${m.name}: HARNESS ERROR, a refusal without its rule's label: ${unlabelled[0]}`); continue }
    if (m.selfTest) {
      if (got.length === 0) console.log(`ok - status-gate self-test ${m.name}: refused by none, reported not caught, as it must be`)
      else { failed = true; console.log(`not ok - status-gate self-test ${m.name}: refused: ${got[0]}`) }
      continue
    }
    const own = got.filter((r) => r.startsWith(`${m.rule}:`))
    if (own.some((r) => r.includes(m.expect))) console.log(`ok - status-gate mutant ${m.name} caught by ${m.rule}: "${m.expect}"`)
    else { failed = true; console.log(`not ok - status-gate mutant ${m.name}: not caught by ${m.rule}${got.length > 0 ? ` (refused only otherwise: ${got[0]})` : ""}`) }
  }
}
process.exit(failed ? 1 : 0)

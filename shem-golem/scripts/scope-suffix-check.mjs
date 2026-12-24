// src/scope-suffix.ts: a scope's suffix in its component's variable names (ticket 32). Checks that
//   - each scope's suffix is in capitals with every other character `_` (cases: lower, mixed, digits, punctuation);
//   - two scopes of one suffix are refused by name, and distinct ones are not;
//   - every variable this app's golem.yaml names (its components' env, its cards' env reads) is one a Golem manifest
//     accepts, and so are both variables of each scope this app defines (scripts/cards.ts);
// and with --mutants that the suffix as written (`as-written`, the old `SHEM_GOLEM_TRACE_Other`) fails it, by name.
//   node scripts/scope-suffix-check.mjs [--mutants]   (test.sh's setup)
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const source = readFileSync(new URL("../src/scope-suffix.ts", import.meta.url), "utf8")
const yaml = readFileSync(new URL("../golem.yaml", import.meta.url), "utf8")
const appScopes = [...readFileSync(new URL("./cards.ts", import.meta.url), "utf8").matchAll(/\bscope: "([^"]*)"/g)].map((m) => m[1])
const dir = mkdtempSync(join(tmpdir(), "scope-suffix-check-"))
let failed = false
const say = (ok, name, why = "") => { if (!ok) failed = true; console.log(`${ok ? "ok" : "not ok"} - ${name}${ok || !why ? "" : `: ${why}`}`) }
const load = async (text, tag) => { const f = join(dir, `scope-suffix-${tag}.ts`); writeFileSync(f, text); return import(f) }
const judge = (m) => {
  const out = []
  for (const [scope, want] of [["other", "OTHER"], ["Other", "OTHER"], ["billing2", "BILLING2"], ["eu-west.1", "EU_WEST_1"], ["a_b", "A_B"]])
    if (m.scopeSuffix(scope) !== want) out.push(`scope ${JSON.stringify(scope)} gave ${m.scopeSuffix(scope)}, not ${want}`)
  try { m.scopeSuffixes(["eu-west", "eu_west"]); out.push("eu-west and eu_west, one suffix, were not refused") } catch (e) { if (!/"eu-west" and "eu_west"/.test(String(e.message))) out.push(`refused without naming both: ${e.message}`) }
  try { m.scopeSuffixes(["", "other", "billing"]) } catch (e) { out.push(`distinct scopes refused: ${e.message}`) }
  const named = [...new Set([...yaml.matchAll(/^ {6}([A-Za-z0-9_]+): /gm)].map((x) => x[1]).filter((v) => /^(SHEM_|APP_)/.test(v)).concat([...yaml.matchAll(/: read : ([^"]+)"/g)].map((x) => x[1].trim())))]
  for (const v of named) if (!m.manifestAccepts(v)) out.push(`golem.yaml names ${v}, which a manifest refuses`)
  for (const s of appScopes) for (const v of [`SHEM_GOLEM_TRACE_${m.scopeSuffix(s)}`, `SHEM_GOLEM_TEST_TIMES_${m.scopeSuffix(s)}`]) if (!m.manifestAccepts(v)) out.push(`scope ${s}'s ${v} is one a manifest refuses`)
  return out
}
try {
  const real = await load(source, "real")
  const why = judge(real)
  say(why.length === 0 && appScopes.length > 0, `scope-suffix: suffixes, collisions refused, and every variable a manifest accepts (${appScopes.length} scope(s))`, why.join("; ") || "no scope found in scripts/cards.ts")
  if (process.argv.includes("--mutants")) {
    const find = 'scope.toUpperCase().replace(/[^A-Z0-9_]/g, "_")'
    const m = await load(source.replace(find, "scope"), "as-written")
    const caught = judge(m)
    say(source.includes(find) && caught.length > 0, `scope-suffix mutant as-written: caught${caught.length ? `, "${caught[0]}"` : ""}`)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)

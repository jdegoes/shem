// Load-time checks of `host`'s Golem names, outside Golem (the SDK stubbed, as for `npm run cards`): actor types
// whose agent names Golem takes for one (it compares them in kebab-case), or for a helper agent's, are refused when
// `host` runs, not by Golem's deploy (adversarial pass 83); a key too long for an agent id maps to a hash; and a host
// without `cleanup`, or with a `receiptRetention` that is no duration, is refused at once, naming it, and one whose
// `cleanup` gives no REST API (cleanupFromEnv with SHEM_GOLEM_API_URL or SHEM_GOLEM_API_TOKEN unset) is refused when
// an agent starts (`GOLEM_AGENT_ID` set), naming what is unset (ticket 32).
import * as Bodies from "../src/wire-bodies.js"
import { createHash } from "node:crypto"
import { Schema, SchemaAST } from "effect"
import * as Sdk from "@golemcloud/effect-golem"
import { Actor } from "shem"
import { agentKey, agentName, cleanupFromEnv, host } from "../src/shem-golem.js"

let failed = false
const cleanup = () => undefined
const mk = (name: string) => Actor.implement(Actor.define(name, { methods: { who: { result: Schema.String } } }))({ methods: { who: ({ succeed }) => [succeed(name)] } })
const refused = (label: string, names: ReadonlyArray<string>, scope?: string) => {
  let threw: unknown
  try { (host as (o: unknown) => unknown)({ actors: names.map(mk), cleanup, ...(scope ? { scope } : {}) }) } catch (e) { threw = e }
  // (refused for the names, not for anything else)
  if (threw && !/cleanup|receiptRetention/.test(String(threw))) console.log(`ok - ${label}`); else { failed = true; console.log(`not ok - ${label}: host ${threw ? `refused it otherwise: ${String(threw)}` : `took ${names.join(", ")}`}`) }
}
refused("names-kebab: abc and ABC", ["abc", "ABC"])
refused("names-kebab: abc and a-b-c", ["abc", "a-b-c"])
// (a digit keeps the case of the letter before it: `ShemA1B` and `ShemA1b` are one name to Golem, decision 267)
refused("names-kebab-digit: a1-b and a1b", ["a1-b", "a1b"])
for (const helper of ["call", "function", "inbox", "reaper", "waker", "watcher", "http"]) refused(`names-helper: ${helper}`, [helper])
refused("names-helper: other-call under scope other", ["other-call"], "other")
try { (host as (o: unknown) => unknown)({ actors: ["counter", "my-x", "myx"].map(mk), cleanup }); console.log("ok - names-distinct: distinct names are hosted") }
catch (e) { failed = true; console.log(`not ok - names-distinct: ${String(e)}`) }
const refusedFor = (label: string, options: Record<string, unknown>, why: RegExp) => {
  let threw: unknown
  try { (host as (o: unknown) => unknown)({ actors: [mk(`r${label.length}x`)], ...options }) } catch (e) { threw = e }
  if (threw && why.test(String(threw))) console.log(`ok - ${label}`); else { failed = true; console.log(`not ok - ${label}: ${threw ? String(threw) : "host took it"}`) }
}
refusedFor("host-cleanup-required: a host without cleanup is refused, naming Golem's REST API", {}, /cleanup is missing.*SHEM_GOLEM_API_URL/)
for (const bad of [-1, "soon", Infinity]) refusedFor(`host-retention-refused: receiptRetention ${String(bad)}`, { cleanup, receiptRetention: bad }, /receiptRetention/)
{
  const env = ["GOLEM_AGENT_ID", "SHEM_GOLEM_API_URL", "SHEM_GOLEM_API_TOKEN"] as const
  const saved = Object.fromEntries(env.map((k) => [k, process.env[k]]))
  const set = (vars: Partial<Record<typeof env[number], string>>) => { for (const k of env) { if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k] } }
  const agent = "ShemCall(\"x\")"
  /** Whether `host` started, with these variables set, else what it said. */
  const started = (vars: Partial<Record<typeof env[number], string>>, given: () => unknown = cleanupFromEnv) => {
    set(vars)
    try { (host as (o: unknown) => unknown)({ actors: [mk(`env${Object.keys(vars).length}x`)], cleanup: given }); return "started" } catch (e) { return String(e) } finally { set(saved) }
  }
  const expect = (label: string, got: string, ok: (s: string) => boolean) => {
    if (ok(got)) console.log(`ok - ${label}`); else { failed = true; console.log(`not ok - ${label}: ${got}`) }
  }
  expect("host-cleanup-env-unset: an agent whose cleanupFromEnv has neither variable refuses to start, naming both", started({ GOLEM_AGENT_ID: agent }),
    (s) => /SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN are not set/.test(s))
  expect("host-cleanup-env-unset: only the token unset, it is named, the URL not", started({ GOLEM_AGENT_ID: agent, SHEM_GOLEM_API_URL: "http://localhost:1" }),
    (s) => /SHEM_GOLEM_API_TOKEN is not set/.test(s) && !/SHEM_GOLEM_API_URL/.test(s))
  expect("host-cleanup-env-unset: only the URL unset, it is named, the token not", started({ GOLEM_AGENT_ID: agent, SHEM_GOLEM_API_TOKEN: "t" }),
    (s) => /SHEM_GOLEM_API_URL is not set/.test(s) && !/SHEM_GOLEM_API_TOKEN/.test(s))
  expect("host-cleanup-env-unset: a cleanup that gives nothing refuses to start", started({ GOLEM_AGENT_ID: agent }, () => undefined),
    (s) => /cleanup gives no REST API URL and token/.test(s))
  expect("host-cleanup-env-set: with both set an agent starts", started({ GOLEM_AGENT_ID: agent, SHEM_GOLEM_API_URL: "http://localhost:1", SHEM_GOLEM_API_TOKEN: "t" }), (s) => s === "started")
  expect("host-cleanup-env-set: outside an agent (a build), nothing is read", started({}), (s) => s === "started")
}
const short = "arg:{\"name\":\"w\"}"
const long = `arg:{"name":"${"n".repeat(600)}"}`
const hashed = agentKey("workspace", long)
const want = `h:${createHash("sha256").update(long).digest("hex")}`
if (agentKey("workspace", short) === short && hashed === want && `${agentName("workspace")}(${JSON.stringify(hashed)})`.length <= 512) console.log("ok - long-key-hash: a long key maps to its SHA-256, a short one to itself")
else { failed = true; console.log(`not ok - long-key-hash: ${hashed} (want ${want})`) }
// (a key of characters Golem escapes to six bytes, U+007F to U+009F, is measured as Golem renders it: hashed, decision 268)
for (const [label, ch] of [["DEL U+007F", "\u007f"], ["NEL U+0085", "\u0085"]] as const) {
  const k = `arg:${JSON.stringify({ name: ch.repeat(100) })}`
  if (agentKey("workspace", k).startsWith("h:")) console.log(`ok - long-key-escaped: a key of 100 ${label} is hashed`)
  else { console.log(`not ok - long-key-escaped: a key of 100 ${label} is kept, though Golem renders its id past 512 bytes`); failed = true }
}
// (no agent method takes an optional parameter: Golem's client encodes each key of a method's input as a parameter,
// and refuses a call that leaves one out, "failed to encode input: SchemaError(Missing key ...)", which a router's
// re-attach did for every receipt when the inbox's `attach` took an optional `reader` (ticket 32). A parameter that
// may be absent is `Schema.UndefinedOr`, the same WIT `option`, its key always given. Read from every method `host`'s
// agents declare, through the SDK stub's `methodSpecs`, each listed once however many hosts declare it. Answers are
// left out: an answer is one value, not parameters, and an optional key in it is encoded as `option` and decoded
// absent, as the inbox's `attach` answers `until`, which every receipt test reads)
{
  const specs = (Sdk as unknown as { readonly methodSpecs: ReadonlyArray<{ readonly input?: Record<string, { readonly ast?: SchemaAST.AST }>; readonly description?: string }> }).methodSpecs
  // (an enveloped method's body, src/wire-bodies.ts's BODIES, is no Golem input: Golem sees `{ p, body }`, and Shem
  // decodes the body with its own Schema, where a key left out is absent, decision 566)
  const bodies = new Set<unknown>(Object.values(Bodies.BODIES).flatMap((ms) => Object.values(ms)))
  const optional = specs.filter((s) => !bodies.has(s.input)).flatMap((s) => Object.entries(s.input ?? {}).filter(([, f]) => f?.ast !== undefined && SchemaAST.isOptional(f.ast))
    .map(([k]) => `${k} (of "${(s.description ?? "").slice(0, 60)}")`))
    .filter((x, i, all) => all.indexOf(x) === i)
  if (specs.length > 0 && optional.length === 0) console.log(`ok - agent-inputs-no-optional-key: none of ${specs.length} agent methods takes an optional parameter`)
  else { failed = true; console.log(`not ok - agent-inputs-no-optional-key: ${specs.length === 0 ? "no method read" : `optional parameters ${optional.join("; ")}`}`) }
}
process.exit(failed ? 1 : 0)

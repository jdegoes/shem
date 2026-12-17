// Load-time checks of `host`'s Golem names, outside Golem (the SDK stubbed, as for `npm run cards`): actor types
// whose agent names Golem takes for one (it compares them in kebab-case), or for a helper agent's, are refused when
// `host` runs, not by Golem's deploy (adversarial pass 83); and a key too long for an agent id maps to a hash.
import { createHash } from "node:crypto"
import { Schema } from "effect"
import { Actor } from "shem"
import { agentKey, agentName, host } from "../src/shem-golem.js"

let failed = false
const mk = (name: string) => Actor.implement(Actor.define(name, { methods: { who: { result: Schema.String } } }))({ methods: { who: ({ succeed }) => [succeed(name)] } })
const refused = (label: string, names: ReadonlyArray<string>, scope?: string) => {
  let threw: unknown
  try { (host as (o: unknown) => unknown)({ actors: names.map(mk), ...(scope ? { scope } : {}) }) } catch (e) { threw = e }
  if (threw) console.log(`ok - ${label}`); else { failed = true; console.log(`not ok - ${label}: host took ${names.join(", ")}`) }
}
refused("names-kebab: abc and ABC", ["abc", "ABC"])
refused("names-kebab: abc and a-b-c", ["abc", "a-b-c"])
// (a digit keeps the case of the letter before it: `ShemA1B` and `ShemA1b` are one name to Golem, decision 267)
refused("names-kebab-digit: a1-b and a1b", ["a1-b", "a1b"])
for (const helper of ["call", "function", "inbox", "function-input", "reaper", "mover", "settler", "waker", "watcher", "timer", "http"]) refused(`names-helper: ${helper}`, [helper])
refused("names-helper: other-call under scope other", ["other-call"], "other")
try { (host as (o: unknown) => unknown)({ actors: ["counter", "my-x", "myx"].map(mk) }); console.log("ok - names-distinct: distinct names are hosted") }
catch (e) { failed = true; console.log(`not ok - names-distinct: ${String(e)}`) }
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
process.exit(failed ? 1 : 0)

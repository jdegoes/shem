// The envelope of a Shem-to-Shem method (decision 566, src/wire-bodies.ts), for the scripts that call one directly
// through the CLI: its two parameters, the protocol and the body as JSON, as `golem agent invoke` takes them.
//   golem agent invoke <agent> deliver ...envelope({ wire })
import { PROTOCOL } from "../src/wire-bodies.ts"
export { PROTOCOL }
// (its three parameters: the protocol, the body, and `refuseTo`, the call's origin, "" for none: a script waits for its
// own answer, decision 569)
export const envelope = (body, p = PROTOCOL, refuseTo = "") => [String(p), JSON.stringify(JSON.stringify(body)), JSON.stringify(refuseTo)]
/** The same, as one shell word each, for test.sh (`node scripts/envelope.mjs '<body JSON>'`). */
if (import.meta.url === `file://${process.argv[1]}`) console.log(envelope(JSON.parse(process.argv[2])).join("\n"))
// (`answerOf`, an enveloped method's answer as the CLI prints it: the deploy library's, ../wire-envelope.mjs)
export { answerOf } from "../wire-envelope.mjs"
/** The same for its text form (`--format text`, `{ ok: "..." }` or `{ error: { refused: "..." } }`), as `golem agent
 *  invoke` prints it without `--format`. */
export const textAnswerOf = (text) => {
  const t = text.trim()
  const ok = /^\{ ok: ([\s\S]*) \}$/.exec(t)
  if (ok) return ok[1]
  if (/^\{ error: /.test(t)) throw new Error(`refused: ${t}`)
  return t
}
/** A value of Golem's typed JSON (`{ kind, value }`, as `answerOf` gives an enveloped method's) as plain JS: an option
 *  its value or undefined, a list (`{ elements }`) or record (`{ fields }`) an array of its values in order, a primitive its value. */
export const plainOf = (v) => {
  if (v === null || v === undefined) return undefined
  if (v.kind === undefined) return Array.isArray(v.fields) ? v.fields.map((f) => plainOf(f.body ?? f)) : Array.isArray(v.elements) ? v.elements.map(plainOf) : v
  if (v.kind === "option") return v.value?.inner === null || v.value?.inner === undefined ? undefined : plainOf(v.value.inner)
  if (v.kind === "list") return (v.value?.elements ?? v.value ?? []).map(plainOf)
  if (v.kind === "record") return (v.value?.fields ?? []).map((f) => plainOf(f.body ?? f))
  return v.value
}

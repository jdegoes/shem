// Exactly once for outside retries, read from the source (src/shem-golem.ts's `waiterCall`): the waiter's invocation
// key is derived from the outside caller's idempotency key (`outsideKey`, `OUTSIDE_KEY_BASE`), and its inbox, a
// deletable agent, is named fresh, never from that key (Invariant Q: a retry timed to the first inbox's deletion would
// call into it, G32). scripts/outside-retry.mjs checks both on a server.
// And decision 714's same key on the router and in a worker: each call whose key its caller gave is sent marked
// `keyed` (its retention), so that its actor's host's table holds it by (method, key) (ticket 118, decision 806): the
// router's call when its `Idempotency-Key` is given (`routerKey.given`), a worker's actor call, a submission, and an
// outside caller's waiter (the CLI, the REST API). scripts/same-key.mjs and scripts/outside-retry.mjs check them on a
// server.
// And ticket 141's triggers: a trigger whose key its caller gave (the router's fire and forget, its timed route, a
// worker's or an actor's `trigger`) is sent marked `keyed`, with a sink reply-to (`sinkReplyTo`), to which nothing is
// sent (`flushPlaced`). scripts/same-key.mjs checks them on a server (GSK7, GSK8).
//
//   node scripts/outside-check.mjs [--mutants]
// With --mutants, each named mutant (`key-not-derived`, `inbox-from-key`, `router-unmarked`, `worker-unmarked`,
// `submission-unmarked`, `waiter-unmarked`, `trigger-unmarked`, `timed-unmarked`, `router-trigger-unmarked`,
// `sink-delivered`) is applied to the source in memory and must be refused.
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
/** The rule's refusals of a source (none: it keeps the rule). */
const refusals = (src) => {
  const start = src.indexOf("  const waiterCall = ")
  if (start < 0) return ["no waiterCall"]
  const body = src.slice(start, src.indexOf("\n  }) as Effect.Effect<WaiterCall", start))
  const out = []
  const handle = /const handle = `ext-\$\{([^}]*)\}`/.exec(body)?.[1]
  if (handle === undefined) out.push("the waiter's inbox is not named `ext-${...}`")
  else if (handle.trim() !== "freshKey()") out.push(`the waiter's inbox is named from ${handle.trim()}, not fresh`)
  if (!/golemKey\s*=\s*yield\*\s*outsideKey/.test(body)) out.push("the outside key is not read (`outsideKey`)")
  if (!/Idempotency\.derive\(OUTSIDE_KEY_BASE,\s*golemKey/.test(body)) out.push("the invocation key is not derived from the outside key")
  if (!/key:\s*invocationKey/.test(body)) out.push("the invoke does not carry the derived key")
  // (the key's fallback counted: every way `outsideKey` gives no key says so first, `unread`, which logs it and, traced,
  // records it in the log "outside-key-unread"; none silent)
  const k0 = src.indexOf("  const outsideKey: "), k1 = src.indexOf("\n  })\n", k0)
  const keyBody = k0 < 0 ? "" : src.slice(k0, k1)
  if (keyBody === "") out.push("no outsideKey")
  else {
    if (!/name: "outside-key-unread"/.test(src.slice(src.lastIndexOf("const unread", k1), k1))) out.push("the unread key is not counted in the log outside-key-unread")
    const lines = keyBody.split("\n")
    lines.forEach((l, i) => {
      if (/return undefined\b/.test(l) && !/yield\* unread\(/.test(l) && !/yield\* unread\(/.test(lines[i - 1] ?? "")) out.push(`outsideKey gives no key without saying so: ${l.trim()}`)
    })
  }
  // (decision 714)
  if (!/replyTo: inboxReply\(inbox, me, late, undefined, undefined, undefined, routerKey\.given \? retention : undefined\), \.\.\.\(routerKey\.given \? \{ keyed: retention \} : \{\}\) \}/.test(src)) out.push("the router's call is not marked keyed when its key is given")
  if (!/argument, key: k, replyTo, \.\.\.\(keyed === true \? \{ keyed: retention \} : \{\}\) \}, DURABLE\)/.test(src)) out.push("a worker's actor call is not marked keyed when its key is given")
  if (!/key: idempotencyKey, replyTo, \.\.\.\(keyed \? \{ keyed: keptFor \} : \{\}\) \}/.test(src)) out.push("a submission is not marked keyed when its key is given")
  if (!/key: invocationKey, replyTo, \.\.\.\(golemKey !== undefined \? \{ keyed: retention \} : \{\}\) \}/.test(body)) out.push("an outside caller's waiter call is not marked keyed")
  // (ticket 141)
  if (!/key: key \?\? freshKey\(\), replyTo: keyed === true && key !== undefined \? sinkReplyTo\(retention\) : \{ kind: "void" \}, \.\.\.\(keyed === true && key !== undefined \? \{ keyed: retention \} : \{\}\) \}/.test(src)) out.push("a worker's or an actor's trigger is not marked keyed, to a sink, when its key is given")
  if (!/key: idempotencyKey, replyTo: routerKey\.given \? sinkReplyTo\(retention\) : \{ kind: "void" \}, \.\.\.\(routerKey\.given \? \{ keyed: retention \} : \{\}\) \}/.test(src)) out.push("the router's timed trigger is not marked keyed, to a sink, when its key is given")
  if (!/key: invocation\.idempotencyKey, replyTo: routerKey\.given \? sinkReplyTo\(retention\) : \{ kind: "void" \}, \.\.\.\(routerKey\.given \? \{ keyed: retention \} : \{\}\) \}/.test(src)) out.push("the router's fire and forget is not marked keyed, to a sink, when its key is given")
  if (!/if \(o\.to\.kind === "client" && isSink\(o\.to\.id\)\) return Effect\.succeed\(\[\] as Outbox\)/.test(src)) out.push("what goes to a sink is sent on")
  return out
}
const mutants = {
  "unread-silent": (s) => s.replace('if (api === undefined || me === undefined) { yield* unread("no REST API given"); return undefined }', "if (api === undefined || me === undefined) return undefined"),
  "unread-uncounted": (s) => s.replace('ShemLog.client.get({ name: "outside-key-unread" })', 'ShemLog.client.get({ name: "closing-failed" })'),
  "key-not-derived": (s) => s.replace("key: invocationKey, replyTo", "key: freshKey(), replyTo"),
  "router-unmarked": (s) => s.replace("routerKey.given ? retention : undefined), ...(routerKey.given ? { keyed: retention } : {}) }", "routerKey.given ? retention : undefined) }"),
  "worker-unmarked": (s) => s.replace("key: k, replyTo, ...(keyed === true ? { keyed: retention } : {}) }", "key: k, replyTo }"),
  "submission-unmarked": (s) => s.replace("replyTo, ...(keyed ? { keyed: keptFor } : {}) }", "replyTo }"),
  "waiter-unmarked": (s) => s.replace("replyTo, ...(golemKey !== undefined ? { keyed: retention } : {}) }", "replyTo }"),
  "trigger-unmarked": (s) => s.replace(", ...(keyed === true && key !== undefined ? { keyed: retention } : {}) }", " }"),
  "timed-unmarked": (s) => s.replace("key: idempotencyKey, replyTo: routerKey.given ? sinkReplyTo(retention) : { kind: \"void\" }, ...(routerKey.given ? { keyed: retention } : {}) }", "key: idempotencyKey, replyTo: routerKey.given ? sinkReplyTo(retention) : { kind: \"void\" } }"),
  "router-trigger-unmarked": (s) => s.replace("key: invocation.idempotencyKey, replyTo: routerKey.given ? sinkReplyTo(retention) : { kind: \"void\" }, ...(routerKey.given ? { keyed: retention } : {}) }", "key: invocation.idempotencyKey, replyTo: routerKey.given ? sinkReplyTo(retention) : { kind: \"void\" } }"),
  "sink-delivered": (s) => s.replace("if (o.to.kind === \"client\" && isSink(o.to.id)) return Effect.succeed([] as Outbox)", ""),
  "inbox-from-key": (s) => s.replace("const handle = `ext-${freshKey()}`", "const handle = `ext-${Idempotency.derive(OUTSIDE_KEY_BASE, process.env.GOLEM_AGENT_ID ?? \"\")}`")
}
let failed = false
const got = refusals(source)
if (got.length === 0) console.log("ok - outside-keys")
else { failed = true; console.log(`not ok - outside-keys: ${got.join("; ")}`) }
if (process.argv.includes("--mutants")) for (const [name, f] of Object.entries(mutants)) {
  const m = f(source)
  if (m === source) { failed = true; console.log(`not ok - outside-keys mutant ${name}: it no longer applies`); continue }
  const r = refusals(m)
  if (r.length > 0) console.log(`ok - outside-keys mutant ${name}: ${r[0]}`)
  else { failed = true; console.log(`not ok - outside-keys mutant ${name}: not caught`) }
}
process.exit(failed ? 1 : 0)

/**
 * The Cluster provider's plain read of whether a message is unprocessed and due (`anyUnprocessed`, made before Effect
 * Cluster's message read, which is a write transaction) against Effect Cluster's own read (effect 4.1.2
 * `cluster/SqlMessageStorage.ts`, `getUnprocessedMessagesForDialect`'s SQLite query, lines 495 to 524, run as Effect
 * Cluster runs it: `makeEncodedStorage`'s `unprocessedMessages`), over every class of table state, bounded:
 *
 * - each message is processed or not; read never, more than ten minutes ago (stale) or just now (fresh); on a shard
 *   asked for or not; with no reply, a reply with its exit, an unacknowledged chunk or an acknowledged one; and
 *   delivered at no time, in the past, exactly now or in the future: 192 classes;
 * - every state of one message, of none, and of two (each class beside eight others, and beside itself, half of them
 *   sharing a request, so one's reply holds the other back), and some of three;
 * - PR1 the plain read finds a message exactly when Effect Cluster's read finds one, in every state;
 * - PR2 the storage made with it (`preReading`) answers exactly what Effect Cluster's read answers, in every state;
 * - coverage: every class, both answers, and every condition alone deciding an answer, each seen.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { Context, Effect, Exit, Layer } from "effect"
import { SqlMessageStorage } from "effect/cluster"
import * as SqlClient from "effect/sql/SqlClient"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-pre-read-"))
const file = join(dir, "pre-read.db")
const SHARDS: [string, ...Array<string>] = ["default:1", "default:2"]

const processed = [0, 1] as const
const lastRead = ["never", "stale", "fresh"] as const
const shard = ["in", "out"] as const
const reply = ["none", "exit", "chunk", "acked"] as const
const deliver = ["never", "past", "now", "future"] as const
type Class = { processed: number; lastRead: typeof lastRead[number]; shard: typeof shard[number]; reply: typeof reply[number]; deliver: typeof deliver[number] }
const classes: Array<Class> = []
for (const p of processed) for (const l of lastRead) for (const s of shard) for (const r of reply) for (const d of deliver) classes.push({ processed: p, lastRead: l, shard: s, reply: r, deliver: d })
assert.equal(classes.length, 192)
const name = (c: Class) => `${c.processed ? "processed" : "unprocessed"}/${c.lastRead}/${c.shard}/${c.reply}/${c.deliver}`
/** Whether a message of class `c` is unprocessed and due, alone (the model: every condition of the query). */
const due = (c: Class) => c.processed === 0 && c.lastRead !== "fresh" && c.shard === "in" && (c.reply === "none" || c.reply === "acked") && c.deliver !== "future"

type State = { messages: Array<Class>; shared: boolean }
const states: Array<State> = [{ messages: [], shared: false }]
for (const c of classes) states.push({ messages: [c], shared: false })
for (let i = 0; i < classes.length; i++) {
  for (let j = 0; j < 8; j++) states.push({ messages: [classes[i]!, classes[(i * 37 + j * 53 + 1) % classes.length]!], shared: j % 2 === 0 })
  states.push({ messages: [classes[i]!, classes[i]!], shared: i % 2 === 0 })
}
for (let i = 0; i < 64; i++) states.push({ messages: [classes[(i * 7) % 192]!, classes[(i * 61 + 5) % 192]!, classes[(i * 101 + 11) % 192]!], shared: i % 3 === 0 })

const program = Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(Layer.provideMerge(SqlMessageStorage.layerMigrations({}), ShemCluster.sqliteClient(file)), yield* Effect.scope)
  const sql = Context.get(ctx, SqlClient.SqlClient)
  const encoded = yield* Effect.provide(SqlMessageStorage.makeEncodedStorage(), Layer.merge(Layer.succeedContext(ctx), NodeCrypto.layerDigest))
  const pre = ShemCluster.preReadForTesting.preReading(encoded, sql)
  const db = new DatabaseSync(file)
  db.exec("pragma busy_timeout = 5000")
  const now = Date.now()
  const put = (st: State) => {
    db.exec("delete from cluster_messages; delete from cluster_replies")
    st.messages.forEach((c, i) => {
      const id = i + 1
      const request = st.shared ? 1 : id
      db.prepare("insert into cluster_messages (id, message_id, shard_id, entity_type, entity_id, kind, tag, payload, headers, processed, request_id, last_read, deliver_at) values (?, ?, ?, 'T', 'e', 0, 't', '{}', '{}', ?, ?, " +
        (c.lastRead === "never" ? "NULL" : c.lastRead === "stale" ? "DATETIME('now', '-11 minute')" : "CURRENT_TIMESTAMP") + ", ?)")
        .run(id, `m${id}`, c.shard === "in" ? SHARDS[i % 2]! : "default:3", c.processed, request, c.deliver === "never" ? null : c.deliver === "past" ? now - 1000 : c.deliver === "now" ? now : now + 60_000)
      // (a shared request keeps one reply of each kind: a second would break the table's uniqueness)
      if (c.reply !== "none") db.prepare("insert or ignore into cluster_replies (id, kind, request_id, payload, sequence, acked) values (?, ?, ?, '{}', ?, ?)")
        .run(1000 + id, c.reply === "exit" ? 0 : null, request, c.reply === "exit" ? null : id, c.reply === "acked" ? 1 : 0)
    })
  }
  const ids = (rows: ReadonlyArray<{ readonly envelope: unknown }>) => rows.map((r) => JSON.stringify(r)).join(",")
  let both = 0, neither = 0, mismatched: Array<string> = [], differ: Array<string> = []
  const decisive = new Set<string>()
  const seen = new Set<string>()
  for (const st of states) {
    const label = `${st.shared ? "shared " : ""}[${st.messages.map(name).join(" + ")}]`
    for (const c of st.messages) seen.add(name(c))
    put(st)
    const found = yield* ShemCluster.preReadForTesting.anyUnprocessed(sql, SHARDS, now)
    const theirs = yield* encoded.unprocessedMessages(SHARDS, now)
    if (found !== (theirs.length > 0)) mismatched.push(`${label}: the plain read ${found ? "found" : "missed"}, Effect Cluster's read ${theirs.length}`)
    if (found) both++; else neither++
    // (a message alone decides by every condition: the model's answer, the control on the generated classes)
    if (st.messages.length === 1) {
      assert.equal(theirs.length > 0, due(st.messages[0]!), `the control: Effect Cluster's read of ${label} answered ${theirs.length}, the model ${due(st.messages[0]!)}`)
      const c = st.messages[0]!
      const base: Class = { processed: 0, lastRead: "never", shard: "in", reply: "none", deliver: "never" }
      const off = (Object.keys(base) as Array<keyof Class>).filter((k) => c[k] !== base[k])
      if (off.length === 1 && !due(c)) decisive.add(`${off[0]}=${c[off[0]!]}`)
    }
    put(st)
    const ours = yield* pre.unprocessedMessages(SHARDS, now)
    if (ids(ours) !== ids(theirs)) differ.push(`${label}: ours [${ids(ours)}], Effect Cluster's [${ids(theirs)}]`)
  }
  db.close()
  // coverage
  assert.equal(seen.size, 192, `only ${seen.size} of 192 classes generated`)
  assert.ok(both >= 100 && neither >= 100, `the control: ${both} states found, ${neither} not`)
  for (const k of ["processed=1", "lastRead=fresh", "shard=out", "reply=exit", "reply=chunk", "deliver=future"]) assert.ok(decisive.has(k), `the control: no state where ${k} alone held the message back`)
  return { states: states.length, both, neither, mismatched, differ }
})

const exit = await Effect.runPromise(Effect.exit(Effect.scoped(program)))
let failed = false
if (Exit.isFailure(exit)) { console.log(`not ok - PR1 the plain read finds a message exactly when Effect Cluster's read does\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`); process.exit(1) }
const r = exit.value
if (r.mismatched.length === 0) console.log(`ok - PR1 the plain read finds a message exactly when Effect Cluster's read does, in every class of table state (${r.states} states: ${r.both} found, ${r.neither} not)`)
else { failed = true; console.log(`not ok - PR1 the plain read finds a message exactly when Effect Cluster's read does\n  ${r.mismatched.length} state(s): ${r.mismatched.slice(0, 5).join("\n  ")}`) }
if (r.differ.length === 0) console.log(`ok - PR2 the storage made with the plain read answers what Effect Cluster's read answers, in every class of table state (${r.states} states)`)
else { failed = true; console.log(`not ok - PR2 the storage made with the plain read answers what Effect Cluster's read answers\n  ${r.differ.length} state(s): ${r.differ.slice(0, 5).join("\n  ")}`) }
process.exit(failed ? 1 : 0)

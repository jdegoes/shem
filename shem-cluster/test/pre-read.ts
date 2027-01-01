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
 * - coverage: every class, both answers, and every condition alone deciding an answer, each seen;
 * - PR3 no disk bounds it: the tables are in memory, written and read through the client's one connection;
 * - PR4 on a file, as the provider runs it (WAL, synced commits), both reads see rows another connection committed, as
 *   another process's would be, and agree: 21 states only, each written in one transaction (about three syncs a
 *   state). It says each step it has made, each a commit or a read (`# PR4 ...`, with its time), so its silence is one
 *   commit's stall, never the length of its 21 states on a slow disk (ticket 167: it printed nothing until its end,
 *   some 80 commits, and a suite on a contended disk, its commits 214 to 353 ms, heard its silence as a hang past the
 *   file's 3 s deadline).
 *
 * (Ticket 150: on a file, each state cost about five synced commits of the test's own writes, and the provider's file
 * syncs with `fullfsync`, decision 479; some 10,000 syncs, 15 s alone, ran past the runner's 204 s silence deadline
 * while the suite's other files loaded the disk, and the file printed nothing until its end. What it checks, the
 * answers of two queries over the same rows, depends on no disk: so the classes run in memory, and it says how far it
 * has got every 250 states, so its silence is a stall's, not its length. What the file added, both reads on a WAL file
 * seeing another connection's commits, PR4 keeps, on a few states. The file store itself, its WAL, syncs, lock and
 * turn, is checked by sqlite-one-writer, synchronous, lock-ops, lock-turn, store-busy and group-commit.)
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { Context, Effect, Exit, Layer } from "effect"
import { SqlMessageStorage } from "effect/cluster"
import * as SqlClient from "effect/sql/SqlClient"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

/** The tables' database: in memory (`PR3`). */
const file = ":memory:"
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
  // (PR3: the database the client's connection holds is in memory, no file under it)
  const where = yield* sql.unsafe<{ readonly name: string; readonly file: string }>("pragma database_list")
  const main = where.find((d) => d.name === "main")
  const onDisk = main === undefined || main.file !== "" ? `on ${main?.file ?? "no database"}` : undefined
  const now = Date.now()
  // (each state's rows written in one transaction of the client's own connection, as one write)
  const put = (st: State) => sql.withTransaction(Effect.gen(function* () {
    yield* sql.unsafe("delete from cluster_messages")
    yield* sql.unsafe("delete from cluster_replies")
    for (const [i, c] of st.messages.entries()) {
      const id = i + 1
      const request = st.shared ? 1 : id
      yield* sql.unsafe("insert into cluster_messages (id, message_id, shard_id, entity_type, entity_id, kind, tag, payload, headers, processed, request_id, last_read, deliver_at) values (?, ?, ?, 'T', 'e', 0, 't', '{}', '{}', ?, ?, " +
        (c.lastRead === "never" ? "NULL" : c.lastRead === "stale" ? "DATETIME('now', '-11 minute')" : "CURRENT_TIMESTAMP") + ", ?)",
        [id, `m${id}`, c.shard === "in" ? SHARDS[i % 2]! : "default:3", c.processed, request, c.deliver === "never" ? null : c.deliver === "past" ? now - 1000 : c.deliver === "now" ? now : now + 60_000])
      // (a shared request keeps one reply of each kind: a second would break the table's uniqueness)
      if (c.reply !== "none") yield* sql.unsafe("insert or ignore into cluster_replies (id, kind, request_id, payload, sequence, acked) values (?, ?, ?, '{}', ?, ?)",
        [1000 + id, c.reply === "exit" ? 0 : null, request, c.reply === "exit" ? null : id, c.reply === "acked" ? 1 : 0])
    }
  }))
  const ids = (rows: ReadonlyArray<{ readonly envelope: unknown }>) => rows.map((r) => JSON.stringify(r)).join(",")
  let both = 0, neither = 0, mismatched: Array<string> = [], differ: Array<string> = []
  const decisive = new Set<string>()
  const seen = new Set<string>()
  for (const [n, st] of states.entries()) {
    // (how far it has got, every 250 states: its runner's silence deadline then measures a stall, not its length)
    if (n > 0 && n % 250 === 0) console.log(`# ${n} of ${states.length} states`)
    const label = `${st.shared ? "shared " : ""}[${st.messages.map(name).join(" + ")}]`
    for (const c of st.messages) seen.add(name(c))
    yield* put(st)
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
    yield* put(st)
    const ours = yield* pre.unprocessedMessages(SHARDS, now)
    if (ids(ours) !== ids(theirs)) differ.push(`${label}: ours [${ids(ours)}], Effect Cluster's [${ids(theirs)}]`)
  }
  // coverage
  assert.equal(seen.size, 192, `only ${seen.size} of 192 classes generated`)
  assert.ok(both >= 100 && neither >= 100, `the control: ${both} states found, ${neither} not`)
  for (const k of ["processed=1", "lastRead=fresh", "shard=out", "reply=exit", "reply=chunk", "deliver=future"]) assert.ok(decisive.has(k), `the control: no state where ${k} alone held the message back`)
  return { states: states.length, both, neither, mismatched, differ, onDisk }
})

/**
 * PR4's states: none, every twelfth class alone (found and not), and four pairs sharing a request: 21, each one
 * transaction of a second connection to the file, then both reads through the provider's client.
 */
const fileStates: Array<State> = [states[0]!, ...classes.filter((_, i) => i % 12 === 0).map((c) => ({ messages: [c], shared: false })),
  ...[0, 13, 26, 39].map((i) => ({ messages: [classes[i]!, classes[(i * 37 + 1) % 192]!], shared: true }))]
const onFile = Effect.gen(function* () {
  const path = join(tempDir(join(tmpdir(), "shem-cluster-pre-read-")), "pre-read.db")
  // (each step said as it is made, with its time: a silence is one step's stall)
  let last = performance.now()
  const times: Array<number> = []
  const said = (what: string) => Effect.sync(() => {
    const now = performance.now(), ms = Math.round(now - last)
    last = now
    times.push(ms)
    console.log(`# PR4 ${what} (${ms} ms)`)
  })
  const ctx = yield* Layer.buildWithScope(Layer.provideMerge(SqlMessageStorage.layerMigrations({}), ShemCluster.sqliteClient(path)), yield* Effect.scope)
  yield* said("the file opened and migrated")
  const sql = Context.get(ctx, SqlClient.SqlClient)
  const encoded = yield* Effect.provide(SqlMessageStorage.makeEncodedStorage(), Layer.merge(Layer.succeedContext(ctx), NodeCrypto.layerDigest))
  const pre = ShemCluster.preReadForTesting.preReading(encoded, sql)
  const mode = (yield* sql.unsafe<{ readonly journal_mode: string }>("pragma journal_mode"))[0]?.journal_mode
  const db = ShemCluster.writerForTesting(path)
  yield* said("the second connection opened")
  const now = Date.now()
  // (each state one transaction of the second connection: its rows committed together, as another process commits,
  // begun once the file's lock is free, as the store's own writers wait for it, `whenFreeForTesting`)
  const put = (st: State) => Effect.promise(() => ShemCluster.transactionWhenFreeForTesting(db, () => {
    db.exec("delete from cluster_messages; delete from cluster_replies")
    st.messages.forEach((c, i) => {
      const id = i + 1
      const request = st.shared ? 1 : id
      db.prepare("insert into cluster_messages (id, message_id, shard_id, entity_type, entity_id, kind, tag, payload, headers, processed, request_id, last_read, deliver_at) values (?, ?, ?, 'T', 'e', 0, 't', '{}', '{}', ?, ?, " +
        (c.lastRead === "never" ? "NULL" : c.lastRead === "stale" ? "DATETIME('now', '-11 minute')" : "CURRENT_TIMESTAMP") + ", ?)")
        .run(id, `m${id}`, c.shard === "in" ? SHARDS[i % 2]! : "default:3", c.processed, request, c.deliver === "never" ? null : c.deliver === "past" ? now - 1000 : c.deliver === "now" ? now : now + 60_000)
      if (c.reply !== "none") db.prepare("insert or ignore into cluster_replies (id, kind, request_id, payload, sequence, acked) values (?, ?, ?, '{}', ?, ?)")
        .run(1000 + id, c.reply === "exit" ? 0 : null, request, c.reply === "exit" ? null : id, c.reply === "acked" ? 1 : 0)
    })
  }))
  const ids = (rows: ReadonlyArray<{ readonly envelope: unknown }>) => rows.map((r) => JSON.stringify(r)).join(",")
  let found = 0, missed = 0
  const wrong: Array<string> = []
  for (const [k, st] of fileStates.entries()) {
    const label = `${st.shared ? "shared " : ""}[${st.messages.map(name).join(" + ")}]`
    const at = `state ${k + 1} of ${fileStates.length}`
    yield* put(st)
    yield* said(`${at}: written`)
    const any = yield* ShemCluster.preReadForTesting.anyUnprocessed(sql, SHARDS, now)
    yield* said(`${at}: the plain read`)
    const theirs = yield* encoded.unprocessedMessages(SHARDS, now)
    yield* said(`${at}: Effect Cluster's read`)
    if (any !== (theirs.length > 0)) wrong.push(`${label}: the plain read ${any ? "found" : "missed"}, Effect Cluster's read ${theirs.length}`)
    if (any) found++; else missed++
    yield* put(st)
    yield* said(`${at}: written again`)
    const ours = yield* pre.unprocessedMessages(SHARDS, now)
    yield* said(`${at}: the storage's read`)
    if (ids(ours) !== ids(theirs)) wrong.push(`${label}: ours [${ids(ours)}], Effect Cluster's [${ids(theirs)}]`)
  }
  db.close()
  // (what its steps cost: the commit rate it ran at)
  const sorted = [...times].sort((a, b) => a - b)
  console.log(`# PR4 ${times.length} steps: median ${sorted[Math.floor(sorted.length / 2)]} ms, longest ${sorted[sorted.length - 1]} ms`)
  // coverage
  assert.ok(found > 0 && missed > 0, `the control: on the file, ${found} states found, ${missed} not`)
  return { states: fileStates.length, found, missed, wrong, mode }
})

const exit = await Effect.runPromise(Effect.exit(Effect.scoped(program)))
let failed = false
if (Exit.isFailure(exit)) { console.log(`not ok - PR1 the plain read finds a message exactly when Effect Cluster's read does\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`); process.exit(1) }
const r = exit.value
if (r.mismatched.length === 0) console.log(`ok - PR1 the plain read finds a message exactly when Effect Cluster's read does, in every class of table state (${r.states} states: ${r.both} found, ${r.neither} not)`)
else { failed = true; console.log(`not ok - PR1 the plain read finds a message exactly when Effect Cluster's read does\n  ${r.mismatched.length} state(s): ${r.mismatched.slice(0, 5).join("\n  ")}`) }
if (r.differ.length === 0) console.log(`ok - PR2 the storage made with the plain read answers what Effect Cluster's read answers, in every class of table state (${r.states} states)`)
else { failed = true; console.log(`not ok - PR2 the storage made with the plain read answers what Effect Cluster's read answers\n  ${r.differ.length} state(s): ${r.differ.slice(0, 5).join("\n  ")}`) }
if (r.onDisk === undefined) console.log("ok - PR3 no disk bounds the comparison: its tables are in memory, behind the client's one connection")
else { failed = true; console.log(`not ok - PR3 no disk bounds the comparison\n  its tables are on disk (${r.onDisk}): each state's writes wait on the disk's syncs`) }
const fx = await Effect.runPromise(Effect.exit(Effect.scoped(onFile)))
const pr4 = "PR4 on a file, both reads see another connection's commits and agree"
if (Exit.isFailure(fx)) { failed = true; console.log(`not ok - ${pr4}\n  ${String(fx.cause).split("\n").slice(0, 12).join("\n  ")}`) }
else if (fx.value.mode !== "wal") { failed = true; console.log(`not ok - ${pr4}\n  the file is not as the provider runs it: journal mode ${fx.value.mode}`) }
else if (fx.value.wrong.length === 0) console.log(`ok - ${pr4} (${fx.value.states} states: ${fx.value.found} found, ${fx.value.missed} not)`)
else { failed = true; console.log(`not ok - ${pr4}\n  ${fx.value.wrong.length} state(s): ${fx.value.wrong.slice(0, 5).join("\n  ")}`) }
process.exit(failed ? 1 : 0)

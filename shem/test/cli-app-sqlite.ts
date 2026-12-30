// An application module for the `shem` command on SQLite (test/cli.ts kills a call of it and retries): its store at
// `$SHEM_CLI_DB`, and a function that charges a card once per idempotency key, its ledger in `$SHEM_CLI_DB.ledger`.
// A charge is kept first, then the card network is slow (two seconds): a call cut off then, retried with the same
// key, finds the charge kept and answers it, so the card is charged once.
import { Effect, Layer, Schema } from "effect"
import { Fn, Idempotency, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import { ledgerOf } from "./ledger.js"

const db = process.env.SHEM_CLI_DB ?? "shem-cli.db"
// (its table made as its Layer starts, each statement tried again in a pause while a read holds the file: made as the
// module loaded, a read then failed the load, ticket 323)
const ledger = ledgerOf(`${db}.ledger`, "CREATE TABLE IF NOT EXISTS charges (key TEXT PRIMARY KEY, cents INTEGER NOT NULL, n INTEGER NOT NULL)")

export const Charge = Fn.define("charge", { argument: { cents: Schema.Number }, result: Schema.String })
const charge = Fn.implement(Charge)(({ cents }) => Effect.gen(function* () {
  const key = (yield* Effect.service(Idempotency.IdempotencyKey)) ?? "none"
  const kept = yield* ledger.retried((l) => l.prepare("SELECT n FROM charges WHERE key = ?").get(key) as { n: number } | undefined)
  if (kept !== undefined) return `charge-${kept.n}`
  const n = (yield* ledger.retried((l) => l.prepare("SELECT COUNT(*) AS c FROM charges").get() as { c: number })).c + 1
  yield* ledger.retried((l) => l.prepare("INSERT INTO charges (key, cents, n) VALUES (?, ?, ?)").run(key, cents, n))
  yield* Effect.sleep("2 seconds")
  return `charge-${n}`
}))
export default Cli.app([Charge], charge.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db)),
  Layer.provideMerge(Layer.effectDiscard(ledger.made))))

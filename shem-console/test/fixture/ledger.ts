// Ticket 461: a ledger's methods as `GET /ledger?methods` serves them (JSON Schema 2020-12, as Effect writes them),
// for the unit world's Invoke plays on both hosts.
import { Schema } from "effect"
import type { MethodList } from "../../src/core/domain.ts"

const json = (s: Schema.Top) => (Schema.toJsonSchemaDocument(Schema.toCodecJson(s as never) as never) as { schema: Schema.Json }).schema

export const LEDGER: MethodList = {
  actor: "ledger",
  methods: [
    { name: "close", result: json(Schema.Boolean) },
    { name: "post", argument: json(Schema.Struct({ amount: Schema.Int, kind: Schema.Literals(["credit", "debit"]) })), result: json(Schema.Number) }
  ]
}

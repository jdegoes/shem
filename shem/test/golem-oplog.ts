// Golem oplog entries' inputs as a Golem server records them (captured from `golem agent oplog --format json` on
// Golem 1.6.5, ticket 32's full run 2), for the tests of core's oplog reader (test/cli-history.ts, test/cli-events.ts):
// a method's input is shem-golem's envelope `{ p, body, refuseTo }` (decision 566), its body JSON.

/** A method's typed input: the envelope, at protocol `p` (5, the one the reader knows, by default). */
export const enveloped = (body: Record<string, unknown>, p = 5) => ({ kind: "record", value: { fields: [{ kind: "f64", value: p }, { kind: "string", value: JSON.stringify(body) }, { kind: "string", value: "" }] } })
/** A `deliver`'s `functionInput`: its wire in the body's `wire`. */
export const deliverInput = (wire: unknown, p = 5) => ({ graph: { root: 0, defs: [] }, value: enveloped({ wire: JSON.stringify(wire) }, p) })
/** A host RPC call's request (`golem::rpc::wasm-rpc::invoke`): the target agent (its component and name), an
 *  idempotency key, the method, and its parameters, the envelope's, in order. */
export const rpcRequest = (to: string, method: string, body: Record<string, unknown>, p = 5) => ({ graph: {}, value: { kind: "record", value: { fields: [
  { kind: "record", value: { fields: [{ kind: "record", value: { fields: [{ kind: "uuid", value: "01a28b14-f8fe-7720-9be4-0ce04fb50799" }] } }, { kind: "string", value: to }] } },
  { kind: "record", value: { fields: [{ kind: "string", value: "e7787650-5702-5e86-94a2-9d61ddf15aad" }] } },
  { kind: "string", value: method },
  { kind: "variant", value: { case: 13, payload: { kind: "record", value: { fields: [{ kind: "list", value: { elements: [
    { kind: "variant", value: { case: 10, payload: { kind: "f64", value: p } } },
    { kind: "variant", value: { case: 12, payload: { kind: "string", value: JSON.stringify(body) } } },
    { kind: "variant", value: { case: 12, payload: { kind: "string", value: "" } } }] } }] } } } }] } } })
/** An end handed to a caller's inbox (`finish`, its `value` the wire), as a host RPC call's request. */
export const finishRequest = (inbox: string, wire: unknown, p = 5) => rpcRequest(inbox, "finish", { value: JSON.stringify(wire), holder: "{}" }, p)

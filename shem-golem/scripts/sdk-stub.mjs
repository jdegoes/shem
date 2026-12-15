// Stands in for the Golem SDK when app modules are loaded outside Golem
// (card generation): every access and call returns the stub itself.
const stub = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "stub" : stub), apply: () => stub })
export const Retry = stub, Quota = stub, Agents = stub, Snapshot = stub, WitTypes = stub, Reflection = stub
export const defineAgent = stub, method = stub, Http = stub, HttpRouter = stub, Principal = stub, Oplog = stub

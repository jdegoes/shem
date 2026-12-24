// Stands in for the Golem SDK when app modules are loaded outside Golem
// (card generation, names-check): every access and call returns the stub itself, but `method`, which also keeps
// each method's spec it is given, so that names-check can read every agent method's input (`methodSpecs`).
const stub = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "stub" : stub), apply: () => stub })
export const methodSpecs = []
export const method = (spec) => { methodSpecs.push(spec); return stub }
export const Retry = stub, Quota = stub, Agents = stub, Snapshot = stub, WitTypes = stub, Reflection = stub
export const defineAgent = stub, Http = stub, HttpRouter = stub, Principal = stub, Oplog = stub
// (a config service is a class the provider extends, decision 670's `ShemDeployConfig`)
export const defineConfig = () => class {}

/** The platform under the driver: Golem Cloud, Effect Cluster, Cloudflare (separate
 *  packages), or `memory` (this process). It hosts local implementations,
 *  routes definitions implemented elsewhere, and offers the ambient
 *  (untyped) environment. */
export { ShemProvider, memory, persistent, Store, memoryStore, sqliteStore, host, remote, publish, ambient, events, Unavailable } from "./internal/launch.js"
export type { Provider, ProviderEvent } from "./internal/launch.js"
export type { Registry, FunctionEntry, ActorEntry, MethodEntry, DynamicError, Json } from "./internal/registry.js"

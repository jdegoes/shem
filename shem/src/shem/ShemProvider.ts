/** The platform under the driver: Golem Cloud, Effect Cluster, Cloudflare (separate
 *  packages), or `memory` (this process). It hosts local implementations,
 *  routes definitions implemented elsewhere, and offers the registry
 *  (an untyped view of what it offers). */
export { ShemProvider, memory, persistent, Store, memoryStore, sqliteStore, host, remote, register, registry, events, Unavailable, ReceiptRetention, MaxReceiptRetention, RefusedTurnWait, IdleTime, MidCallBound, CallTableBounds } from "./internal/launch.js"
export type { Provider, ProviderEvent } from "./internal/launch.js"
export type { Registry, FunctionEntry, ActorEntry, MethodEntry, DynamicError, Json } from "./internal/registry.js"

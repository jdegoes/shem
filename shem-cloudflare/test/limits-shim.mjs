// A Durable Object storage shim that enforces Cloudflare's documented storage limits, which Miniflare does not
// (decision 277): imported by a test Worker's source (bundled with it) or by a test itself. Extracted from
// test/adversarial94.mjs, which imports it, so every suite can run under the same limits (test/limits-register.mjs
// puts any test Worker built from `src/shem-cloudflare.ts` under it).
//
// The limits (https://developers.cloudflare.com/durable-objects/api/storage-api/ and
// https://developers.cloudflare.com/durable-objects/platform/limits/, read 2026-12-04):
// - both backends: the asynchronous KV API's `put(entries)`, `get(keys)` and `delete(keys)` each take "up to 128" keys
//   at a time;
// - KV-backed objects (`kv`): a key is at most 2 KiB (2048 bytes); a value at most 128 KiB (131072 bytes) serialized
//   ("if the serialized value exceeds the 128 KiB (131072 bytes) value-size limit, put() throws a RangeError");
// - SQLite-backed objects (`sqlite`): "Key and value combined cannot exceed 8 MB" (measured here as the key's UTF-8
//   bytes plus the value's serialized size, against 8,000,000 bytes); no separate key limit is stated.
// A transaction's storage is held to the same limits.

// What V8's serializer (the structured clone a Durable Object's storage writes) takes for a JSON-like value, in bytes:
// checked against Node's own `v8.serialize` in test/adversarial94.mjs
const varint = (n) => { let b = 1; while (n >= 128) { n = Math.floor(n / 128); b++ } return b }
const strBytes = (x) => { let wide = false; for (let i = 0; i < x.length; i++) if (x.charCodeAt(i) > 255) { wide = true; break } const n = wide ? 2 * x.length : x.length; return 1 + varint(n) + n }
const sizeOf = (v) => {
  if (v === null || v === undefined || typeof v === "boolean") return 1
  if (typeof v === "number") return Number.isInteger(v) && v >= -(2 ** 30) && v < 2 ** 30 ? 1 + varint(v >= 0 ? 2 * v : -2 * v - 1) : 9
  if (typeof v === "string") return strBytes(v)
  if (Array.isArray(v)) return 1 + varint(v.length) + v.reduce((a, x) => a + sizeOf(x), 0) + 1 + varint(0) + varint(v.length)
  const ks = Object.keys(v)
  return 1 + ks.reduce((a, k) => a + strBytes(k) + sizeOf(v[k]), 0) + 1 + varint(ks.length)
}
export const serializedSize = (v) => 2 + sizeOf(v)

export const LIMIT = 128, KEY_BYTES = 2048, VALUE_BYTES = 131072, SQLITE_ENTRY_BYTES = 8_000_000
/** The limits of each backend. */
export const VARIANTS = {
  kv: { keysPerCall: LIMIT, keyBytes: KEY_BYTES, valueBytes: VALUE_BYTES },
  sqlite: { keysPerCall: LIMIT, entryBytes: SQLITE_ENTRY_BYTES }
}
const utf8 = (s) => new TextEncoder().encode(s).length
/** What each limit refused, by kind (for a suite's statistics). */
export const refusals = { keys: 0, keyBytes: 0, valueBytes: 0, entryBytes: 0 }

/** A storage (or a transaction's) held to a backend's limits: a call over one throws a RangeError, as the platform's does. */
export const limitedStorage = (storage, variant = "kv") => {
  const refuse = (what, n) => { refusals.keys++; throw new RangeError(`${what} of ${n} keys: Cloudflare's storage takes up to ${LIMIT} at a time`) }
  const s = new Proxy(storage, { get: (t, k) => {
    const v = Reflect.get(t, k, t)
    if (typeof v !== "function") return v
    if (k === "put") return (a, ...r) => {
      const keys = typeof a === "string" ? [a] : Object.keys(a)
      if (typeof a === "object" && a !== null && keys.length > LIMIT) refuse("put", keys.length)
      const values = typeof a === "string" ? [r[0]] : Object.values(a)
      if (variant === "kv") {
        // (and a key of a KV-backed object is at most 2 KiB, https://developers.cloudflare.com/durable-objects/platform/limits/)
        const long = keys.find((x) => utf8(x) > KEY_BYTES)
        if (long !== undefined) { refusals.keyBytes++; throw new RangeError(`a key of ${utf8(long)} bytes: a KV-backed object's keys are at most ${KEY_BYTES}`) }
        // (and a value of a KV-backed object serializes to at most 128 KiB, https://developers.cloudflare.com/durable-objects/api/storage-api/)
        const big = values.find((x) => serializedSize(x) > VALUE_BYTES)
        if (big !== undefined) { refusals.valueBytes++; throw new RangeError(`a value of ${serializedSize(big)} bytes serialized: a KV-backed object's values are at most ${VALUE_BYTES}`) }
      } else {
        const i = keys.findIndex((x, j) => utf8(x) + serializedSize(values[j]) > SQLITE_ENTRY_BYTES)
        if (i >= 0) { refusals.entryBytes++; throw new RangeError(`a key and value of ${utf8(keys[i]) + serializedSize(values[i])} bytes: a SQLite-backed object's are at most ${SQLITE_ENTRY_BYTES} combined`) }
      }
      return v.call(t, a, ...r)
    }
    if (k === "delete" || k === "get") return (a, ...r) => { if (Array.isArray(a) && a.length > LIMIT) refuse(k, a.length); return v.call(t, a, ...r) }
    if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(limitedStorage(txn, variant)), ...r)
    return v.bind(t)
  } })
  return s
}
/** A Durable Object's state whose `storage` is held to a backend's limits. */
export const limited = (state, variant = "kv") => {
  const s = limitedStorage(state.storage, variant)
  return new Proxy(state, { get: (t, k) => k === "storage" ? s : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) })
}

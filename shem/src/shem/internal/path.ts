/**
 * An actor key as a URL path segment. Keys are JSON (`upsert:{...}`), and some
 * gateways refuse a decoded path holding `/`, `\` or a control character
 * (Golem's: "unsafe-path"), whatever its percent-encoding: such a key, or one
 * starting with `~`, travels as `~` and its UTF-8 in base64url. Every router
 * reads both forms (`keyOfSegment` after percent-decoding).
 */
const UNSAFE = /[/\\\u0000-\u001f\u007f]|^~/
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
const toBase64Url = (bytes: Uint8Array): string => {
  let out = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!
    if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63]!
    if (i + 2 < bytes.length) out += ALPHABET[n & 63]!
  }
  return out
}
const fromBase64Url = (s: string): Uint8Array => {
  const out: number[] = []
  let acc = 0, bits = 0
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch)
    if (v < 0) throw new Error("not base64url")
    acc = (acc << 6) | v; bits += 6
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255) }
  }
  return Uint8Array.from(out)
}
/** The path segment (percent-encoded) for a key. */
export const keySegment = (key: string): string =>
  UNSAFE.test(key) ? `~${toBase64Url(new TextEncoder().encode(key))}` : encodeURIComponent(key)
/** The key a (percent-decoded) path segment carries; throws if a `~` form does not decode. */
export const keyOfSegment = (segment: string): string =>
  segment.startsWith("~") ? new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(segment.slice(1))) : segment
/** The definition a local JSON Schema `$ref` names (`#/$defs/app~1User` names `app/User`): the pointer's
 *  last token, unescaped (`~1` is `/`, `~0` is `~`), as Effect writes refs to identifiers. */
export const refName = (ref: string): string => {
  const m = /^#\/(?:\$defs|definitions)\/(.*)$/.exec(ref)
  const token = m ? m[1]! : ref.split("/").pop()!
  // (a URI fragment: percent-decoded first, then the pointer's escapes, as RFC 6901 orders them)
  let raw = token
  try { raw = decodeURIComponent(token) } catch { /* not percent-encoded: as is */ }
  return raw.replace(/~1/g, "/").replace(/~0/g, "~")
}

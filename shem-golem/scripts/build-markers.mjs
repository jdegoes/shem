// A built app directory's build, made current for a clone of it at another path (scripts/parallel.mjs builds each app
// once and clones it per server).
//
// Golem's CLI (1.6.4) skips a build step when golem-temp/task-results/ holds a marker for it and its targets are newer
// than its sources. A marker names the step by absolute paths (the app's directory, its sources, its targets): a clone
// at another path, its golem-temp/ copied with its times, found no marker of its own and built every step again (tsc,
// rollup and the QuickJS steps of each component, about 20 s of CPU a server; seen in the first parallel run). Each
// marker is a JSON file whose `id` and `hashInput` hold those paths; its file name is a BLAKE3 hash of its `id`, or of
// its `kind` and `id` (by kind), and its `hashHex` the BLAKE3 hash of its `hashInput` (as read from Golem's markers).
// rewrite() writes each marker again with the clone's path in place of the build's, named and hashed the same way.
// A marker whose name or hash this cannot reproduce is left as it is, and said: Golem then builds that step again,
// which is slower but as correct, and scripts/parallel.mjs reports a deploy that built.
//   node scripts/build-markers.mjs <built app dir> <clone dir>     (rewrites the clone's markers)
//   node scripts/build-markers.mjs --npm-current <app dir>         (its npm-install marker made current, ticket 504)
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// ---- BLAKE3 (the default hash: 32 bytes), as Golem's CLI hashes its markers
const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
const PERMUTATION = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8]
const CHUNK_START = 1, CHUNK_END = 2, PARENT = 4, ROOT = 8
const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0
const compress = (cv, m, counter, len, flags) => {
  const s = [...cv, IV[0], IV[1], IV[2], IV[3], counter >>> 0, Math.floor(counter / 2 ** 32) >>> 0, len, flags]
  const g = (a, b, c, d, x, y) => {
    s[a] = (s[a] + s[b] + x) >>> 0; s[d] = rotr(s[d] ^ s[a], 16); s[c] = (s[c] + s[d]) >>> 0; s[b] = rotr(s[b] ^ s[c], 12)
    s[a] = (s[a] + s[b] + y) >>> 0; s[d] = rotr(s[d] ^ s[a], 8); s[c] = (s[c] + s[d]) >>> 0; s[b] = rotr(s[b] ^ s[c], 7)
  }
  let w = m
  for (let r = 0; r < 7; r++) {
    g(0, 4, 8, 12, w[0], w[1]); g(1, 5, 9, 13, w[2], w[3]); g(2, 6, 10, 14, w[4], w[5]); g(3, 7, 11, 15, w[6], w[7])
    g(0, 5, 10, 15, w[8], w[9]); g(1, 6, 11, 12, w[10], w[11]); g(2, 7, 8, 13, w[12], w[13]); g(3, 4, 9, 14, w[14], w[15])
    w = PERMUTATION.map((i) => w[i])
  }
  for (let i = 0; i < 8; i++) { s[i] = (s[i] ^ s[i + 8]) >>> 0; s[i + 8] = (s[i + 8] ^ cv[i]) >>> 0 }
  return s.slice(0, 8)
}
export const blake3 = (text) => {
  const data = Buffer.from(text, "utf8")
  const chunks = Math.max(1, Math.ceil(data.length / 1024))
  const chunk = (index, root) => {
    const bytes = data.subarray(index * 1024, (index + 1) * 1024), blocks = Math.max(1, Math.ceil(bytes.length / 64))
    let cv = IV
    for (let b = 0; b < blocks; b++) {
      const block = Buffer.alloc(64)
      bytes.copy(block, 0, b * 64, Math.min(bytes.length, (b + 1) * 64))
      const last = b === blocks - 1
      cv = compress(cv, Array.from({ length: 16 }, (_, i) => block.readUInt32LE(i * 4)), index, Math.min(64, bytes.length - b * 64),
        (b === 0 ? CHUNK_START : 0) | (last ? CHUNK_END : 0) | (last && root ? ROOT : 0))
    }
    return cv
  }
  // (a subtree's left part: the largest power of two of chunks under its count)
  const tree = (lo, hi, root) => {
    if (hi - lo === 1) return chunk(lo, root)
    let n = 1
    while (n * 2 < hi - lo) n *= 2
    return compress(IV, [...tree(lo, lo + n, false), ...tree(lo + n, hi, false)], 0, 64, PARENT | (root ? ROOT : 0))
  }
  return Buffer.concat(tree(0, chunks, true).map((w) => { const b = Buffer.alloc(4); b.writeUInt32LE(w); return b })).toString("hex")
}

/** The clone's markers, rewritten for its path; returns what was left as it was (and why). */
export const rewrite = (built, clone) => {
  const dir = join(clone, "golem-temp", "task-results"), left = []
  let names
  try { names = readdirSync(dir) } catch { return [`no ${dir}`] }
  for (const name of names) {
    const path = join(dir, name)
    let m
    try { m = JSON.parse(readFileSync(path, "utf8")) } catch { left.push(`${name}: not JSON`); continue }
    const naming = [(x) => blake3(x.id), (x) => blake3(x.kind + x.id)].find((f) => f(m) === name)
    if (naming === undefined || blake3(m.hashInput) !== m.hashHex) { left.push(`${m.kind ?? name}: its name or hash not reproduced`); continue }
    if (!m.id.includes(built) && !m.hashInput.includes(built)) continue
    const next = { ...m, id: m.id.split(built).join(clone), hashInput: m.hashInput.split(built).join(clone) }
    next.hashHex = blake3(next.hashInput)
    writeFileSync(join(dir, naming(next)), JSON.stringify(next, null, 2))
    rmSync(path)
  }
  return left
}

// ---- Golem's npm-install marker (ticket 504)
// Golem's build (1.6.5's golem-cli, src/app/build/command.rs, ensure_npm_dependencies) runs `npm install` in the app's
// folder unless golem-temp/task-results/ holds a successful marker named blake3(kind + id), kind NpmInstallDepsMarkerHash
// and id npm-install-deps, whose hashHex is blake3 of its hashInput, {"package_json_hash","package_lock_hash"} (the
// blake3 of each file), and node_modules exists. On a folder whose node_modules is the lock's, that install writes
// package-lock.json and node_modules/.package-lock.json again with the same bytes and a new mtime (measured on npm
// 11.14.1): the tree guard's live mutant deploy-in-package, deploying in a package never built in place, failed its
// part so (ticket 489's el1).
/** The Golem version this marker was read from, and a marker that Golem wrote: scripts/tree-copy-check.mjs --mutants
 *  (npm-marker) fails when npmMarker no longer reproduces it, or the repository declares another Golem. */
export const NPM_MARKER_GOLEM = "1.6.5"
export const NPM_MARKER_RECORDED = {
  packageJsonHash: "b284b4938f6ef85bb02a5dcd4e493f932e1fa80b82fe67bf1fc970fba0a610f9",
  packageLockHash: "402787ed7c054fbb6af23579f969764d5b2ad4749a24a9c7ce3057ef2ded516f",
  name: "bd8b21e1c418cae281f29813ac687f1c9959aa3f30421fadc5b22e9eff39d45b",
  marker: { kind: "NpmInstallDepsMarkerHash", id: "npm-install-deps", hashInput: "{\"package_json_hash\":\"b284b4938f6ef85bb02a5dcd4e493f932e1fa80b82fe67bf1fc970fba0a610f9\",\"package_lock_hash\":\"402787ed7c054fbb6af23579f969764d5b2ad4749a24a9c7ce3057ef2ded516f\"}", cliVersion: "1.6.5", hashHex: "146c7829278a88cfcdb6dc68733345f3aebfe79e98922053f25321548b22ef83", success: true }
}
/** The npm-install marker Golem writes for the two files' hashes: its file name and its JSON. */
export const npmMarkerOf = (packageJsonHash, packageLockHash) => {
  const marker = { kind: "NpmInstallDepsMarkerHash", id: "npm-install-deps", hashInput: JSON.stringify({ package_json_hash: packageJsonHash, package_lock_hash: packageLockHash }), cliVersion: NPM_MARKER_GOLEM }
  return { name: blake3(marker.kind + marker.id), marker: { ...marker, hashHex: blake3(marker.hashInput), success: true } }
}
/** `dir`'s npm-install marker made current for its package.json and package-lock.json, so that Golem's build there
 *  installs nothing. Returns its path. */
export const npmMarkerCurrent = (dir) => {
  const { name, marker } = npmMarkerOf(blake3(readFileSync(join(dir, "package.json"), "utf8")), blake3(readFileSync(join(dir, "package-lock.json"), "utf8")))
  const out = join(dir, "golem-temp", "task-results")
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, name), JSON.stringify(marker, null, 2))
  return join(out, name)
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--npm-current") {
  if (!process.argv[3]) { console.error("usage: build-markers.mjs --npm-current <app dir>"); process.exit(2) }
  console.log(`# build-markers: npm-install marker made current: ${npmMarkerCurrent(process.argv[3])}`)
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [built, clone] = process.argv.slice(2)
  if (!built || !clone) { console.error("usage: build-markers.mjs <built app dir> <clone dir>"); process.exit(2) }
  const left = rewrite(built, clone)
  for (const l of left) console.log(`# build-markers: left as it was: ${l}`)
}

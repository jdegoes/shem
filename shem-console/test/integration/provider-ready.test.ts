// Ticket 525: files run side by side (ticket 438), and several start a provider's server (Cluster, Cloudflare local)
// through that provider package's copy of Shem. Two of them preparing one provider at once must both go on: the
// second waits for the first's install instead of failing on the provider's package lock, and the provider is
// installed once in the run, so no install or build runs under a server another file has started from it.
import { existsSync } from "node:fs"
import { join } from "node:path"
import { assert, describe, it } from "vitest"
import { hookMs, providerReady } from "../fixture/providers.ts"

describe("a provider prepared by two files at once (#525)", () => {
  it("both go on, and the provider's copy of Shem is there for each", async () => {
    const both = await Promise.allSettled([providerReady("cluster"), providerReady("cluster")])
    const failed = both.flatMap((r) => r.status === "rejected" ? [String(r.reason?.message ?? r.reason)] : [])
    assert.deepStrictEqual(failed, [], "a file preparing Cluster failed while another prepared it")
    for (const r of both) if (r.status === "fulfilled") assert.isTrue(existsSync(join(r.value, "node_modules", "shem", "package.json")))
  }, hookMs(60_000))
})

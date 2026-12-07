// Adversarial compile-time checks, pass 93 (type-only; never run): holes an
// adversarial read found. Each expected error names a wrong program that
// compiles while its hole is open.
import { Option } from "effect"
import * as RunnerAddress from "effect/cluster/RunnerAddress"
import { runner, serve } from "./shem-cluster.js"
import { counter } from "./app.js"

// EC-93a. `RunnerOptions.sharding` is `Partial<ShardingConfig["Service"]>`,
//         which includes `runnerAddress` and `runnerListenAddress`; `runner`
//         spreads it and then overwrites both from `options.runner`
//         (`{ ...shardingDefaults, ...options.sharding, runnerAddress, runnerListenAddress }`),
//         so an address given there compiles and is silently ignored: the
//         runner advertises `localhost:<port>` to the other runners instead.
export const typeOnly93 = () => {
  // fine: other sharding settings are kept
  serve({ actors: [counter], sqlite: "cluster.db", runner: { port: 34431 }, sharding: { shardsPerGroup: 300 } })
  // @ts-expect-error EC-93a `sharding.runnerAddress` is ignored (the runner's address is `runner`)
  serve({ actors: [counter], sqlite: "cluster.db", runner: { port: 34431 }, sharding: { runnerAddress: Option.some(RunnerAddress.make("10.0.0.5", 34431)) } })
  // @ts-expect-error EC-93a `sharding.runnerListenAddress` is ignored (it is `runner.listenHost`)
  runner({ sqlite: "cluster.db", runner: { port: 34431 }, sharding: { runnerListenAddress: Option.some(RunnerAddress.make("0.0.0.0", 34431)) } })
}

// Adversarial compile-time checks, pass 94 (type-only; never run): holes an
// adversarial read found. Each expected error names a wrong program that
// compiles while its hole is open.
import { Option } from "effect"
import * as RunnerAddress from "effect/cluster/RunnerAddress"
import type * as ShardingConfig from "effect/cluster/ShardingConfig"
import { runner, serve, shardingDefaults } from "./shem-cluster.js"
import { counter } from "./app.js"

// EC-94a. Decision 276 refuses `sharding.runnerAddress` and
//         `runnerListenAddress` by `Omit`, which only an object literal's
//         excess-property check enforces: a sharding configuration kept in a
//         variable (typed as Effect Cluster's own `Partial<ShardingConfig>`,
//         or inferred) still carries them, compiles, and `runner` silently
//         overwrites them (`{ ...shardingDefaults, ...options.sharding,
//         runnerAddress, runnerListenAddress }`).
export const typeOnly94a = () => {
  const config: Partial<ShardingConfig.ShardingConfig["Service"]> = { shardsPerGroup: 300, runnerAddress: Option.some(RunnerAddress.make("10.0.0.5", 34431)) }
  // fine: the defaults, and settings over them
  serve({ actors: [counter], sqlite: "cluster.db", runner: { port: 34431 }, sharding: { ...shardingDefaults, shardsPerGroup: 300 } })
  // @ts-expect-error EC-94a `config.runnerAddress` is ignored (the runner's address is `runner`)
  serve({ actors: [counter], sqlite: "cluster.db", runner: { port: 34431 }, sharding: config })
  const listen = { shardsPerGroup: 300, runnerListenAddress: Option.some(RunnerAddress.make("0.0.0.0", 34431)) }
  // @ts-expect-error EC-94a `listen.runnerListenAddress` is ignored (it is `runner.listenHost`)
  runner({ sqlite: "cluster.db", runner: { port: 34431 }, sharding: listen })
}

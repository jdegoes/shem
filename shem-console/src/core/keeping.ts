/**
 * What each provider keeps of its code (Deploys, ticket 225, decision 1141): the `deploys` row of decision 984's
 * provider traits (cost.ts's `TRAITS` takes it in, and screens read it through `traitsOf`). It lives in this leaf
 * module, which imports only copy, so that copy as command (commands.ts, which the dialogs load) can read it without
 * cost.ts's imports of live.ts.
 *
 * "No deployments" only where there is no deployment history at all, as `shem deployments` has it
 * (code/shem/src/shem/cli/deployments.ts). On loopback runs a provider's local form (`shem serve`, `dev`):
 * `cloudflare-local` is Miniflare, which keeps none; a local Golem server keeps its revisions.
 */
import { copy } from "./copy.ts"
import type { Provider } from "./live.ts"

/** What one place a provider runs keeps of its code. */
export interface Keeping {
  /** `none`: no code versions; `versions`: it keeps them, listed by `command`; `unknown`: the provider is not named. */
  readonly keeps: "none" | "versions" | "unknown"
  /** The command that lists them, where it keeps them. */
  readonly command: string | null
  /** Where it runs, as the user reads it. */
  readonly label: string
  /** Its rollback, as its deploy page says it (never another provider's words). */
  readonly rollback: { readonly lead: string; readonly text: string }
}

/** What a provider keeps, deployed and on loopback. */
export interface Keeps {
  readonly deployed: Keeping
  readonly loopback: Keeping
}

/** A place's name and rollback note, from the catalogue. */
const place = (name: keyof typeof copy.deploys.places) => copy.deploys.places[name]
/** A command line, from its words. */
const line = (...words: ReadonlyArray<string>) => words.join(" ")
const none = (at: ReturnType<typeof place>): Keeping => ({ keeps: "none", command: null, ...at })
const both = (k: Keeping): Keeps => ({ deployed: k, loopback: k })
const golem: Keeping = { keeps: "versions", command: line("shem", "deployments", "golem"), ...place("golem") }

export const KEEPS: Readonly<Record<Provider, Keeps>> = {
  memory: both(none(place("memory"))),
  sqlite: both(none(place("sqlite"))),
  "effect-cluster": both(none(place("cluster"))),
  unknown: both({ keeps: "unknown", command: null, ...place("unknown") }),
  cloudflare: { deployed: { keeps: "versions", command: line("shem", "deployments", "cloudflare"), ...place("cloudflare") }, loopback: none(place("worker")) },
  golem: { deployed: golem, loopback: { ...golem, command: line("shem", "deployments", "golem", "-L"), ...place("golemLocal") } }
}

/** Whether a connection is on loopback, where `shem serve` and `shem dev` run (a deployment never is). */
export const onLoopback = (url: string): boolean => {
  try {
    const host = new URL(url).hostname
    return host === "localhost" || host === "[::1]" || host === "::1" || /^127\./.test(host)
  } catch { return false }
}

/** What the connection at `url` on `provider` keeps (unnamed: not known), from `keeps` (a check's planted table). */
export const keepingOf = (provider: Provider | undefined, url: string, keeps: Readonly<Record<Provider, Keeps>> = KEEPS): Keeping => {
  const t = keeps[provider ?? "unknown"]
  return onLoopback(url) ? t.loopback : t.deployed
}

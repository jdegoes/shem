/**
 * Every Command and Query the core runs, as one Layer over a `ShemClient`: what each host provides under its client
 * Layer (the web page's, the terminal's, the harness app's and the unit world's), so a core ticket adds its own here
 * once and no host lists them.
 */
import { Layer } from "effect"
import { InspectActor } from "./actor-detail.ts"
import { LoadActors } from "./actor-list.ts"
import { ActorCounts } from "./frame.ts"
import { LoadQueryPage } from "./query-bar.ts"

export const coreLayer = Layer.mergeAll(LoadActors.layer, InspectActor.layer, LoadQueryPage.layer, ActorCounts.layer)

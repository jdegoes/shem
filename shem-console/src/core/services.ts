/**
 * Every Command and Query the core runs, as one Layer over a `ShemClient`: what each host provides under its client
 * Layer (the web page's, the terminal's, the harness app's and the unit world's), so a core ticket adds its own here
 * once and no host lists them.
 */
import { Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import { InspectActor } from "./actor-detail.ts"
import { InspectRows, LoadActors } from "./actor-list.ts"
import { LoadGallery } from "./components.ts"
import { CopyText, LoadViews, SaveView } from "./saved-views.ts"
import { ActorCounts } from "./frame.ts"
import { LiveWrite } from "./live.ts"
import { RestartApplication } from "./overview.ts"
import { LoadQueryPage } from "./query-bar.ts"

/** With `Reactivity`, which live data needs (live.ts): a write invalidates what it wrote, and every view showing it
 *  reads again. */
export const coreLayer = Layer.mergeAll(LoadActors.layer, InspectRows.layer, LoadViews.layer, SaveView.layer, CopyText.layer, InspectActor.layer, LoadQueryPage.layer, ActorCounts.layer, LiveWrite.layer, LoadGallery.layer, RestartApplication.layer).pipe(
  Layer.provideMerge(Reactivity.layer)
)

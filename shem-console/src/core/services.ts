/**
 * Every Command and Query the core runs, as one Layer over the two services a host provides: a `ShemClient` (Shem
 * itself) and `Settings` (the connections, their capability maps and the project file's notes, settings.ts). Each
 * host provides them under it (the web page's, the terminal's, the harness app's and the unit world's), so a core
 * ticket adds its own here once and no host lists them.
 */
import { Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import { InspectActor } from "./actor-detail.ts"
import { InspectRows, LoadActors } from "./actor-list.ts"
import { LoadGallery } from "./components.ts"
import { AddConnection, TestConnection } from "./connect.ts"
import { Deployments } from "./deploys.ts"
import { LoadGraph, LoadModes, LoadSpend } from "./actor-tabs.ts"
import { ListCalls } from "./invocations.ts"
import { CopyText, LoadViews, SaveView } from "./saved-views.ts"
import { ActorCounts } from "./frame.ts"
import { FrameRead, FrameWrite } from "./dialog-frame.ts"
import { InvokeWrite, LoadMethods } from "./invoke.ts"
import { LiveWrite } from "./live.ts"
import { RestartApplication } from "./overview.ts"
import { LoadQueryPage } from "./query-bar.ts"
import { RefreshStreams } from "./client.ts"
import { LoadSaved, ProbeConnection } from "./settings.ts"

/** With `Reactivity`, which live data needs (live.ts): a write invalidates what it wrote, and every view showing it
 *  reads again. */
export const coreLayer = Layer.mergeAll(LoadActors.layer, InspectRows.layer, LoadViews.layer, SaveView.layer, CopyText.layer, InspectActor.layer, LoadQueryPage.layer, ActorCounts.layer, LiveWrite.layer, LoadGallery.layer, RestartApplication.layer,
  LoadSaved.layer, ProbeConnection.layer, TestConnection.layer, AddConnection.layer, FrameWrite.layer, FrameRead.layer, Deployments.layer, ListCalls.layer, LoadModes.layer, LoadGraph.layer, LoadSpend.layer,
  LoadMethods.layer, InvokeWrite.layer, RefreshStreams.layer).pipe(
  Layer.provideMerge(Reactivity.layer)
)

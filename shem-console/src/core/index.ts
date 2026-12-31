/**
 * Shem Console's host-free core (decision 915): the domain, the Shem client, the screens' Logic components with
 * their Commands, Queries and Atoms, the keys and the copy. No file here imports `effect/ui/html` or
 * `@effect/ui-opentui` (test/unit/package-boundary.test.ts).
 */
export * as ActorDetail from "./actor-detail.ts"
export * as ActorList from "./actor-list.ts"
export * as Atoms from "./atoms.ts"
export * as ShemClient from "./client.ts"
export * as Console from "./console.ts"
export { copy } from "./copy.ts"
export * as Domain from "./domain.ts"
export * as Capabilities from "./capabilities.ts"
export * as Commands from "./commands.ts"
export * as Connect from "./connect.ts"
export * as ConnectScreen from "./connect-screen.ts"
export * as Connections from "./connections.ts"
export * as Dialogs from "./dialogs.ts"
export * as EventTail from "./event-tail.ts"
export * as Keys from "./keys.ts"
export * as Layout from "./layout.ts"
export * as Project from "./project.ts"
export * as Routes from "./routes.ts"
export * as Screens from "./screens.ts"
export * as Settings from "./settings.ts"

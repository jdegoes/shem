// The version of ticket 13's actors (`deploys-app.ts`) this component hosts: "v1", except while scripts/deploys.mjs
// deploys the others in turn (it writes this file, builds and deploys, and puts "v1" back when it ends).
import type { Version } from "./deploys-app.js"
export const DEPLOYS_VERSION: Version = "v1"

import { createRequire } from "node:module"

/** Shem's version, from its package.json (three folders above `dist/src/shem/cli`). */
export const version: string = (createRequire(import.meta.url)("../../../../package.json") as { version: string }).version

/**
 * Checks of an options object's values, beside `refuseUnknownKeys` (`function.ts`), which checks its keys: a value
 * of the wrong type is refused where the options are given, naming the option, not read later as something else
 * (a string of context files read letter by letter, a `retry` that dies at each call; adversarial pass 109).
 */

/** A value, shown in a refusal. */
export const shown = (v: unknown): string =>
  typeof v === "string" ? JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}...` : v)
  : typeof v === "function" ? "a function" : Array.isArray(v) ? "an array" : v === null ? "null" : typeof v === "object" ? "an object" : String(v)

/** Refuse options that are no object (a string, a number, an array, null): undefined is no options. */
export const refuseNonObject = (where: string, options: unknown): void => {
  if (options === undefined) return
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`${where}: the options ${shown(options)} are not an object`)
}

/** Refuse an option's value unless `ok` holds of it (undefined, the option not given, always holds). */
export const refuseValue = (where: string, key: string, value: unknown, ok: (v: unknown) => boolean, wanted: string): void => {
  if (value === undefined || ok(value)) return
  throw new Error(`${where}: ${key} ${shown(value)} is not ${wanted}`)
}

export const isStringArray = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === "string")
export const isFunction = (v: unknown): boolean => typeof v === "function"
export const isStringRecord = (v: unknown): boolean =>
  v !== null && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string")

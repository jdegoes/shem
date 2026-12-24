// Adversarial compile-time checks, pass 93 (type-only; never run, and not
// bundled): holes an adversarial read found. Each expected error names a
// wrong program that compiles while its hole is open.
import { host, cleanupFromEnv } from "./shem-golem.js"
import { desk, price } from "./app.js"

// G-93a. `host`'s `http` option is typed `string`, so a mount path Golem's own
//        `Http.mount` rejects at compile time (`ValidMountPath`: it must start
//        with `/`, not end with one, hold no `//` and no query) compiles here,
//        and `host` throws when the component loads (`Http.mount`'s runtime
//        parser, `runParse(parseMountPath(path))`).
export const typeOnly93 = () => {
  // fine: a mount Golem accepts
  host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: "/shem" })
  // @ts-expect-error G-93a the mount path "shem" does not start with "/" (Golem's Http.mount refuses it)
  host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: "shem" })
  // @ts-expect-error G-93a the mount path "/shem/" ends with "/" (Golem's Http.mount refuses it)
  host({ cleanup: cleanupFromEnv, actors: [desk], functions: price, http: "/shem/" })
}

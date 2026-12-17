// Shem's skill for coding agents (ticket 80), served as it is in the package: code/shem/skills/shem/SKILL.md, which
// `shem skill` prints and `shem skill --path` gives the folder of. llms.txt lists this URL.
import type { APIRoute } from "astro"
import skill from "../../../../../shem/skills/shem/SKILL.md?raw"

export const GET: APIRoute = () => new Response(skill, { headers: { "content-type": "text/markdown; charset=utf-8" } })

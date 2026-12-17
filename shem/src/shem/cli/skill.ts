/** `shem skill [--path]`: Shem's skill for coding agents (ticket 80, decision 496), the copy in this package
 *  (`skills/shem/SKILL.md`), so it matches the installed `shem`. It reads no module and calls nothing. */
import { Console, Effect, FileSystem } from "effect"
import { Command, Flag } from "effect/cli"
import { fileURLToPath } from "node:url"

/** The skill's folder: `skills/shem` in the package (four folders above `dist/src/shem/cli`). */
export const skillFolder: string = fileURLToPath(new URL("../../../../skills/shem", import.meta.url))

const pathFlag = Flag.Boolean("path").pipe(Flag.withDescription("print the skill folder's path instead of SKILL.md"), Flag.withoutNegation, Flag.withDefault(false))

export const skill = Command.make("skill", { path: pathFlag }, ({ path }) => path ? Console.log(skillFolder)
  : Effect.flatMap(Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) => fs.readFileString(`${skillFolder}/SKILL.md`)),
    // (Console.log ends the text with its own newline: the file's last one is left to it, so the bytes are the file's)
    (text) => Console.log(text.endsWith("\n") ? text.slice(0, -1) : text))).pipe(
  Command.withDescription("print Shem's skill for coding agents (SKILL.md), or the path of its folder, to install it where your agent reads skills"),
  Command.withExamples([
    { command: "shem skill | head -4", description: "read it" },
    { command: "mkdir -p .claude/skills && cp -r \"$(shem skill --path)\" .claude/skills/", description: "install it for Claude Code in this project" }
  ]))

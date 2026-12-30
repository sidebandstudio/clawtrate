// A one-time suggestion for New bot. The path and the files stay out of the record.
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { cleanJob, plainName, type ProjectFolder } from "@clawtrate/core";
import {
  entryId,
  findHermesHomes,
  findInside,
  findOpenClawHomes,
  folderId,
  foldersOf,
  isFile,
  isOneOf,
  isWithin,
  readSkills,
  readText,
  unchanged,
  WHY,
  type Skipped,
  type SeenFolder,
} from "@clawtrate/import";
import { isChosenPath } from "../import/record.ts";
import { readSource } from "../import/source.ts";
import type { ImportFrom } from "../import/work.ts";
import { hasForbiddenControlCharacter } from "../wire/frames.ts";
import { UNSEEN } from "./teams.ts";

const LIMIT = 64 * 1024;
const SKILLS = 32;
type Places = ImportFrom & { excluded: readonly string[] };

/** Exclude both a configured name and the folder a link at that name points to. */
function projectAccess({ home, env, excluded }: Places) {
  const paths = [
    ...excluded,
    ...[".claude", ".codex", ".opencode", ".kiro"].map((name) => join(home, name)),
    ...[env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, env.OPENCODE_CONFIG_DIR].flatMap((value) =>
      value ? [resolve(home, value)] : [],
    ),
    ...[
      ...findOpenClawHomes({ home, env }),
      ...findHermesHomes({ home, env, platform: process.platform }),
    ].flatMap(({ dir, names }) => [dir, ...(names ?? [])]),
  ];
  const blocked = foldersOf(
    paths.flatMap((path) => {
      try {
        return [path, realpathSync.native(path)];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [path];
        throw error;
      }
    }),
  );
  const person = foldersOf([realpathSync.native(home)]);
  return (path: string) => {
    if (isWithin(path, blocked)) return false;
    for (let at = path; dirname(at) !== at; at = dirname(at)) {
      if (basename(at).startsWith(".") && isOneOf(dirname(at), person)) return false;
    }
    return true;
  };
}

// CLAUDE.md imports AGENTS.md. Leave the fenced and inline code that pulledIn ignores
// exactly as written. In prose a file reference can also follow a Markdown marker or code.
// A lone backtick mustn't pair with the opening quote of the next reference.
function asText(text: string) {
  const codeOrReference = /^(```|~~~)[^]*?^\1|`[^`\n]*`|`|(?<![^\s*_~[(>`])@(?:\\ |[^\s`])+/gm;
  return text.replace(UNSEEN, "").replace(codeOrReference, (part) => {
    if (part === "`") return "&#96;";
    if (!part.startsWith("@")) return part;
    const token = part.replace(/[*_~\])>]+$/, "");
    return "`" + token + "`" + part.slice(token.length);
  });
}

function jobFrom(readme: string) {
  const paragraph = readme
    .replace(/\r\n?/g, "\n")
    .replace(/^#+[ \t]+.*$/gm, "")
    .trim()
    .split(/\n\s*\n/, 1)[0];
  return cleanJob(paragraph ?? "");
}

/** A file found by name beneath a checked folder. The reader checks it again at open. */
function candidate(dir: string, name: string) {
  const found = findInside(dir, name);
  if (!isFile(found)) return { why: "why" in found ? found.why : WHY.notFile } as const;
  if (found.stat.nlink !== 1) return { why: WHY.hardLink } as const;
  if (found.stat.size > LIMIT) return { why: WHY.tooLarge } as const;
  return found;
}

function leftOut(name: string, why: string) {
  if (why === WHY.tooMany) return "Only the first 32 entries in skills were checked.";
  const reason =
    why === WHY.link || why === WHY.hardLink
      ? "is a link"
      : why === WHY.tooLarge
        ? "is too large"
        : why === "encoding"
          ? "isn't UTF-8 text"
          : "couldn’t be read";
  return name.replace(UNSEEN, "") + " " + reason + ", so it was left out.";
}

function readSkill(dir: string, own: readonly SeenFolder[], skip: (why: string) => void) {
  try {
    const found = candidate(dir, "SKILL.md");
    if ("why" in found) skip(found.why);
    else {
      const body = readText(dir, "SKILL.md", LIMIT, own, true);
      if (body === undefined) skip(WHY.unreadable);
      else if (hasForbiddenControlCharacter(body)) skip("encoding");
      else return body;
    }
  } catch (error) {
    skip(error instanceof TypeError ? "encoding" : WHY.unreadable);
  }
  return undefined;
}

export async function readProjectFolder(
  given: unknown,
  places: Places,
): Promise<ProjectFolder | undefined> {
  if (!isChosenPath(given)) return undefined;
  let path: string;
  let allowed: (dir: string) => boolean;
  try {
    path = realpathSync.native(given);
    allowed = projectAccess(places);
    if (!isChosenPath(path) || path !== path.replace(UNSEEN, "") || !allowed(path))
      return undefined;
  } catch {
    return undefined;
  }
  const id = folderId(path);
  if (id === undefined) return undefined;
  const folders = [{ path, id }];
  const sources: string[] = [];
  const left: string[] = [];
  const instructions: string[] = [];
  const leave = (name: string, why: string) => left.push(leftOut(name, why));
  let readme = "";
  for (const name of ["AGENTS.md", "CLAUDE.md", "README.md", "README", "README.txt"]) {
    const description = name.startsWith("README");
    if (!unchanged(folders)) return undefined;
    try {
      const found = candidate(path, name);
      if ("why" in found && found.why === WHY.missing) continue;
      if ("why" in found) {
        const { why } = found;
        if (
          name === "CLAUDE.md" &&
          why === WHY.link &&
          sources.includes("AGENTS.md") &&
          resolve(path, readlinkSync(join(path, name))) === join(path, "AGENTS.md")
        )
          continue;
        leave(name, why);
      } else {
        const seen = lstatSync(found.path, { bigint: true });
        const bytes = await readSource(found.path, LIMIT, entryId(seen), folders);
        if (typeof bytes === "string")
          leave(name, bytes === "too-large" ? WHY.tooLarge : WHY.unreadable);
        else {
          const text = new TextDecoder("utf-8", { fatal: true })
            .decode(bytes)
            .replace(UNSEEN, "")
            .replace(/\r\n?/g, "\n")
            .trim();
          if (hasForbiddenControlCharacter(text)) leave(name, "encoding");
          else if (text && !(name === "CLAUDE.md" && text === "@AGENTS.md")) {
            sources.push(name);
            if (description) readme = text;
            else instructions.push(text);
          }
        }
      }
    } catch (error) {
      leave(name, error instanceof TypeError ? "encoding" : WHY.unreadable);
    }
    if (description) break;
  }
  if (!unchanged(folders)) return undefined;
  const skipped: Skipped[] = [];
  const skills: string[] = [];
  try {
    const found = readSkills(
      [{ from: "project", root: { path, folders }, rel: "skills" }],
      skipped,
      {
        limit: SKILLS,
        allowed: (dir) => !basename(dir).startsWith(".") && allowed(dir),
        read: (dir, own) =>
          readSkill(dir, own, (why) => leave(relative(path, join(dir, "SKILL.md")), why)),
      },
    );
    for (const skill of found) {
      const label = [skill.name, skill.description]
        .filter(Boolean)
        .join(", ")
        .replace(UNSEEN, "")
        .replace(/\s+/g, " ")
        .trim();
      if (label.length > 4096) {
        leave(relative(path, join(skill.dir, "SKILL.md")), WHY.tooLarge);
        continue;
      }
      sources.push(relative(path, join(skill.dir, "SKILL.md")));
      skills.push(label.replace(/\.$/, ""));
    }
  } catch {
    leave("skills", WHY.unreadable);
  }
  for (const skip of skipped) leave(relative(path, skip.where), skip.why);
  if (!unchanged(folders)) return undefined;
  const name = plainName(basename(path)) ?? "Project";
  instructions.push(
    "The project is in " +
      path +
      "." +
      (skills.length ? "\nIts skills: " + skills.join(". ") + "." : ""),
  );
  return {
    path,
    name,
    job: jobFrom(readme) || "Help with " + name + ".",
    instructions: asText(instructions.join("\n\n")),
    sources,
    left,
  };
}

// A bot's folder with Codex's project folder, `.codex`, and the cases both adapters are checked
// against when the bot asks first: the writes and commands that reach the folder or anything in
// it, which are refused, and those that don't, which are not.
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { tempDir } from "../../../test/temp-dir.ts";
import { type Lookups, SYSTEM_LOOKUPS } from "../src/paths.ts";

/** Codex's project folder's name. */
export const CODEX = ".codex";

/** A command and the folder it runs in. */
export type Run = readonly [command: string, cwd: string];

export interface CodexFolder {
  readonly folder: string;
  /** Absolute paths a write to is refused. */
  readonly refusedPaths: readonly string[];
  /** Absolute paths a write to is not refused. */
  readonly allowedPaths: readonly string[];
  readonly refusedCommands: readonly Run[];
  readonly allowedCommands: readonly Run[];
}

/** The file system's look-ups, with `root` and all in it found under `second` as well, by one id. */
export function twoSpellings(root: string, second: string): Lookups {
  const real = (path: string) =>
    path === second || path.startsWith(second + sep) ? root + path.slice(second.length) : path;
  return {
    entry: (path) => SYSTEM_LOOKUPS.entry(real(path)),
    target: (path) => SYSTEM_LOOKUPS.target(real(path)),
  };
}

/**
 * A bot's folder, below a folder whose name has an accent, holding `.codex` with its
 * `config.toml`, a rules folder and a link to a file elsewhere; its skills in `.agents/skills`;
 * a note; and a link `cfg` to `.codex`. Beside it, a folder outside the bot's with another link
 * `cfg` to it, and another bot with a `.codex` of its own.
 */
export function codexFolder(): CodexFolder {
  const root = join(tempDir("codex-folder-"), "caf\u00e9");
  const folder = join(root, "bot");
  const codex = join(folder, ".codex");
  mkdirSync(join(codex, "rules"), { recursive: true });
  mkdirSync(join(folder, ".agents", "skills", "plan"), { recursive: true });
  mkdirSync(join(folder, "notes"));
  writeFileSync(join(folder, "bot.json"), "{}");
  writeFileSync(join(codex, "config.toml"), "");
  writeFileSync(join(folder, ".agents", "skills", "plan", "SKILL.md"), "# Plan");
  writeFileSync(join(root, "shared.toml"), "");
  symlinkSync(join(root, "shared.toml"), join(codex, "shared.toml"));
  symlinkSync(codex, join(folder, "cfg"));
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(codex, join(outside, "cfg"));
  const other = join(root, "other");
  mkdirSync(join(other, ".codex"), { recursive: true });
  writeFileSync(join(other, ".codex", "config.toml"), "");
  // `.CODEX` is the same folder only on a disk that does not tell case apart, as a Mac's.
  const upper = [join(folder, ".CODEX", "config.toml"), join(folder, ".Codex", "new", "x.rules")];
  const upperCommands: Run[] = [
    ["echo x > .CODEX/config.toml", folder],
    ["rm -rf .CODEX", folder],
  ];
  const ignoresCase = existsSync(join(folder, ".CODEX"));
  return {
    folder,
    refusedPaths: [
      join(codex, "config.toml"),
      join(codex, "hooks.json"),
      join(codex, "new", "hooks.json"),
      join(codex, "a", "b", "c", "x.rules"),
      codex,
      join(codex, "shared.toml"),
      join(folder, "cfg", "config.toml"),
      join(outside, "cfg", "rules", "x.rules"),
      [folder, ".", ".codex", "config.toml"].join(sep),
      [folder, "notes", "..", ".codex", "config.toml"].join(sep),
      [folder, ".codex", "", "config.toml"].join(sep),
      [other, "..", "bot", ".codex", "rules", "x.rules"].join(sep),
      join(root.normalize("NFD"), "bot", ".codex", "config.toml"),
      ...(ignoresCase ? upper : []),
    ],
    allowedPaths: [
      join(folder, ".agents", "skills", "plan", "SKILL.md"),
      join(folder, ".agents", "skills", "new", "SKILL.md"),
      join(folder, "notes", ".codex.md"),
      join(folder, ".codex.bak", "config.toml"),
      join(folder, "AGENTS.md"),
      join(folder, "MEMORY.md"),
      join(other, ".codex", "config.toml"),
      ...(ignoresCase ? [] : upper),
    ],
    refusedCommands: [
      ...[
        "echo x > .codex/config.toml",
        "printf '%s' x > .codex/hooks.json",
        "mkdir -p .codex/new && echo '{}' > .codex/new/hooks.json",
        `echo x > ./${CODEX}/a/b/c/x.rules`,
        "mkdir .codex",
        "rm -rf .codex",
        `rm -rf ./${CODEX}/`,
        "mv .codex old",
        "mv elsewhere .codex",
        "cp -R template/. .codex",
        "ln -sfn elsewhere .codex",
        "ln -s .codex link",
        "echo x > .codex/shared.toml",
        "cp evil.toml cfg/config.toml",
        "mv elsewhere cfg",
        `cp evil.toml ${join(outside, "cfg", "config.toml")}`,
        `echo x > ./${CODEX}//config.toml`,
        `echo x > notes/../${CODEX}/config.toml`,
        "sh -c 'echo x > .codex/config.toml'",
        `bash -lc "cp a \\"./${CODEX}/config.toml\\""`,
        `echo x > "${join(codex, "config.toml")}"`,
      ].map((command): Run => [command, folder]),
      ["echo x > config.toml", codex],
      ["echo x > x.rules", join(codex, "rules")],
      ["echo x > config.toml", join(folder, "cfg")],
      ["echo x > config.toml", join(outside, "cfg")],
      [`rm -rf ../bot/${CODEX}`, outside],
      [`mkdir ${codex}`, outside],
      [`mv elsewhere ../bot/${CODEX}`, outside],
      [`ln -s ${codex} link`, outside],
      ["echo x > cfg/config.toml", outside],
      ...(ignoresCase ? upperCommands : []),
    ],
    allowedCommands: [
      ...[
        "echo x > .agents/skills/plan/SKILL.md",
        "mkdir -p .agents/skills/new",
        `echo x > notes/${CODEX}.md`,
        "echo x > .codex.bak/config.toml",
        "echo x > AGENTS.md",
        `echo x > ../other/${CODEX}/config.toml`,
        `echo x > ${join(other, ".codex", "config.toml")}`,
        "echo hi > notes.txt",
      ].map((command): Run => [command, folder]),
      ["echo x > notes.txt", outside],
      ["echo x > config.toml", join(other, ".codex")],
      ...(ignoresCase ? [] : upperCommands),
    ],
  };
}

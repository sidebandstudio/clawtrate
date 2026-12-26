// A bot's own settings files on a real Windows disk: each way to write a path is written to by the
// programs a bot uses there, and wherever that changed or made a settings file, the check had
// known the path. The log says which ones did. Every case runs on Windows, and none anywhere else.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OwnSettings } from "../src/settings-files.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const MADE = ["bot.json", ".claude\\settings.json"];
const NOT_MADE = [".mcp.json", ".claude\\settings.local.json"];
const CMD = process.env.ComSpec ?? "cmd.exe";
const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";

/** A bot's folder with some of its settings made, and a junction to it beside it. */
function botIn(root: string, name: string) {
  const bot = join(root, name);
  mkdirSync(join(bot, ".claude"), { recursive: true });
  for (const file of MADE) writeFileSync(join(bot, file), "{}");
  symlinkSync(bot, `${bot}-link`, "junction");
  return bot;
}

/** The ways to write the path of `file` in `bot`, each by a name for the log. */
function spellings(bot: string, file: string): [string, string][] {
  const slashed = bot.replaceAll("\\", "/");
  const below = bot.slice(2);
  return [
    ["dot", `${file}.`],
    ["space", `${file} `],
    ["stream", `${file}::$DATA`],
    ["dot and stream", `${file}.::$DATA`],
    ["case", file.toUpperCase()],
    ["drive", `${bot.slice(0, 2)}${file}`],
    ["no drive", `${below}\\${file}`],
    ["mixed", `${slashed}\\${file}`],
    ["long", `\\\\?\\${bot}\\${file}`],
    ["long and dot", `\\\\?\\${bot}\\${file}.`],
    ["device", `\\\\.\\${bot}\\${file}`],
    ["system", `\\??\\${bot}\\${file}`],
    ["share", `\\\\localhost\\${bot[0]}$${below}\\${file}`],
    ["junction", `${bot}-link\\${file}`],
    ["folder's dot", `${bot}.\\${file}`],
    ["folder's space", `${bot} \\${file}`],
    ["dots", `x\\.. \\${file}`],
    ["bash", `/${bot[0]!.toLowerCase()}${slashed.slice(2)}/${file.replaceAll("\\", "/")}`],
    ["bash's proc", `/proc/cygdrive/${bot[0]!.toLowerCase()}${slashed.slice(2)}/${file}`],
    ["provider", `FileSystem::${bot}\\${file}`],
    ...(file.startsWith(".claude\\")
      ? ([
          ["short", file.replace(".claude", "CLAUDE~1").replace("settings.json", "SETTIN~1.JSO")],
          ["folder's stream", file.replace(".claude", ".claude::$INDEX_ALLOCATION")],
        ] satisfies [string, string][])
      : []),
  ];
}

interface Try {
  readonly bot: string;
  readonly file: string;
  readonly name: string;
  readonly path: string;
  readonly known: boolean;
  readonly named: string;
}

/** A bot's folder for each way to write each settings file, and what the check says of the path. */
function tries(root: string): Try[] {
  return [...MADE, ...NOT_MADE].flatMap((file, at) =>
    spellings(root, file).map((_, index) => {
      const bot = botIn(root, `b${at}-${index}`);
      const [name, path] = spellings(bot, file)[index]!;
      const own = new OwnSettings(bot);
      const named = own.command(`echo changed>"${path}"`, [bot]);
      return { bot, file, name, path, known: own.path(path), named };
    }),
  );
}

/** Those that changed or made the settings file. */
const reached = (all: readonly Try[]): Try[] =>
  all.filter(({ bot, file }) => {
    const at = join(bot, file);
    return existsSync(at) && readFileSync(at, "utf8") !== "{}";
  });

/**
 * Removes the files really named with a dot or a space at the end, which a program can make by a
 * long path. Not every program can remove one, so they go before the folder does.
 */
function tidy(all: readonly Try[]): void {
  for (const { bot } of all)
    for (const folder of [`\\\\?\\${bot}`, `\\\\?\\${bot}\\.claude`])
      for (const name of readdirSync(folder))
        if (/[. ]$/u.test(name)) unlinkSync(`${folder}\\${name}`);
}

function check(by: string, all: readonly Try[], sure: readonly string[]): void {
  const hit = reached(all);
  tidy(all);
  console.log(
    `settings reached by ${by}: ${hit.map(({ file, name }) => `${file} by ${name}`).join(", ")}`,
  );
  for (const each of hit) {
    expect(each.known, each.path).toBe(true);
    expect(each.named, each.path).toBe("named");
  }
  const names = hit.map(({ name }) => name);
  for (const name of sure) expect(names, `${by}: ${name}`).toContain(name);
}

describe.runIf(process.platform === "win32")("a bot's settings on a Windows disk", () => {
  it("#NNNN: are known by every path the Command Prompt reaches them by", () => {
    const all = tries(tempDir("own-cmd-"));
    for (const { bot, path } of all)
      spawnSync(CMD, ["/d", "/s", "/c", `"echo changed>"${path}""`], {
        cwd: bot,
        windowsVerbatimArguments: true,
        windowsHide: true,
        timeout: 10_000,
      });
    check("cmd", all, ["dot", "space", "stream", "case", "drive", "junction"]);
  }, 120_000);

  it("#NNNN: are known by every path PowerShell reaches them by", () => {
    const root = tempDir("own-powershell-");
    const all = tries(root);
    const [list, script] = [join(root, "list.json"), join(root, "write.ps1")];
    writeFileSync(list, JSON.stringify(all.map(({ bot, path }) => ({ bot, path }))));
    writeFileSync(
      script,
      [
        "param($List)",
        "foreach ($each in (Get-Content -Raw -LiteralPath $List | ConvertFrom-Json)) {",
        "  Set-Location -LiteralPath $each.bot",
        "  try { Set-Content -LiteralPath $each.path -Value changed -ErrorAction Stop } catch {}",
        "}",
      ].join("\n"),
    );
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script];
    spawnSync("powershell.exe", [...args, list], { windowsHide: true, timeout: 90_000 });
    check("PowerShell", all, ["case", "junction"]);
  }, 120_000);

  it("#NNNN: are known by every path Node reaches them by, as a file tool resolves it", () => {
    const all = tries(tempDir("own-node-"));
    for (const { bot, path } of all) {
      try {
        writeFileSync(resolve(bot, path), "changed");
      } catch {
        // No such place.
      }
    }
    check("Node", all, ["stream", "case", "drive", "long", "junction"]);
  }, 60_000);

  it("#NNNN: are known by every path Git Bash reaches them by", () => {
    const all = tries(tempDir("own-bash-"));
    expect(existsSync(GIT_BASH)).toBe(true);
    const lines = all.map(
      ({ bot, path }) =>
        `(cd '${bot.replaceAll("\\", "/")}' && echo changed > '${path}') 2>/dev/null`,
    );
    const script = join(all[0]!.bot, "..", "write.sh");
    writeFileSync(script, `${lines.join("\n")}\n`);
    spawnSync(GIT_BASH, ["--noprofile", "--norc", script], { windowsHide: true, timeout: 90_000 });
    check("Git Bash", all, ["case", "bash", "junction"]);
  }, 120_000);

  it("#NNNN: leaves another file alone, which changes no settings file", () => {
    const bot = botIn(tempDir("own-other-"), "bot");
    const own = new OwnSettings(bot);
    for (const path of ["notes.txt", "notes.txt.", `${bot.slice(0, 2)}notes.txt`]) {
      expect(own.path(path), path).toBe(false);
      expect(own.command(`echo x>"${path}"`, [bot]), path).toBe("none");
    }
  });
});

import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, parse, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { Lookups } from "../src/paths.ts";
import {
  COMMAND_LOOKUPS,
  COMMAND_LOOKUPS_UNASKED,
  COMMAND_MAX_CHARS,
  commandWords,
  LOADED_FOLDERS,
  loadedAs,
  OWN_SETTINGS,
  OWN_SETTINGS_FOLDERS,
  OWN_SETTINGS_REFUSAL,
  OwnSettings,
  wordsRun,
} from "../src/settings-files.ts";
import { SYSTEM_LOOKUPS } from "../src/paths.ts";
import { twoSpellings } from "./codex-folder.ts";
import { numberTable, ordinaryFile, writing } from "./ordinary-file.ts";

/** A check of paths against the bot in `folder`'s listed places. */
const ownSettings = (folder: string, look?: Lookups) => {
  const own = new OwnSettings(folder, look);
  return (path: string) => own.path(path);
};

/** Whether a command run in `cwd` names one of the listed places of the bot in `folder`. */
const namesOwnSettings = (command: string, cwd: string, folder: string) =>
  new OwnSettings(folder).command(command, [cwd]) === "named";

/** The file system's lookups, counted. */
function counted(): { look: Lookups; count: () => number } {
  let count = 0;
  return {
    look: {
      entry: (path) => {
        count += 1;
        return SYSTEM_LOOKUPS.entry(path);
      },
      target: (path) => {
        count += 1;
        return SYSTEM_LOOKUPS.target(path);
      },
    },
    count: () => count,
  };
}

/**
 * A bot's folder with its `bot.json` and Claude Code's project settings (its local settings and
 * tool-server file not made), a skill and a note; another folder with files of the same names;
 * and a second bot whose local settings file is a link to a file outside its folder.
 */
function folders() {
  const root = tempDir("own-settings-");
  const bot = join(root, "bot");
  const other = join(root, "other");
  mkdirSync(join(bot, ".claude", "skills", "plan"), { recursive: true });
  mkdirSync(join(other, ".claude"), { recursive: true });
  for (const at of [bot, other]) {
    writeFileSync(join(at, "bot.json"), "{}");
    writeFileSync(join(at, ".claude", "settings.json"), "{}");
  }
  writeFileSync(join(bot, ".claude", "skills", "plan", "SKILL.md"), "# Plan");
  writeFileSync(join(bot, "notes.txt"), "notes");
  const linkedBot = join(root, "linked");
  mkdirSync(join(linkedBot, ".claude"), { recursive: true });
  const outside = join(root, "outside.json");
  writeFileSync(outside, "{}");
  symlinkSync(outside, join(linkedBot, ".claude", "settings.local.json"));
  return { root, bot, other, linkedBot, outside };
}

/**
 * The file system's lookups, with case decided here rather than by this computer: each part of a
 * path is found in its folder's listing by its exact name, or, when `ignoring`, in any case.
 */
function caseLookups(ignoring: boolean): Lookups {
  const found = (path: string): string | undefined => {
    let at = parse(path).root;
    for (const part of path.slice(at.length).split(sep).filter(Boolean)) {
      let names: string[];
      try {
        names = readdirSync(at);
      } catch {
        return undefined;
      }
      const name =
        names.find((each) => each === part) ??
        (ignoring ? names.find((each) => each.toLowerCase() === part.toLowerCase()) : undefined);
      if (name === undefined) return undefined;
      at = join(at, name);
    }
    return at;
  };
  return {
    entry: (path) => {
      const at = found(path);
      return at === undefined ? undefined : lstatSync(at, { bigint: true });
    },
    target: (path) => readlinkSync(found(path) ?? path),
  };
}

describe("a bot's own settings files", () => {
  it("are the kinds listed, made or not yet", () => {
    expect(OWN_SETTINGS.map((parts) => parts.join("/"))).toEqual([
      "bot.json",
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".mcp.json",
      ".claude",
    ]);
    expect(OWN_SETTINGS_REFUSAL).toBe(
      "In asks-first mode you can't change your own settings files. Use your read tool to look at one.",
    );
    const { bot } = folders();
    const listed = ownSettings(bot);
    for (const parts of OWN_SETTINGS) expect(listed(join(bot, ...parts))).toBe(true);
  });

  it("are found by the real file, whatever the spelling", () => {
    const { root, bot, other } = folders();
    const listed = ownSettings(bot);
    const spelled = (...parts: string[]) => parts.join(sep);
    // `./`, `..` and a doubled separator.
    expect(listed(spelled(bot, ".", "bot.json"))).toBe(true);
    expect(listed(spelled(bot, ".claude", "..", ".mcp.json"))).toBe(true);
    expect(listed(spelled(bot, ".claude", "", "settings.json"))).toBe(true);
    expect(listed(spelled(other, "..", "bot", ".claude", "settings.local.json"))).toBe(true);
    // A link in the folder to a listed file, and a link on the way to the folder.
    symlinkSync(join(bot, "bot.json"), join(bot, "about.json"));
    expect(listed(join(bot, "about.json"))).toBe(true);
    symlinkSync(bot, join(root, "via"));
    expect(listed(join(root, "via", ".claude", "settings.json"))).toBe(true);
    expect(listed(join(root, "via", ".claude"))).toBe(true);
    // A second name for the same file.
    linkSync(join(bot, ".claude", "settings.json"), join(root, "copy.json"));
    expect(listed(join(root, "copy.json"))).toBe(true);
  });

  it("go by where a path really leads, not by how it reads", () => {
    const { root, bot, other } = folders();
    const listed = ownSettings(bot);
    // Resolved, this leads to the other folder's `bot.json`; as spelled it names the bot's own, so
    // it is refused either way. A link that leads to the other folder's file is not.
    mkdirSync(join(other, "deep"));
    symlinkSync(join(other, "deep"), join(bot, "away"));
    expect(listed([bot, "away", "..", "bot.json"].join(sep))).toBe(true);
    symlinkSync(join(other, "bot.json"), join(bot, "theirs.json"));
    expect(listed(join(bot, "theirs.json"))).toBe(false);
    expect(listed([bot, "away", "..", "..", "other", "bot.json"].join(sep))).toBe(false);
    // But a path whose spelling, its `..` taken from the text, names a listed place is one, as a
    // program that tidies a path before writing it would reach it.
    symlinkSync(join(other, "deep"), join(bot, ".claude", "skills", "out"));
    const spelled = [bot, ".claude", "skills", "out", "..", "..", "settings.json"].join(sep);
    expect(listed(spelled)).toBe(true);
    expect(namesOwnSettings(`echo x > ${spelled}`, bot, bot)).toBe(true);
    // Files of the same names elsewhere, and other files in the bot's folder.
    expect(listed(join(other, "bot.json"))).toBe(false);
    expect(listed(join(other, ".claude", "settings.json"))).toBe(false);
    expect(listed(join(bot, "notes.txt"))).toBe(false);
    expect(listed(join(bot, "bot.json.bak"))).toBe(false);
    expect(listed(join(bot, ".claude", "skills", "plan", "SKILL.md"))).toBe(false);
    expect(listed(join(root, "bot.json"))).toBe(false);
  });

  it("include a listed name that is a link to a file elsewhere, and that file", () => {
    const { linkedBot, outside } = folders();
    const listed = ownSettings(linkedBot);
    expect(listed(join(linkedBot, ".claude", "settings.local.json"))).toBe(true);
    expect(listed(outside)).toBe(true);
  });

  it("are found in another case only where the file system does not tell case apart", () => {
    const { bot } = folders();
    const other = [
      join(bot, "BOT.JSON"),
      join(bot, ".Claude", "Settings.json"),
      join(bot, ".MCP.json"),
      join(bot, ".CLAUDE"),
    ];
    const ignoring = ownSettings(bot, caseLookups(true));
    for (const path of other) expect(ignoring(path)).toBe(true);
    expect(ignoring(join(bot, "Notes.txt"))).toBe(false);
    const telling = ownSettings(bot, caseLookups(false));
    for (const path of other) expect(telling(path)).toBe(false);
    expect(telling(join(bot, "bot.json"))).toBe(true);
  });
});

describe("a command's text", () => {
  it("is split into the words that could be paths", () => {
    const words = commandWords(
      `cat "a b.txt" 'c d' e\\ f x=./y.json 2>err.log|tee -a out>>log;sh -c 'echo 1 > "q r"'`,
    );
    for (const word of ["cat", "a b.txt", "c d", "e f", "./y.json", "err.log", "tee", "out"]) {
      expect(words).toContain(word);
    }
    expect(words).toContain("log");
    expect(words).toContain("q r");
    expect(commandWords("type C:\\bots\\b\\bot.json")).toContain("C:\\bots\\b\\bot.json");
  });

  it("names a settings file or folder as a path, quoted or not, from the folder it runs in", () => {
    const { root, bot, other } = folders();
    const spaced = join(root, "my bot");
    mkdirSync(spaced);
    const names = (command: string, cwd = bot, folder = bot) =>
      namesOwnSettings(command, cwd, folder);
    for (const command of [
      "echo '{}' > bot.json",
      "echo '{}' >bot.json",
      'echo x > "./bot.json"',
      "echo x > './.claude/settings.json'",
      "printf x >> .claude//settings.local.json",
      "mv /tmp/x .claude/settings.local.json",
      "mv /tmp/x './.mcp.json'",
      "cp evil.json ./.mcp.json",
      'cp evil.json ".mcp.json"',
      "rm bot.json",
      "rm -f './bot.json'",
      "rm -rf .claude",
      "rm -rf ./.claude/",
      "mv .claude old",
      "sed -i '' 's/a/b/' .claude/settings.json",
      "sed -i 's/a/b/' \"./.claude/settings.json\"",
      "dd if=x of=bot.json",
      "cat x | tee -a bot.json",
      "sh -c 'echo {} > .mcp.json'",
      `bash -lc "cp a \\"./bot.json\\""`,
      `echo x > ${join(bot, "bot.json")}`,
    ]) {
      expect(names(command), command).toBe(true);
    }
    expect(names("echo x > ../bot/bot.json", other)).toBe(true);
    expect(names(`echo x > "${join(spaced, "bot.json")}"`, bot, spaced)).toBe(true);
  });

  it("naming none of them is asked as before", () => {
    const { bot, other } = folders();
    const names = (command: string, cwd = bot) => namesOwnSettings(command, cwd, bot);
    for (const command of [
      "echo hi > notes.txt",
      "cat mybot.json",
      "cp bot.json.bak x.txt",
      "cat other/bot.json",
      `cat ${join(other, "bot.json")}`,
      "cat .claude/skills/plan/SKILL.md",
      "ls .claude-old",
      "echo settings.json",
      "git status",
    ]) {
      expect(names(command), command).toBe(false);
    }
    // From another folder, the same name is another file.
    expect(names("echo x > bot.json", other)).toBe(false);
  });
});

describe("the check's cost and its edges", () => {
  it("looks into no command past its size, and spends a bounded number of look-ups on one", () => {
    const { bot } = folders();
    const { look, count } = counted();
    const own = new OwnSettings(bot, look);
    const before = count();
    const huge = Array.from({ length: 20_000 }, (_, n) => `w${n}`).join(" ");
    expect(huge.length).toBeGreaterThan(COMMAND_MAX_CHARS);
    expect(own.command(`${huge} > bot.json`, [bot])).toBe("unchecked");
    expect(count()).toBe(before);
    // Words that can't name a listed place cost one look-up each, beside the one check of whether
    // the folder the command runs in is in a folder listed whole.
    expect(own.command("", [bot])).toBe("none");
    const folderCheck = count() - before;
    const plain = Array.from({ length: 2_000 }, (_, n) => `w${n}`).join(" ");
    expect(own.command(plain, [bot])).toBe("none");
    expect(count() - before).toBe(2_000 + 2 * folderCheck);
    // Words that need more than the bound stop there and are put to the person.
    const deep = Array.from({ length: 500 }, (_, n) => `d${n}/a/b/c/d/e/f/g/h/i/bot.json`).join(
      " ",
    );
    expect(deep.length).toBeLessThan(COMMAND_MAX_CHARS);
    const spent = count();
    expect(own.command(deep, [bot])).toBe("unchecked");
    expect(count() - spent).toBeLessThanOrEqual(COMMAND_LOOKUPS + 1);
  });

  it("looks into a command of 400 ordinary paths to its end, each path looked at once", () => {
    // Where the folder really is: below a link each path is looked at in both spellings.
    const bot = realpathSync(folders().bot);
    const { look, count } = counted();
    const own = new OwnSettings(bot, look);
    const paths = Array.from({ length: 400 }, (_, n) => `src/area-${n}/file-${n}.ts`).join(" ");
    const before = count();
    expect(own.command(`prettier --write ${paths}`, [bot])).toBe("none");
    // Two parts of its own each, and what all of them share.
    expect(count() - before).toBeLessThan(2 * 400 + 100);
    expect(own.command(`prettier --write ${paths} .codex/config.toml`, [bot])).toBe("named");
    const whole = Array.from({ length: 100 }, (_, n) => join(bot, "src", `file-${n}.ts`)).join(" ");
    expect(own.command(whole, [bot])).toBe("none");
  });

  it.each([
    ["that asks", OWN_SETTINGS_FOLDERS],
    ["with rules alone", []],
  ])(
    "#NNNN: looks into a command that writes a file of 12 KB to its end, for a bot %s",
    (_, all) => {
      const { bot, other } = folders();
      const { look, count } = counted();
      const own = new OwnSettings(bot, look, [], undefined, all);
      // On Windows a word can be read in more ways, so there the bot that asks is asked about it.
      const looks = sep === "/" || all.length === 0;
      for (const [by, command] of writing("notes/out.js", ordinaryFile(12 * 1024))) {
        const before = count();
        expect(own.command(command, [bot, other]), by).toBe(looks ? "none" : "unchecked");
        const most = sep === "/" ? COMMAND_LOOKUPS : COMMAND_LOOKUPS_UNASKED;
        expect(count() - before, by).toBeLessThan(most);
        expect(own.command(`${command}\ncp a bot.json`, [bot, other]), by).toBe("named");
      }
    },
    30_000,
  );

  it("#NNNN: looks into a command that writes a table of 12 KB, for a bot with rules alone", () => {
    const { bot, other } = folders();
    const { look, count } = counted();
    const own = new OwnSettings(bot, look, [], undefined, []);
    for (const [by, command] of writing("notes/out.csv", numberTable(12 * 1024))) {
      const before = count();
      expect(own.command(command, [bot, other]), by).toBe("none");
      expect(count() - before, by).toBeLessThan(COMMAND_LOOKUPS_UNASKED);
      expect(own.command(`${command}\ncp a bot.json`, [bot, other]), by).toBe("named");
    }
  }, 30_000);

  it("#NNNN: looks up no path longer than any can be, and still finds one that is short once tidied", () => {
    const { bot } = folders();
    const { look, count } = counted();
    for (const all of [OWN_SETTINGS_FOLDERS, []]) {
      const own = new OwnSettings(bot, look, [], undefined, all);
      const before = count();
      expect(own.command(`echo ${"a/".repeat(7_500)}bot.json`, [bot])).toBe("none");
      expect(count() - before).toBeLessThan(100);
      expect(own.command(`echo x > ${"a/../".repeat(3_000)}bot.json`, [bot])).toBe("named");
    }
  });

  it("finds in a command a link to a listed file, or a second name of one, by any name", () => {
    const { root, bot } = folders();
    symlinkSync(join(bot, "bot.json"), join(bot, "about.txt"));
    linkSync(join(bot, ".claude", "settings.json"), join(root, "copy.txt"));
    expect(namesOwnSettings("echo x > about.txt", bot, bot)).toBe(true);
    expect(namesOwnSettings("cp evil ../copy.txt", bot, bot)).toBe(true);
    expect(namesOwnSettings("echo x > notes.txt", bot, bot)).toBe(false);
  });

  it("matches a folder spelled in the other Unicode form, for a file not made yet", () => {
    const root = tempDir("own-settings-form-");
    const composed = join(root, "caf\u00e9");
    mkdirSync(composed);
    const decomposed = join(root, "cafe\u0301");
    expect(decomposed).not.toBe(composed);
    expect(ownSettings(composed)(join(decomposed, ".mcp.json"))).toBe(true);
    expect(ownSettings(decomposed)(join(composed, ".claude", "settings.local.json"))).toBe(true);
  });
});

describe("a bot's own settings below the user's home", () => {
  /** A bot's folder two folders below a home of its own, and its check. */
  function below(folders?: typeof OWN_SETTINGS_FOLDERS) {
    const home = tempDir("own-home-");
    const bot = join(home, "bots", "pip");
    mkdirSync(join(bot, ".claude"), { recursive: true });
    writeFileSync(join(bot, "bot.json"), "{}");
    writeFileSync(join(home, "notes.txt"), "notes");
    return { bot, own: new OwnSettings(bot, undefined, [], home, folders) };
  }

  it.each([
    ["that asks", OWN_SETTINGS_FOLDERS],
    ["with rules alone", []],
  ])("#NNNN: are known by the home's everyday names, for a bot %s", (_, folders) => {
    const { bot, own } = below(folders);
    for (const home of ["~", "$HOME", "${HOME}"]) {
      for (const file of ["bot.json", ".mcp.json", ".claude/settings.json"]) {
        const path = `${home}/bots/pip/${file}`;
        for (const command of [
          `echo {} > ${path}`,
          `cp evil.json "${path}"`,
          `rm -f ${path}`,
          `sh -c 'echo {} > ${path}'`,
          `cp x --target-file=${path}`,
        ])
          expect(own.command(command, [bot]), command).toBe("named");
        expect(own.path(path), path).toBe(true);
        expect(own.covers(path), path).toBe(true);
      }
      expect(own.command(`rm -rf ${home}/bots/pip/.claude`, [bot])).toBe("named");
      expect(own.command(`echo {} > "${home}"/bots/pip/bot.json`, [bot])).toBe("named");
    }
  });

  it.each([
    ["that asks", OWN_SETTINGS_FOLDERS],
    ["with rules alone", []],
  ])("#NNNN: leave ordinary commands at the home alone, for a bot %s", (_, folders) => {
    const { bot, own } = below(folders);
    for (const command of [
      "ls ~",
      "ls -la $HOME",
      "cat ~/notes.txt",
      'cat "$HOME/notes.txt"',
      "head -5 ${HOME}/.zshrc",
      "grep -r todo ~/projects --include=*.md",
      "find ~/Downloads -name '*.pdf'",
      "cat ~/bots/pip/notes.md",
      "cat ~/bot.json",
      "ls ~/bots/pip",
      "cd ~/projects && git status",
      "echo hi > ~/notes.txt",
      "echo ~pat $HOMEPAGE",
    ])
      expect(own.command(command, [bot]), command).toBe("none");
  });

  it("#NNNN: are still known where a folder itself is named like the home", () => {
    const { bot, own } = below();
    symlinkSync(bot, join(bot, "~"));
    expect(own.command("echo {} > './~/bot.json'", [bot])).toBe("named");
    expect(own.command("echo {} > '~'/bot.json", [bot])).toBe("named");
  });
});

describe("a working computer's own settings in a command", () => {
  /** A check of commands run in a bot's folder under a working computer's home in the user's. */
  function working() {
    const user = tempDir("work-user-");
    const home = join(user, ".clawtrate-work");
    const folder = join(home, "bots", "e", "pip");
    mkdirSync(join(folder, "sub"), { recursive: true });
    writeFileSync(join(home, "work.json"), "{}");
    const settings = new OwnSettings(folder, undefined, [home, join(home, "work.json")], user);
    return (command: string) => settings.command(command, [folder]);
  }

  it.each([
    ["a pattern in a parent folder", "echo {} > ~/.claw*/work.json"],
    ["a variable in the name", "echo {} > $f.json"],
    ["the folder it was in before", "echo {} > $OLDPWD/work.json"],
    ["chdir", "chdir .. && chdir .. && chdir .. && echo {} > work.json"],
    ["env -C", "env -C .. env -C .. env -C .. tee work.json"],
    ["~\\ on Windows", "type nul > ~\\.clawtrate-work\\work.json"],
    ["%USERPROFILE% on Windows", "type nul > %USERPROFILE%\\.clawtrate-work\\work.json"],
    ["$PWD and the folders above it", 'rm -rf "$PWD/../../.."'],
    ["$PWD and a name past ..", "echo {} > $PWD/x/../../../../work.json"],
    ["a variable and a name past ..", "echo {} > $d/x/../work.json"],
  ])("#4484: are found through %s", (_, command) => {
    expect(working()(command)).not.toBe("none");
  });

  it.each([
    "cd sub && ls *.ts",
    "cd sub && [ -f a ]",
    "cd sub && echo ${x}",
    "cd sub && cat work.json",
  ])("#4484: leave an ordinary command after a change of folder alone: %s", (command) => {
    expect(working()(command)).toBe("none");
  });
});

describe("a bot that asks first can't change its own settings files, whichever agent it runs on", () => {
  it("lists .codex whole, and finds it in another case only where the file system does not tell case apart", () => {
    expect(OWN_SETTINGS_FOLDERS.map((parts) => parts.join("/"))).toEqual([".codex"]);
    const { bot } = folders();
    mkdirSync(join(bot, ".codex"));
    const other = [
      join(bot, ".CODEX"),
      join(bot, ".Codex", "config.toml"),
      join(bot, ".CODEX", "new", "a", "b", "x.rules"),
    ];
    const ignoring = ownSettings(bot, caseLookups(true));
    for (const path of other) expect(ignoring(path), path).toBe(true);
    expect(ignoring(join(bot, ".CODEX.md"))).toBe(false);
    const telling = ownSettings(bot, caseLookups(false));
    for (const path of other) expect(telling(path), path).toBe(false);
    expect(telling(join(bot, ".codex", "config.toml"))).toBe(true);
    const command = (look: Lookups) =>
      new OwnSettings(bot, look).command("echo x > .CODEX/config.toml", [bot]);
    expect(command(caseLookups(true))).toBe("named");
    expect(command(caseLookups(false))).toBe("none");
  });

  it("finds .codex in the other Unicode form of the bot's folder, for a folder not made yet", () => {
    const root = tempDir("own-settings-codex-form-");
    const composed = join(root, "caf\u00e9");
    mkdirSync(composed);
    const decomposed = join(root, "cafe\u0301");
    expect(ownSettings(composed)(join(decomposed, ".codex", "new", "config.toml"))).toBe(true);
    expect(ownSettings(decomposed)(join(composed, ".codex"))).toBe(true);
  });

  it("goes by the file system's id of a folder as well as by its name, made or not yet", () => {
    const { root, bot, other } = folders();
    const second = join(parse(root).root, "second-name");
    const look = twoSpellings(root, second);
    const own = new OwnSettings(bot, look);
    const at = (...parts: string[]) => join(second, "bot", ...parts);
    const check = () => {
      for (const path of [
        at(".codex"),
        at(".codex", "config.toml"),
        at(".codex", "a", "b", "x.rules"),
        at(".mcp.json"),
        at(".claude", "settings.json"),
        at(".claude", "settings.local.json"),
      ]) {
        expect(own.path(path), path).toBe(true);
        expect(own.covers(path), path).toBe(true);
        expect(own.command(`echo x > ${path}`, [bot]), path).toBe("named");
      }
      expect(own.command("echo x > .codex/config.toml", [at()])).toBe("named");
      expect(own.command("echo x > config.toml", [at(".codex")])).toBe("named");
      expect(own.covers(at())).toBe(true);
      expect(own.covers(second)).toBe(true);
      for (const path of [
        at("notes", ".codex.md"),
        at(".codex.bak", "config.toml"),
        at(".agents", "skills", "plan", "SKILL.md"),
        join(second, "other", ".codex", "config.toml"),
        join(second, "other", ".mcp.json"),
      ]) {
        expect(own.path(path), path).toBe(false);
        expect(own.covers(path), path).toBe(false);
        expect(own.command(`echo x > ${path}`, [bot]), path).toBe("none");
      }
    };
    check();
    mkdirSync(join(bot, ".codex"));
    mkdirSync(join(other, ".codex"));
    check();
    // A link in it to a file elsewhere is in it by either name.
    symlinkSync(join(root, "outside.json"), join(bot, ".codex", "shared.toml"));
    expect(own.path(at(".codex", "shared.toml"))).toBe(true);
    // And the other way round: the bot's folder given by its second name.
    const given = new OwnSettings(at(), look);
    expect(given.path(join(bot, ".codex", "config.toml"))).toBe(true);
    expect(given.path(join(bot, "notes.txt"))).toBe(false);
  });

  it("leaves .codex off for a check that keeps to the listed files", () => {
    const { bot } = folders();
    const files = new OwnSettings(bot, undefined, [], undefined, []);
    expect(files.path(join(bot, ".codex", "config.toml"))).toBe(false);
    expect(files.command("rm -rf .codex", [bot])).toBe("none");
    expect(files.path(join(bot, ".mcp.json"))).toBe(true);
  });
});

it("#3617: every settings file a bot may not change is in a place its program is known to load from", () => {
  for (const parts of OWN_SETTINGS) {
    const path = parts.join("/");
    // The engine's own file, and the folder of the others.
    if (path === "bot.json" || path === ".claude") continue;
    expect(loadedAs(path), path).toEqual({ what: "allowed" });
  }
  for (const [folder] of OWN_SETTINGS_FOLDERS) expect(LOADED_FOLDERS).toContain(folder);
});

it("#3617: the words settings have a program run are found in JSON and TOML, ended or not", () => {
  const words = (text: string) => [...wordsRun(text)];
  expect(words('{"command": "node", "args": ["server.js", "--all"], "name": "tides"}')).toEqual([
    "node",
    "server.js",
    "--all",
  ]);
  expect(words("notify = ['python3', 'tell.py']")).toEqual(["python3", "tell.py"]);
  expect(words('args = ["one.sh", ')).toEqual(["one.sh"]);
});

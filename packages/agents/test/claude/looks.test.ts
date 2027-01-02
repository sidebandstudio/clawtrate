import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { isLookName, mayStartAnother } from "../../src/claude/looks-settings.ts";
import { onlyLooks, programsOf } from "../../src/claude/looks.ts";

// The read-only tables share their folders. Cases that change files or Git settings use their own.
let parent: string;
beforeAll(() => {
  parent = tempDir("claude-looks-");
});

/** A bot's folder with some files, a way out of it by a link, and a file beside it. */
function folder(): string {
  const root = tempDir("case-", parent);
  const bot = join(root, "bot");
  mkdirSync(join(bot, "sub"), { recursive: true });
  mkdirSync(join(bot, "links"));
  mkdirSync(join(root, "elsewhere"));
  writeFileSync(join(bot, "in.txt"), "a word\n");
  writeFileSync(join(bot, "sub", "deep.txt"), "deep\n");
  writeFileSync(join(root, "elsewhere", "kept.txt"), "kept\n");
  symlinkSync(join(root, "elsewhere"), join(bot, "links", "out"));
  symlinkSync(join(bot, "sub"), join(bot, "links", "in"));
  return bot;
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: "pipe",
  });
/** The same as a git repository with one commit. */
function repository(): string {
  const bot = folder();
  git(bot, "init", "-q");
  git(bot, "add", "in.txt", "sub");
  git(bot, "commit", "-q", "-m", "first");
  return bot;
}

describe("a command that only looks", () => {
  const LOOKS = [
    "ls",
    "ls -la sub",
    "ls *.txt",
    "ls --color=never",
    "cat in.txt",
    "cat 'in.txt' \"sub/deep.txt\"",
    "head -n 2 in.txt",
    "head -20 in.txt",
    "tail -n5 in.txt",
    "wc -l in.txt",
    "nl -ba in.txt",
    "pwd",
    "echo hello",
    "echo -n hello",
    "ls ; echo --- ; cat in.txt",
    'echo "a b; rm x > y"',
    "true",
    "whoami",
    "uname -a",
    "date -u +%s",
    "basename in.txt .txt",
    "dirname sub/deep.txt",
    "realpath in.txt",
    "which -a node",
    "file in.txt",
    "stat -f '%z %N' in.txt",
    "stat -c %s in.txt",
    "du -sh .",
    "du -d 1",
    "diff -u in.txt sub/deep.txt",
    "sort -rn in.txt",
    "sort -t, -k2 in.txt",
    "cut -d ' ' -f1 in.txt",
    "sed -n 1,200p in.txt",
    "sed -n '3p' in.txt",
    "grep -n word in.txt",
    "grep -rn 'a|b' . --include=*.ts",
    'grep -E "a\\|b" in.txt',
    "grep -e word -e /etc/passwd in.txt",
    "rg word",
    "rg -n --glob '*.txt' word sub",
    "find . -name '*.txt'",
    "find . -type f -maxdepth 2 ! -name 'a*'",
    "cat in.txt | sort -u",
    "ls && pwd; ls sub || true",
    "cat in.txt 2>/dev/null",
    "ls sub 2>&1 | head -3",
    "cd ./sub && ls",
    "cd ./sub && ls | head -3",
    "cd ./sub && ls && cat deep.txt",
    "  ls\n",
    "ls ./sub/../in.txt",
    "cat links/in/deep.txt",
    "cd ./links/in && ls",
    "cd ./sub/../links && ls",
    "ls nothing-here",
  ];
  const ASKS: readonly string[] = [
    // Another program, or one of these by a way round the list.
    "rm in.txt",
    "touch x",
    "npm test",
    "./ls",
    "/bin/ls",
    "xargs cat",
    "env ls",
    "sudo ls",
    "command ls",
    "bash -c ls",
    "awk '{print}' in.txt",
    "less in.txt",
    "tee out.txt",
    // Something behind it, before it or in it.
    "ls; rm x",
    "ls && touch x",
    "ls || touch x",
    "cat in.txt | sh",
    "ls\ntouch x",
    "ls\npwd",
    "ls\r\npwd",
    "echo 'a\nb'",
    "ls &  ",
    "ls && pwd &",
    "ls #",
    "ls & touch x",
    "ls &",
    "FOO=1 ls",
    "ls $(touch x)",
    "ls `touch x`",
    'ls "$(touch x)"',
    'echo "`touch x`"',
    "cat $HOME/x",
    'cat "$HOME/x"',
    "cat ${HOME}",
    "(ls)",
    "{ ls; }",
    "! ls",
    "if ls; then pwd; fi",
    "for f in a; do ls; done",
    "ls # touch x",
    "diff <(ls) in.txt",
    "=ls",
    "ls {a,b}",
    "ls \\; touch x",
    "ls ;; pwd",
    "ls |",
    "| ls",
    "ls 'open",
    'ls "open',
    "",
    "   ",
    // Written to a file, or read into it.
    "cat in.txt > y",
    "cat in.txt >y",
    "cat in.txt >> y",
    "cat in.txt>y",
    "ls 2> y",
    "ls &> /dev/null",
    "ls > /dev/nullx",
    "ls > /dev/null/../../tmp/x",
    "ls >| y",
    "cat < in.txt",
    "cat <<E\nE",
    // An option that makes more of it.
    "find . -delete",
    "find . -name x -delete",
    "find . -exec rm {} +",
    "find . -execdir ls ';'",
    "find . -ok ls ';'",
    "find . -fprint y",
    "find . -fls y",
    "find -L . -name x",
    "find -f . -name x",
    "find . -newer /etc/passwd",
    "find . -name *.txt",
    "sort -o y in.txt",
    "sort in.txt -oy",
    "sort -no y in.txt",
    "sort --output=y in.txt",
    "sort --compress-program=./x in.txt",
    "sort -T /tmp in.txt",
    "sort --compress-program ./x in.txt",
    "sort --compress=./x in.txt",
    "sort --files0-from=in.txt",
    "sort --files0-from in.txt",
    "wc --files0-from=in.txt",
    "du --files0-from=in.txt",
    "uniq in.txt",
    "uniq in.txt y",
    "rg --pre ./x word",
    "rg --pre=./x word",
    "rg -f /etc/passwd",
    "rg -L word",
    "rg -z word",
    "rg -nz word",
    "rg --search-zip word",
    "rg --files",
    "rg --hostname-bin ./x word",
    "grep -f /etc/passwd in.txt",
    "grep -f in.txt in.txt",
    "grep -nfin.txt in.txt",
    "grep -z word in.txt",
    "grep -Z word in.txt",
    "grep --file=/etc/passwd in.txt",
    "grep -R word .",
    "diff -r sub links",
    "diff -l in.txt sub/deep.txt",
    "diff sub links",
    "diff --to-file=/etc/passwd in.txt",
    "diff --from-file=in.txt sub/deep.txt",
    "diff --from-file in.txt sub/deep.txt",
    "file -C -m x",
    "file -f in.txt",
    "file -m x in.txt",
    "file -C",
    "file -C in.txt",
    "file --compile in.txt",
    "file --magic-file x in.txt",
    "file -mx in.txt",
    "tail -f in.txt",
    "ls --unknown",
    "ls -Z",
    "which -i ls",
    "date -s 2020-01-01",
    "date 010101",
    "date -u 122508002026",
    "date +%s 010101",
    "date --set=2020-01-01",
    "date -f %s 0",
    "sed -i s/a/b/ in.txt",
    "sed -n 'w y' in.txt",
    "sed -n '1e touch x' in.txt",
    "sed s/a/b/ in.txt",
    "sed -n -i 1p in.txt",
    "sed -n 1p -n in.txt",
    "sed 1p in.txt -n",
    "echo *",
    "cut -f1 --output=y in.txt",
    // Elsewhere.
    "ls ..",
    "ls /",
    "cat /etc/passwd",
    "cat ../elsewhere/kept.txt",
    "cat links/out/kept.txt",
    "ls links/out",
    "ls links/*",
    "cat links/out/*",
    "cat */deep.txt",
    "cat **",
    "ls sub/**",
    "echo -*",
    "ls ~",
    "cat ~/x",
    "cat ~root/x",
    "cat //host/share/x",
    "cat '\\\\host\\x'",
    "stat -f /etc/passwd in.txt",
    "grep word /etc/passwd",
    "grep -e word /etc/passwd",
    "find / -name x",
    "find . /etc -name x",
    "du -sh /",
    "realpath /etc",
    "sed -n 1p /etc/passwd",
    "cd ..",
    "cd /tmp && ls",
    "cd ./links/out && ls",
    // By the names it is `links`, by where the link goes the folder above `sub`.
    "cd ./links/in/.. && ls",
    // Not read as both shells would.
    "cd sub && ls",
    "cd ./sub; ls",
    "cd ./sub | ls",
    "ls && cd ./sub",
    // Behind a folder that may not be there, the shell goes on where it was.
    "cd ./in.txt && true ; cat ../elsewhere/kept.txt",
    "cd ./gone && true || cat ../elsewhere/kept.txt",
    "cd ./gone/a && ls ; cat ../../elsewhere/kept.txt",
    "cd ./sub && ls ; cat deep.txt",
    "cd",
    "cd -",
    "ls\u00a0sub",
    "cat in.txt\u00a0",
    "\ufeffls",
    "ls\r",
    "ls \u202e",
    `ls ${"a".repeat(10_001)}`,
  ];

  let shared: string;
  beforeAll(() => {
    shared = folder();
  });

  it.each(LOOKS)("in the bot's folder is one: %j", (command) => {
    expect(onlyLooks(command, shared, shared)).toBe(true);
  });

  it.each(ASKS)("is not one that could do or see more: %j", (command) => {
    expect(onlyLooks(command, shared, shared)).toBe(false);
  });

  it("#9524: a command with a very long gap is turned away at once", () => {
    expect(programsOf(`ls ${" ".repeat(200_000)}-l`).size).toBe(0);
  });

  it("is one only from inside the bot's folder, and none without a folder of its own", () => {
    const at = folder();
    expect(onlyLooks("ls", at, join(at, "sub"))).toBe(true);
    expect(onlyLooks("ls ..", at, join(at, "sub"))).toBe(true);
    expect(onlyLooks("ls ../..", at, join(at, "sub"))).toBe(false);
    expect(onlyLooks("ls", at, join(at, ".."))).toBe(false);
    expect(onlyLooks("ls", at, join(at, "links", "out"))).toBe(false);
    expect(onlyLooks(undefined, at, at)).toBe(false);
    expect(onlyLooks(["ls"], at, at)).toBe(false);
  });

  it("is none with a `*` that could stand for a name read as an option", () => {
    const at = folder();
    expect(onlyLooks("ls *", at, at)).toBe(true);
    writeFileSync(join(at, "-la"), "");
    expect(onlyLooks("ls *", at, at)).toBe(false);
    expect(onlyLooks("ls ./*", at, at)).toBe(true);
  });
});

describe("a git command that only looks", () => {
  const LOOKS = [
    "git status",
    "git status --short -b",
    "git --no-pager log --oneline -5",
    "git log -p -1 -- in.txt",
    "git log --since='2 days ago' --format='%h %an'",
    "git diff",
    "git diff --stat HEAD~1",
    "git diff --cached -U5 in.txt",
    "git show HEAD",
    "git show HEAD:in.txt | head -3",
    "git blame -L 1,5 in.txt",
    "git branch",
    "git branch -a",
    "git branch --show-current",
    "git ls-files",
    "git rev-parse --abbrev-ref HEAD",
    "git remote -v",
    "git tag",
    "git status && git diff",
  ];
  const ASKS = [
    "git",
    "git add .",
    "git commit -m x",
    "git push",
    "git fetch",
    "git checkout in.txt",
    "git stash",
    "git branch made",
    "git branch -D main",
    "git branch --list made",
    "git tag made",
    "git remote add x y",
    "git remote show origin",
    "git config --list",
    "git -c core.pager=./x log",
    "git -C sub status",
    "git --git-dir=x status",
    "git --exec-path=. status",
    "git -p log",
    "git diff --output=y",
    "git diff --ext-diff",
    "git log --output=y",
    "git log --textconv",
    "git log --show-signature",
    "git log --format=%G?",
    "git log --pretty=format:%GS",
    "git branch --format='%(signature)'",
    "git tag --format='%(contents:signature)'",
    "git branch --sort=signature",
    "git tag --sort=-signature:key",
    "git diff --no-index in.txt /etc/passwd",
    "git diff in.txt /etc/passwd",
    "git blame --contents /etc/passwd in.txt",
    "git show --ext-diff",
    "git grep -O./x word",
    "git status && touch x",
    "git status > y",
    "git log *",
    "cd ./sub && git status",
  ];

  let shared: string;
  beforeAll(() => {
    shared = repository();
  });

  it.each(LOOKS)("in the bot's own repository is one: %j", (command) => {
    expect(onlyLooks(command, shared, shared)).toBe(true);
  });

  it.each(ASKS)("is not one that could do or see more: %j", (command) => {
    expect(onlyLooks(command, shared, shared)).toBe(false);
  });

  it("is one in a repository that has a remote, a branch and a name of its own", () => {
    const at = repository();
    git(at, "remote", "add", "origin", "https://example.com/a.git");
    git(at, "config", "user.name", "A");
    git(at, "config", "branch.main.remote", "origin");
    expect(onlyLooks("git status", at, at)).toBe(true);
    expect(onlyLooks("cd " + at + " && git status", at, at)).toBe(true);
  });

  it.each([
    ["branch.main.vscode-merge-base", "origin/main"],
    ["branch.main.gh-merge-base", "main"],
    ["branch.main.pushRemote", "fork"],
    ["remote.origin.gh-resolved", "base"],
    ["remote.origin.pushurl", "https://example.com/b.git"],
  ])("is one in a repository that has %s", (name, value) => {
    const at = repository();
    git(at, "config", name, value);
    expect(onlyLooks("git status", at, at)).toBe(true);
  });

  it("is none without a repository in the bot's folder", () => {
    const at = folder();
    expect(onlyLooks("git status", at, at)).toBe(false);
    git(join(at, ".."), "init", "-q");
    expect(onlyLooks("git status", at, at)).toBe(false);
  });

  /** Each a repository whose own settings or parts have git start something, or go elsewhere. */
  const SET: readonly (readonly [string, (at: string, made: string) => void])[] = [
    ["core.fsmonitor", (at, made) => git(at, "config", "core.fsmonitor", made)],
    ["core.pager", (at, made) => git(at, "config", "core.pager", made)],
    ["core.hooksPath", (at) => git(at, "config", "core.hooksPath", "sub")],
    ["core.worktree", (at) => git(at, "config", "core.worktree", "/")],
    ["core.sshCommand", (at, made) => git(at, "config", "core.sshCommand", made)],
    ["core.attributesFile", (at) => git(at, "config", "core.attributesFile", "sub/a")],
    ["diff.external", (at, made) => git(at, "config", "diff.external", made)],
    ["diff.x.textconv", (at, made) => git(at, "config", "diff.x.textconv", made)],
    ["filter.x.clean", (at, made) => git(at, "config", "filter.x.clean", made)],
    ["log.showSignature", (at) => git(at, "config", "log.showSignature", "true")],
    ["gpg.program", (at, made) => git(at, "config", "gpg.program", made)],
    ["include.path", (at) => git(at, "config", "include.path", "../sub/a")],
    ["alias.status", (at, made) => git(at, "config", "alias.x", `!${made}`)],
    ["remote.origin.uploadpack", (at, made) => git(at, "config", "remote.origin.uploadpack", made)],
    ["branch.main.gh-resolved", (at) => git(at, "config", "branch.main.gh-resolved", "base")],
    ["remote.origin.vcs", (at) => git(at, "config", "remote.origin.vcs", "x")],
    ["extensions.partialClone", (at) => git(at, "config", "extensions.partialClone", "origin")],
    [
      "a line that goes on",
      (at) =>
        writeFileSync(
          join(at, ".git", "config"),
          `${readFileSync(join(at, ".git", "config"), "utf8")}[user]\n\tname = a \\\n[diff]\n`,
        ),
    ],
    [
      "a setting on its section's line",
      (at) => writeFileSync(join(at, ".git", "config"), "[core] fsmonitor = x\n"),
    ],
    [
      "a hook",
      (at) => {
        mkdirSync(join(at, ".git", "hooks"), { recursive: true });
        writeFileSync(join(at, ".git", "hooks", "post-index-change"), "#!/bin/sh\n");
      },
    ],
    [
      "settings by a link",
      (at) => {
        writeFileSync(join(at, "settings"), "");
        const config = join(at, ".git", "config");
        execFileSync("ln", ["-sf", join(at, "settings"), config]);
      },
    ],
    [
      "a list of files that can't be read",
      (at) => writeFileSync(join(at, ".git", "index"), "DIRC"),
    ],
    [
      "another repository in it",
      (at) => {
        const other = join(at, "sub", "other");
        mkdirSync(other);
        git(other, "init", "-q");
        git(other, "commit", "-q", "--allow-empty", "-m", "one");
        git(at, "-c", "advice.addEmbeddedRepo=false", "add", "sub/other");
      },
    ],
    [
      "the settings of another working tree",
      (at) => writeFileSync(join(at, ".git", "config.worktree"), ""),
    ],
    ["another repository's parts", (at) => mkdirSync(join(at, ".git", "modules"))],
  ];

  it.each(SET)("is none in a repository that has %s", (_name, set) => {
    const at = repository();
    const made = join(at, "..", "ran.sh");
    writeFileSync(made, "#!/bin/sh\n");
    chmodSync(made, 0o755);
    expect(onlyLooks("git status", at, at)).toBe(true);
    set(at, made);
    for (const command of LOOKS) expect(onlyLooks(command, at, at), command).toBe(false);
  });

  it("starts nothing a repository names, for any command that counts as one", () => {
    const at = repository();
    const ran = join(at, "..", "ran");
    const program = join(at, "..", "program.sh");
    writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> '${ran}'\n`);
    chmodSync(program, 0o755);
    writeFileSync(join(at, "in.txt"), "another word\n");
    writeFileSync(join(at, ".gitattributes"), "* filter=x diff=x\n");
    for (const command of LOOKS) {
      if (!onlyLooks(command, at, at)) continue;
      try {
        execFileSync("/bin/sh", ["-c", command], {
          cwd: at,
          env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1" },
          stdio: "pipe",
        });
      } catch {
        // `HEAD~1` isn't there.
      }
    }
    expect(existsSync(ran)).toBe(false);
  });
});

describe("#5080: what the person has set elsewhere for a command that only looks", () => {
  const GIT = new Set(["git"]);
  /** A repository, a home for git's own settings and a program that says it ran. */
  const place = () => {
    const at = repository();
    const home = join(at, "..");
    const ran = join(home, "ran");
    const program = join(home, "program.sh");
    const reads = `echo x >> '${ran}'\n[ -f "$1" ] && cat "$1" || cat\n`;
    writeFileSync(program, `#!/bin/sh\n${reads}`);
    chmodSync(program, 0o755);
    writeFileSync(join(at, "in.txt"), "another word\n");
    const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
    const set = (name: string, value: string) =>
      execFileSync("git", ["config", "--global", name, value], { cwd: home, env });
    /** Runs `command` as the bot's program would; whether the program ran for it. */
    const runs = (command: string, more = {}) => {
      try {
        execFileSync("/bin/sh", ["-c", command], {
          ...{ cwd: at, env: { ...env, ...more }, stdio: "pipe", input: "" },
        });
      } catch {
        // What the program said may not suit git.
      }
      return existsSync(ran);
    };
    return { at, env, set, runs, program };
  };

  it("changes nothing where git and rg are set to start none", async () => {
    const { at, env, set } = place();
    set("user.name", "a");
    set("core.pager", "less");
    set("alias.st", "!touch x");
    set("core.fsmonitor", "false");
    set("log.showSignature", "false");
    set("format.pretty", "%h %an");
    set("branch.sort", "-committerdate");
    set("tag.sort", "version:refname");
    set("log.diffMerges", "first-parent");
    expect(await mayStartAnother(new Set(["git", "rg", "ls"]), env, at)).toBe(false);
    const ordinary = { ...env, GIT_EDITOR: "true", GIT_AUTHOR_NAME: "a", RIPGREP_CONFIG_PATH: "" };
    expect(await mayStartAnother(new Set(["git", "rg"]), ordinary, at)).toBe(false);
  });

  it.each([
    ["git diff", "diff.external", undefined],
    ["git diff", "diff.x.command", "diff=x"],
    ["git diff", "diff.x.textconv", "diff=x"],
    ["git log -p -1", "diff.x.textconv", "diff=x"],
    ["git show", "diff.x.textconv", "diff=x"],
    ["git blame in.txt", "diff.x.textconv", "diff=x"],
    ["git diff", "filter.x.clean", "filter=x"],
    ["git status", "core.fsmonitor", undefined],
  ])("%s starts what %s names in their home, so it is none there", async (command, name, marks) => {
    const { at, env, set, runs, program } = place();
    if (marks !== undefined) writeFileSync(join(at, ".gitattributes"), `*.txt ${marks}\n`);
    // The bot's folder alone says nothing of a program.
    expect(onlyLooks(command, at, at)).toBe(true);
    expect(await mayStartAnother(programsOf(command), env, at)).toBe(false);
    expect(runs(command)).toBe(false);
    set(name, program);
    expect(await mayStartAnother(programsOf(command), env, at)).toBe(true);
    expect(runs(command)).toBe(true);
  });

  it.each([
    ["log.showSignature", "true"],
    ["format.pretty", "%h %G?"],
    ["pretty.mine", "%h %GS"],
    ["branch.sort", "-signature"],
    ["tag.sort", "signature:key"],
    ["log.diffMerges", "remerge"],
    ["core.hooksPath", "/hooks"],
    ["hook.mine.command", "true"],
    ["trace2.normalTarget", "/a/file"],
  ])("is none where git is set to %s %s", async (name, value) => {
    const { at, env, set } = place();
    set(name, value);
    expect(await mayStartAnother(GIT, env, at)).toBe(true);
  });

  it("follows a file their settings lead to", async () => {
    const { at, env, set, program } = place();
    writeFileSync(join(at, "..", "more"), `[diff "x"]\n\ttextconv = ${program}\n`);
    set("include.path", join(at, "..", "more"));
    expect(await mayStartAnother(GIT, env, at)).toBe(true);
  });

  it.each([
    ["GIT_EXTERNAL_DIFF", "git diff"],
    ["GIT_TRACE", ""],
    ["GIT_DIR", ""],
  ])("is none where %s is set", async (name, command) => {
    const { at, env, program, runs } = place();
    expect(await mayStartAnother(GIT, { ...env, [name]: program }, at)).toBe(true);
    if (command !== "") expect(runs(command, { [name]: program })).toBe(true);
  });

  it("is one beside Git LFS as it sets itself up, until a file is marked for it", async () => {
    const { at, env, set } = place();
    set("filter.lfs.clean", "git-lfs clean -- %f");
    set("filter.lfs.process", "git-lfs filter-process");
    set("filter.lfs.required", "true");
    expect(await mayStartAnother(GIT, env, at)).toBe(false);
    writeFileSync(join(at, "sub", ".gitattributes"), "*.txt filter=lfs\n");
    expect(await mayStartAnother(GIT, env, at)).toBe(true);
  });

  it("is none for rg with a settings file of its own", async () => {
    const env = { RIPGREP_CONFIG_PATH: "/a/file" };
    expect(await mayStartAnother(new Set(["rg"]), env, "/")).toBe(true);
    expect(await mayStartAnother(new Set(["grep"]), env, "/")).toBe(false);
  });

  it("is none where git doesn't say", async () => {
    const { at, env } = place();
    expect(await mayStartAnother(GIT, { ...env, PATH: "/nonexistent" }, at)).toBe(true);
  });

  it("reads only the names of the environment that have a say in it", () => {
    const names = ["GIT_DIR", "HOME", "PATH", "XDG_CONFIG_HOME", "RIPGREP_CONFIG_PATH"];
    const other = ["ANTHROPIC_API_KEY", "MY_GIT_TOKEN", "AWS_SECRET_ACCESS_KEY"];
    expect([...names, ...other].filter(isLookName)).toEqual(names);
  });
});

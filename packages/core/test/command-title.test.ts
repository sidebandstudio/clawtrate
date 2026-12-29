// What a command deletes, moves or writes over, read from its text alone (#6585). Every command here
// is only a text: none of them is run.
import { describe, expect, it } from "vitest";
import {
  commandDoes,
  commandTitle,
  foldLineOf,
  jsonTextLength,
  lineOf,
  pastFolder,
  readableOf,
  type ActionCall,
} from "../src/index.ts";
import { MAX_ASKING_CALL_CHARS } from "../src/state-bounds.ts";

const asks = (command: string) => commandTitle(command)?.asks ?? null;
const DELETES = "This deletes files. Check the command.";
const MOVES = "This moves files. Check the command.";
const OVERWRITES = "This overwrites files. Check the command.";

describe("#6585: a command is named by what it does to files", () => {
  it.each([
    ['rm -r "/srv/a b/old_seeds" && echo done', "old_seeds"],
    ["cd /srv/bots && rm --recursive ./old_seeds", "old_seeds"],
    ["sudo /bin/rm -fr -- old_seeds", "old_seeds"],
    ["if [ -d old_seeds ]; then rm -r old_seeds; fi", "old_seeds"],
    ["(cd /srv && rm -r old_seeds) 2>/dev/null", "old_seeds"],
    ["bash -c 'rm -r old_seeds'", "old_seeds"],
    ["\\rm -r old_seeds 2>&1 | tail -3", "old_seeds"],
    ["rm -r 'old notes'", "\u201cold notes\u201d"],
    ["rm -r a\\ b", "\u201ca b\u201d"],
    ["rm -r tmp\u202Egnp", "\u201ctmp[U+202E]gnp\u201d"],
    // No name tells a file from a folder.
    ["rm -rf Makefile", "Makefile"],
    ["rm -rf reports.d", "reports.d"],
    ["rm -rf notes.txt", "notes.txt"],
    ["rm -rf .cache", ".cache"],
  ])(
    "#6585: what may be a folder is named, with all that would go with it: %s",
    (command, name) => {
      expect(commandTitle(command)).toEqual({
        asks: `Delete ${name}, and everything inside if it's a folder?`,
        says: `Delete ${name}, and everything inside if it's a folder`,
      });
    },
  );

  it.each([
    ["rm -rf /srv/old_seeds/", "Delete the folder old_seeds and everything inside?"],
    ["rm -r reports.d/", "Delete the folder reports.d and everything inside?"],
    ["rm -r build/ && rm -r dist/", "Delete 2 folders and everything inside them?"],
    ["rm -r build/ Makefile", "Delete 2 items, and everything inside any folders?"],
    ["rm -r build/ && rm notes.txt", "Delete 2 items, and everything inside any folders?"],
  ])("#6585: a folder is said to be one only where the command shows it: %s", (command, title) =>
    expect(asks(command)).toBe(title),
  );

  it.each([
    ["rm notes.txt", "Delete notes.txt?"],
    ["rm -f -- -notes.txt", "Delete -notes.txt?"],
    ["rm a.txt b.txt c.txt", "Delete 3 items?"],
    ["rm -rf build dist", "Delete 2 items, and everything inside any folders?"],
    ["rmdir empty", "Delete the empty folder empty?"],
    ["git rm -r docs", "Delete docs, and everything inside if it's a folder?"],
    ["mv a.txt b.txt", "Move a.txt to b.txt, replacing any file with the same name?"],
    ["mv a.txt b.txt old/", "Move 2 items to old, replacing any file with the same name?"],
    ["mv a/x.txt b/x.txt", "Move x.txt, replacing any file with the same name?"],
    ["cp a.txt b.txt", "Copy a.txt to b.txt, replacing any file with the same name?"],
    ["echo hi > notes.txt", "Write notes.txt, replacing it if it exists?"],
    ["cat > notes.txt <<'EOF'\nrm -rf /\nEOF", "Write notes.txt, replacing it if it exists?"],
    ["echo hi | tee notes.txt", "Write notes.txt, replacing it if it exists?"],
  ])("#6585: %s", (command, title) => expect(asks(command)).toBe(title));

  it("#6585: says that a command does more than what its title names", () => {
    expect(asks("rm -r build && npm run build")).toBe(
      "Delete build, and everything inside if it's a folder, and run more commands?",
    );
    expect(asks("rm -r build; mv a.txt b.txt")).toBe(
      "Delete build, and everything inside if it's a folder, and run more commands?",
    );
    expect(asks("sort beds.csv > sorted.csv")).toBe(
      "Write sorted.csv, replacing it if it exists, and run more commands?",
    );
  });

  it.each([
    ["rm a.txt && echo hi >> notes.md", "Delete a.txt, and run more commands?"],
    ["rm a.txt 1<> notes.md", "Delete a.txt, and run more commands?"],
    ["rm a.txt 2>> /dev/null", "Delete a.txt?"],
    ["rm a.txt; echo ${X:-$(rm b.txt)}", "Delete 2 items?"],
    ["rm a.txt; echo $(( $(rm b.txt) + 1 ))", "Delete 2 items?"],
    ["rm a.txt; (( $(rm b.txt) > 5 ))", "Delete 2 items?"],
    ["rm a.txt; ((rm b.txt); ls)", "Delete 2 items?"],
    ["echo $((rm b.txt); ls)", "Delete b.txt?"],
    ["rm a.txt; (( n > 5 )) && echo $((1 > 0)) ${X}", "Delete a.txt?"],
    ["cat > notes.txt <<EOF\n$(rm b.txt)\nEOF", "Delete b.txt, and run more commands?"],
    ["cat <<EOF > notes.txt\n`rm b.txt`\nEOF", "Delete b.txt, and run more commands?"],
    ["cat > notes.txt <<EOF\nrm b.txt > c.txt\nEOF", "Write notes.txt, replacing it if it exists?"],
    ...["'EOF'", '"EOF"', "\\EOF", " 'EOF'"].map((end) => [
      `cat > notes.txt <<${end}\n$(rm b.txt)\nEOF`,
      "Write notes.txt, replacing it if it exists?",
    ]),
  ])("#6585: a change inside or beside another one isn't left out: %s", (command, title) =>
    expect(asks(command!)).toBe(title),
  );

  it.each([
    'rm -rf "$DIR"',
    "rm -rf $(cat list)",
    "rm -rf *.log",
    "rm -rf {a,b}",
    "rm -rf .",
    "cd /srv && rm -rf ../..",
    "rm -rf ~",
    "rm -rf /",
    "rm -r tmp && rm -r $OTHER",
    "rm -r C:\\Users\\ada\\tmp",
    'rm -r "C:\\Users\\ada\\tmp"',
    "Remove-Item -Recurse -Force notes",
    "find . -name '*.log' -delete",
    "find . -name '*.log' -exec rm {} +",
    "ls | xargs -n 1 rm",
    "ls | xargs -I {} sh -c 'rm {}'",
    "find . -exec sh -c 'rm \"$1\"' _ {} +",
    "git -C /srv clean -fd",
    "sudo -u ada rm -r notes",
    'for f in a b; do rm "$f"; done',
    'bash -c "rm -r $DIR"',
    "bash <<EOF\nrm -r notes\nEOF",
    "echo $(rm -r $DIR)",
    "rsync -a --delete a/ b/",
    'rm -r notes && echo "never closed',
  ])(
    "#6585: a deletion whose target isn't written out sends the person to the command: %s",
    (command) =>
      expect(commandTitle(command)).toEqual({ asks: DELETES, says: "Delete files", unclear: true }),
  );

  it("#6585: says as much of a move or an overwrite whose target isn't written out", () => {
    for (const command of ["mv *.txt old", "mv notes.txt .", "mv -t old a.txt", "mv a b; mv c d"])
      expect(asks(command)).toBe(MOVES);
    for (const command of ['echo hi > "$OUT"', "truncate -s 0 a.log", "dd if=a of=/dev/disk9"])
      expect(asks(command)).toBe(OVERWRITES);
  });

  it.each([
    "df -h /srv",
    'echo "rm -rf /"',
    "echo 'rm -r notes' # rm -r notes",
    "git commit -m 'rm -r notes'",
    "command -v rm",
    "[[ a > b ]] && ls",
    "if (( n > 5 )); then echo $((1 > 0)); fi",
    "ls | xargs grep rm",
    "echo hi >> notes.txt",
    "ls 2>/dev/null >&2",
    "ls &> /dev/null",
    "git clean -n",
    "git rm --cached notes.txt",
    "docker run --rm alpine",
    "cp -n a.txt b.txt",
    "python3 tidy.py",
    "cat <<EOF\nrm -r notes\nEOF",
    "",
  ])("#6585: says nothing of files where the command doesn't: %s", (command) =>
    expect(commandTitle(command)).toBeNull(),
  );

  it("#6585: a text that is only looked for isn't taken for what a command does", () =>
    expect(asks("grep -rn 'rm -rf' src")).toBe("Run grep src?"));

  it("#6585: no title is longer than the task list keeps, so none loses its end there", () => {
    for (const char of ['"', "a", "\u0301", "\u{1f469}\u200d", "\u540d", "\u202e"]) {
      const name = char.repeat(200);
      const said = { reason: name, botReason: true, folder: "." } as const;
      const long = [`rm -r '${name}'; ls | sh`, `mv '${name}' '${name}b'; ls | sh`];
      for (const command of [...long, `echo > '${name}'; ls | sh`, `cat '/${name}' b`, "cat b"])
        expect(jsonTextLength(commandTitle(command, said)!.asks)).toBeLessThanOrEqual(
          MAX_ASKING_CALL_CHARS,
        );
    }
    const quotes = '"'.repeat(60);
    expect(asks(`mv '${quotes}' '${quotes}b'; ls | sh`)).toBe(MOVES);
  });

  it("#6585: reads a very long or deeply nested command without failing", () => {
    expect(asks(`rm -r notes ${"$(".repeat(5000)}`)).toBe(DELETES);
    expect(asks(`rm ${"a ".repeat(50_000)}`)).toBe("Delete 50000 items?");
    expect(pastFolder(`cd ${"a".repeat(100_000)}`)).toHaveLength(100_003);
  });
});

describe("#6585: a change of folder doesn't hide what a command does", () => {
  it("#6585: leaves out a folder that is written out, and nothing that runs", () => {
    expect(pastFolder('cd "/srv/a b" && python3 count.py')).toBe("python3 count.py");
    expect(pastFolder("cd /srv/a\\ b; cd c\nls")).toBe("ls");
    for (const command of ["cd /srv", 'cd "$(rm -r a)" && ls', "cd /srv || exit; ls", "cdx && ls"])
      expect(pastFolder(command)).toBe(command);
  });

  it("#6585: an action's line names the program after it, and opens to the whole command", () => {
    const command = 'cd "/srv/a b" && python3 count.py';
    const call = {
      ...{ id: "c", name: "exec", args: { command }, status: "returned", startedAt: 0, endedAt: 1 },
      ...{ text: "", isError: false, details: { exitCode: 0 }, commandBearing: true },
    } as unknown as ActionCall;
    expect(lineOf(call)).toMatchObject({ object: "python3", detail: "count.py", command });
    expect(readableOf(call).rows).toContainEqual({ label: "Command", value: command, mono: true });
  });
});

describe("#6585: a command that only reads", () => {
  const FOLDER = "/srv/bots/fern";
  const SHEET = `cd "${FOLDER}" && unzip -p "${FOLDER}/Orders.xlsx" xl/worksheets/sheet1.xml`;
  const SAID = { reason: "Read the sheet in Orders.xlsx", botReason: true } as const;
  const says = (command: string, kept?: Parameters<typeof commandTitle>[1]) =>
    commandTitle(command, kept)?.says ?? null;

  it("#6585: goes by what the bot says of it, in its own folder", () => {
    const title = { asks: SAID.reason, says: SAID.reason, botSays: true };
    expect(commandTitle(SHEET, { ...SAID, folder: FOLDER })).toEqual(title);
    for (const command of [
      "unzip -p Orders.xlsx xl/workbook.xml | head -c 400",
      "ls -la",
      "cd reports && cat ./week.txt 2>/dev/null",
      `/bin/zsh -lc 'cat notes.md'`,
    ])
      expect(commandTitle(command, { ...SAID, folder: "." })).toEqual(title);
  });

  it.each([
    [SHEET, "unzip Orders.xlsx"],
    [`/bin/zsh -lc 'cd ${FOLDER} && cat "${FOLDER}/a b/notes.md"'`, "cat \u201ca b/notes.md\u201d"],
    ["head -n 20 reports/week.txt", "head reports/week.txt"],
    ["cat a.txt b.txt | grep -c x", "cat a.txt and 1 more"],
    ["sed -n '1,40p' notes.md", "sed notes.md"],
    ["echo Sizes; wc -l notes.md", "wc notes.md"],
  ])(
    "#6585: with no words from the bot, goes by its program and its file: %s",
    (command, title) => {
      expect(commandTitle(command, { folder: FOLDER })).toEqual({
        asks: `Run ${title}?`,
        says: title,
      });
    },
  );

  it.each([
    ["cat /etc/hosts", "cat /etc/hosts"],
    ["cat notes.md /etc/hosts", "cat /etc/hosts and 1 more"],
    ["cd /etc && cat hosts", "cat /etc/hosts"],
    ["cd /etc && ls", "ls /etc"],
    ["cat ../wren/notes.md", "cat ../wren/notes.md"],
    ["cat ~/list.txt", "cat ~/list.txt"],
    ["cat //nas.example/list.txt", "cat //nas.example/list.txt"],
    [`cat ${FOLDER}-old/notes.md`, `cat ${FOLDER}-old/notes.md`],
  ])(
    "#6585: a file outside the bot's folder is named whole, whatever the bot says: %s",
    (command, title) => expect(says(command, { ...SAID, folder: FOLDER })).toBe(title),
  );

  it("#6585: an action's line starts at the program, and opens to the whole command", () => {
    const call = {
      ...{ id: "c", name: "exec", args: { command: SHEET }, status: "returned", startedAt: 0 },
      ...{ endedAt: 1, text: "", isError: false, details: { exitCode: 0 }, commandBearing: true },
    } as unknown as ActionCall;
    expect(lineOf(call)).toMatchObject({
      ...{ object: "unzip", detail: SHEET.slice(SHEET.indexOf("-p")), command: SHEET },
    });
    expect(readableOf(call).rows).toContainEqual({ label: "Command", value: SHEET, mono: true });
  });

  it("#6585: the bot's words are no title where it isn't known whose they are or where it starts", () => {
    // Kept by an engine from before it said either.
    expect(says("cat notes.md", { reason: SAID.reason, folder: "." })).toBe("cat notes.md");
    expect(says("cat notes.md", SAID)).toBe("cat notes.md");
    expect(says(SHEET, SAID)).toBe(`unzip ${FOLDER}/Orders.xlsx`);
    expect(says(SHEET)).toBe(`unzip ${FOLDER}/Orders.xlsx`);
    expect(says("ls")).toBeNull();
  });

  it.each([
    ["cat notes.md && rm -r drafts", "Delete drafts, and everything inside if it's a folder"],
    [
      "unzip -p Orders.xlsx x.xml > out.xml",
      "Write out.xml, replacing it if it exists, and run more commands",
    ],
    ["cat notes.md; mv a.txt b.txt", "Move a.txt to b.txt, replacing any file with the same name"],
    ['cat notes.md && rm "$FILE"', "Delete files"],
  ])("#6585: a change comes before words that sound safe: %s", (command, title) =>
    expect(says(command, { ...SAID, folder: "." })).toBe(title),
  );

  it.each([
    "cat notes.md >> all.md",
    "cat < notes.md",
    "cat notes.md && python3 tidy.py",
    "cat notes.md && npm publish",
    "unzip Orders.xlsx",
    "unzip -o -p Orders.xlsx",
    "unzip Orders.xlsx -p x.xml",
    "sed -i s/a/b/ notes.md",
    "sed -n 'w out.txt' notes.md",
    "rg --pre ./run word notes.md",
    "./cat notes.md",
    "cat() { npm publish; }; cat notes.md",
    'cat "$FILE"',
    "cat *.md",
    "cat $(npm publish)",
    "cd - && cat notes.md",
    "(cd /etc; cat hosts); cat notes.md",
    "PAGER=./run cat notes.md",
    "cat <<EOF\nhi\nEOF",
    'cat notes.md && echo "never closed',
  ])("#6585: the bot's words are no title for a command that may do more: %s", (command) =>
    expect(commandTitle(command, { ...SAID, folder: "." })).toBeNull(),
  );
});

describe("#6643: what a command's row says of it", () => {
  const FOLDER = "/srv/bots/fern";
  const SAID = "Read the sheet in Orders.xlsx";
  const row = (command: string, does: object | null, more: object = {}, quiet = false) => {
    const line = lineOf(
      {
        ...{ id: "c", name: "exec", args: { command, ...(does && { does }) } },
        ...{ status: "returned", startedAt: 0, endedAt: 1, text: "", isError: false },
        ...{ details: { exitCode: 0 }, commandBearing: true, ...more },
      } as unknown as ActionCall,
      { quiet },
    );
    return [line.verb, line.object, line.detail].filter(Boolean).join(" ");
  };

  it("#6643: the bot's words need its folder and a place that is known", () => {
    const of = (command: string, given: Parameters<typeof commandDoes>[1]) =>
      commandDoes(command, { said: SAID, ...given })?.said;
    expect(of(`cat ${FOLDER}/a.md`, { folder: FOLDER })).toBe(SAID);
    expect(of("cat a.md", { folder: FOLDER, start: FOLDER })).toBe(SAID);
    expect(of("cat a.md", { folder: FOLDER, start: `${FOLDER}/north` })).toBe(SAID);
    expect(of("ls", { folder: FOLDER, start: FOLDER })).toBe(SAID);
    for (const [command, given] of [
      ["cat a.md", { folder: FOLDER }],
      [`cat ${FOLDER}/a.md`, {}],
      ["cat a.md", { folder: FOLDER, start: "/srv/old" }],
      [`cat ${FOLDER}/a.md b.md`, { folder: FOLDER }],
      [`cat ${FOLDER}-old/a.md`, { folder: FOLDER }],
      [`cat ${FOLDER}/../wren/a.md`, { folder: FOLDER }],
      [`cd /etc && cat hosts`, { folder: FOLDER, start: FOLDER }],
      [`cat ${FOLDER}/a.md && npm publish`, { folder: FOLDER }],
    ] as const)
      expect(of(command, given), command).toBeUndefined();
  });

  it.each([
    `cd ${FOLDER} && rm a.md`,
    `cat ${FOLDER}/a.md; rm a.md`,
    `cat ${FOLDER}/a.md && sh -c "rm a.md"`,
    `cat ${FOLDER}/a.md | xargs rm`,
    `cd ${FOLDER} && mv a.md b.md`,
    `cat ${FOLDER}/a.md > b.md`,
    `find ${FOLDER} -name '*.md' -delete`,
  ])(
    "#6643: no words of the bot's stand over a deletion, a move or an overwrite: %s",
    (command) => {
      const does = commandDoes(command, { said: SAID, folder: FOLDER, start: FOLDER })!;
      expect(does.changes).toMatch(/^(Delete|Move|Write|Overwrite) /);
      expect(does).not.toHaveProperty("said");
      expect(row(command, does)).toMatch(/^Ran: (Delete|Move|Write|Overwrite) /);
    },
  );

  it("#6643: what it changes is named by its folder too, so two files of one name are told apart", () => {
    const of = (command: string, start?: string) =>
      commandDoes(command, { said: SAID, folder: FOLDER, ...(start && { start }) });
    for (const [command, changes, start] of [
      [`rm ${FOLDER}/a.md`, "Delete a.md"],
      [`rm ${FOLDER}/north/a.md`, "Delete north/a.md"],
      [`rm ${FOLDER}/south/a.md`, "Delete south/a.md"],
      ["rm /srv/old/a.md", "Delete /srv/old/a.md"],
      [`rm ${FOLDER}/../wren/a.md`, `Delete ${FOLDER}/../wren/a.md`],
      ["rm ~/a.md", "Delete ~/a.md"],
      [`rm -r ${FOLDER}/`, `Delete the folder ${FOLDER} and everything inside`],
      ["cd /srv/old && rm a.md", "Delete /srv/old/a.md"],
      ["cd north && rm a.md", "Delete north/a.md"],
      [`cd ${FOLDER} && cd south && rm a.md`, "Delete south/a.md"],
      ["rm a.md", "Delete /srv/old/a.md", "/srv/old"],
      ["/bin/zsh -lc 'cd north && rm a.md'", "Delete north/a.md", FOLDER],
      [
        "mv north/a.md south/a.md",
        "Move north/a.md to south/a.md, replacing any file with the same name",
      ],
      ["cat a.md > /srv/old/a.md", "Write /srv/old/a.md, replacing it if it exists"],
    ] as const)
      expect(of(command, start), command).toEqual({ changes });
    // A request's own title is as it was.
    expect(commandTitle("rm /srv/old/a.md")).toEqual({ asks: "Delete a.md?", says: "Delete a.md" });
  });

  it("#6643: where the folder of what it changes can't be told, the command stands beside it", () => {
    for (const command of [
      "cat b.md; cd /srv/old; rm a.md",
      'cd "$OLD" && rm a.md',
      "git -C /srv/old rm a.md",
      "bash -c 'cat b.md; cd /srv/old; rm a.md'",
    ]) {
      const does = commandDoes(command, { said: SAID, folder: FOLDER, start: FOLDER });
      expect(does, command).toEqual({ changes: "Delete a.md", unclear: true });
      expect(row(command, does)).toBe(`Ran: Delete a.md ${pastFolder(command)}`);
    }
    // A whole path is known wherever the command goes.
    expect(commandDoes("cat b.md; cd /srv; rm /srv/old/a.md", { folder: FOLDER })).toEqual({
      changes: "Delete /srv/old/a.md",
    });
  });

  it("#6643: in every state a row still says what the command deletes, beside the reason it failed", () => {
    const command = `cat ${FOLDER}/a.md && rm b.md`;
    const does = commandDoes(command, { folder: FOLDER });
    const states: [string, object][] = [
      ["Running: Delete b.md", { status: "running", endedAt: null, text: null, details: null }],
      ["Couldn't run: Delete b.md No such file", { isError: true, text: "No such file" }],
      ["Stopped: Delete b.md", { status: "stopped", text: null, details: null }],
      ["No result: Delete b.md", { status: "unreturned", text: null, details: null }],
    ];
    for (const [says, more] of states) expect(row(command, does, more)).toBe(says);
    // One the engine says nothing of is as it was.
    expect(row(command, null)).toBe(`Ran cat ${FOLDER}/a.md && rm b.md`);
  });

  it("#6643: a read that failed names its program and why, not the bot's words as done", () => {
    const does = commandDoes(`cat ${FOLDER}/Orders.xlsx`, { said: SAID, folder: FOLDER });
    expect(row("x", does, { isError: true, text: "No such file" })).toBe(
      "Couldn't run cat No such file",
    );
  });

  it("#6643: the first of the bot's words stands as the row's verb, and a long one leaves none lost", () => {
    const line = (said: string) => {
      const args = { command: "cat a.md", does: { reads: "cat a.md", said } };
      const { verb, object, detail, title } = lineOf({
        ...{ id: "c", name: "exec", args, status: "returned", startedAt: 0, endedAt: 1 },
        ...{ text: "", isError: false, details: { exitCode: 0 }, commandBearing: true },
      } as unknown as ActionCall);
      return [verb, object, detail, title];
    };
    expect(line("Read a.md")).toEqual(["Read", "a.md", "", "Read a.md"]);
    expect(line("Look")).toEqual(["Look", "", "a.md", "Look · a.md"]);
    const long = "\u8aad".repeat(40);
    expect(line(long)).toEqual(["", long, "a.md", `${long} · a.md`]);
  });

  it("#6643: commands in a row are named by what each reads or changes", () => {
    const call = (id: string, command: string) =>
      ({
        ...{ id, name: "exec", args: { command, does: commandDoes(command) } },
        ...{ status: "returned", startedAt: 0, endedAt: 1, text: "", isError: false },
        ...{ details: { exitCode: 0 }, commandBearing: true },
      }) as unknown as ActionCall;
    const fold = foldLineOf([call("a", "cat -n a.md"), call("b", "cat a.md; rm b.md")]);
    expect(fold.detail).toBe("cat, Delete b.md");
  });

  it("#6643: with commands hidden a row says none of it", () => {
    for (const command of [`cat ${FOLDER}/a.md`, "rm a.md"]) {
      const does = commandDoes(command, { said: SAID, folder: FOLDER });
      expect(row(command, does, {}, true)).toBe("Ran a command");
      // Nor does its name, its tooltip, its details or a group of them, running or done.
      for (const more of [{}, { status: "running", endedAt: null, details: null }]) {
        const call = {
          ...{ id: "c", name: "exec", args: { command, does }, status: "returned", startedAt: 0 },
          ...{ endedAt: 1, text: "", isError: false, details: { exitCode: 0 }, ...more },
        } as unknown as ActionCall;
        const quiet = { quiet: true };
        const all = [lineOf(call, quiet), readableOf(call, quiet), foldLineOf([call, call], quiet)];
        expect(JSON.stringify(all)).not.toMatch(/fern|a\.md|cat|rm |Delete|Orders/);
      }
    }
  });
});

describe("#6653: a read outside the bot's folder stays in the title", () => {
  const FERN = "/work/fern";
  const DRIVE = String.raw`D:\bots\fern`;
  const SAID = { reason: "Read the notes", botReason: true } as const;
  const title = (command: string, folder: string) => commandTitle(command, { ...SAID, folder });

  it.each([
    [String.raw`cat "D:\Public\example.txt"`, String.raw`cat “D:\Public\example.txt”`],
    ["cat D:/Public/example.txt", "cat “D:/Public/example.txt”"],
    ["cat 'd:example.txt'", "cat “d:example.txt”"],
    [String.raw`cat "\Public\example.txt"`, String.raw`cat “\Public\example.txt”`],
    [String.raw`cat "\\nas\share\list.txt"`, String.raw`cat “\nas\share\list.txt”`],
    [String.raw`cat "..\wren\notes.md"`, String.raw`cat “..\wren\notes.md”`],
    [String.raw`cat "drafts\..\..\wren\notes.md"`, String.raw`cat “drafts\..\..\wren\notes.md”`],
    [String.raw`cd "D:\Public" && ls`, String.raw`ls “D:\Public”`],
    [String.raw`cd drafts && cat "D:\Public\a.txt"`, String.raw`cat “D:\Public\a.txt”`],
    [String.raw`cat notes.md "D:\Public\a.txt"`, String.raw`cat “D:\Public\a.txt” and 1 more`],
  ])("#6653: a path on a drive isn't taken for one in the bot's folder: %s", (command, says) => {
    expect(title(command, ".")).toEqual({ asks: `Run ${says}?`, says });
  });

  it("#6653: a path on a drive is the bot's own only under its folder, whole", () => {
    for (const command of [
      String.raw`cat "D:\bots\fern\notes.md"`,
      String.raw`cd "D:\bots\fern" && ls && cat "drafts\week.md"`,
      String.raw`ls 'D:\bots\fern\'; cat 'D:/bots/fern/notes.md'`,
    ])
      expect(title(command, DRIVE), command).toMatchObject({ says: SAID.reason, botSays: true });
    for (const place of [
      String.raw`D:\bots\fern-old\notes.md`,
      String.raw`D:\bots\fern\..\wren\notes.md`,
      String.raw`C:\bots\fern\notes.md`,
    ])
      expect(title(`cat "${place}"`, DRIVE)?.says).toBe(`cat “${place}”`);
    expect(commandTitle(String.raw`cat "D:\bots\fern\notes.md"`, { folder: DRIVE })?.says).toBe(
      "cat notes.md",
    );
  });

  it.each([
    [`cd /work/other && ls && cat ${FERN}/notes.md`, "ls /work/other and 1 more"],
    [`cd /work/other && cat ${FERN}/notes.md && ls -la`, "ls /work/other and 1 more"],
    [`cd /work/other && cat ${FERN}/notes.md | ls`, "ls /work/other and 1 more"],
    [`cd /work/other && rg spring; cat ${FERN}/notes.md`, "rg /work/other and 1 more"],
    [`cd /work/other && cat ${FERN}/notes.md || rg spring`, "rg /work/other and 1 more"],
    [`cd /work/other && cat ${FERN}/notes.md | grep -rn spring`, "grep /work/other and 1 more"],
    [`cd ../other && ls && cat ${FERN}/notes.md`, "ls ../other and 1 more"],
    [`/bin/zsh -lc 'cd /work/other && ls && cat ${FERN}/notes.md'`, "ls /work/other and 1 more"],
  ])(
    "#6653: the folder a command lists or searches counts beside the file it names: %s",
    (command, says) => {
      expect(title(command, FERN)).toEqual({ asks: `Run ${says}?`, says });
    },
  );

  it("#6653: a program that is given another one's words reads no folder", () => {
    for (const command of [
      `cd /work/other && cat ${FERN}/notes.md | grep spring`,
      `cd /work/other && cat ${FERN}/notes.md |\n  rg spring | head -n 3`,
      `cd /work/other && cat ${FERN}/notes.md | (grep spring)`,
    ])
      expect(title(command, FERN), command).toMatchObject({ says: SAID.reason, botSays: true });
  });

  it("#6653: a listing of the bot's own folder leaves its title as the bot's words, or its file's", () => {
    const command = `cd ${FERN} && ls && cat notes.md`;
    expect(title(command, FERN)).toMatchObject({ says: SAID.reason, botSays: true });
    expect(commandTitle(command, { folder: FERN })?.says).toBe("cat notes.md and 1 more");
    expect(commandTitle("ls", { folder: "." })).toBeNull();
  });
});

describe("#6923: a file reached from the top folder", () => {
  const FERN = "/work/fern";
  const said = "Read the notes";
  it.each([
    ["cd / && cat a.md", "cat /a.md"],
    ["cd / && cat ./a.md", "cat /a.md"],
    ["cd /. && cat a.md", "cat /a.md"],
    ["cd / && cd srv && cat a.md", "cat /srv/a.md"],
    ["cd / && ls", "ls /"],
    ["cd / && ls .", "ls /"],
    ["cat /./a.md", "cat /a.md"],
    // Two slashes at its start are a computer on the network.
    ["cat //nas/share/a.md", "cat //nas/share/a.md"],
    ["cd //nas/share && cat a.md", "cat //nas/share/a.md"],
    ["cd D:/ && cat a.md", "cat \u201cD:/a.md\u201d"],
    ["cd D: && cat a.md", "cat \u201cD:a.md\u201d"],
  ])("#6923: a read has one slash, in the request and the row: %s", (command, says) => {
    expect(commandTitle(command, { reason: said, botReason: true, folder: FERN })).toEqual({
      ...{ asks: `Run ${says}?`, says },
    });
    expect(commandDoes(command, { said, folder: FERN, start: FERN })).toEqual({ reads: says });
  });

  it.each([
    ["cd / && rm a.md", { changes: "Delete /a.md" }],
    ["cd / && rm ./a.md", { changes: "Delete /a.md" }],
    ["cd //nas/share && rm a.md", { changes: "Delete //nas/share/a.md" }],
    ["cd D:/ && rm a.md", { changes: "Delete \u201cD:/a.md\u201d" }],
    ["cd / && rm work/fern/a.md", { changes: "Delete a.md" }],
    ["cd / && rm work/fernery/a.md", { changes: "Delete /work/fernery/a.md" }],
    ["cd / && rm ../a.md", { changes: "Delete /../a.md" }],
    ["cd D: && rm a.md", { changes: "Delete \u201cD:a.md\u201d", unclear: true }],
  ])("#6923: a change has one slash in its row: %s", (command, row) => {
    expect(commandDoes(command, { folder: FERN, start: FERN })).toEqual(row);
  });
});

describe("#6653: the row of a command that ran on a drive or left the bot's folder", () => {
  const FERN = "/work/fern";
  const DRIVE = String.raw`D:\bots\fern`;
  const said = "Read the notes";
  const does = (command: string, folder: string, start?: string) =>
    commandDoes(command, { said, folder, ...(start && { start }) });

  it("#6653: one that starts in the bot's folder on a drive is named from that folder", () => {
    for (const start of [DRIVE, "D:/bots/fern", `${DRIVE}\\`]) {
      expect(does("cat notes.md", DRIVE, start), start).toEqual({ reads: "cat notes.md", said });
      expect(does("cd drafts && cat week.md", DRIVE, start), start).toEqual({
        ...{ reads: "cat drafts/week.md", said },
      });
      expect(does("ls", DRIVE, start), start).toEqual({ said });
      expect(does("rm notes.md", DRIVE, start), start).toEqual({ changes: "Delete notes.md" });
      expect(does("cd drafts && rm week.md", DRIVE, start), start).toEqual({
        changes: "Delete drafts/week.md",
      });
    }
  });

  it.each([
    ["cat a.md", String.raw`D:\Public`, { reads: String.raw`cat “D:\Public/a.md”` }],
    [String.raw`cd 'D:\' && rm a.md`, DRIVE, { changes: String.raw`Delete “D:\a.md”` }],
    ["ls", String.raw`D:\Public`, { reads: String.raw`ls “D:\Public”` }],
    ["cat a.md", String.raw`D:\bots\fern-old`, { reads: String.raw`cat “D:\bots\fern-old/a.md”` }],
    ["cat a.md", String.raw`C:\bots\fern`, { reads: String.raw`cat “C:\bots\fern/a.md”` }],
    ["cat ../wren/a.md", DRIVE, { reads: String.raw`cat “D:\bots\fern/../wren/a.md”` }],
    [String.raw`cd "D:\Public" && cat a.md`, DRIVE, { reads: String.raw`cat “D:\Public/a.md”` }],
    ["rm a.md", String.raw`D:\Public`, { changes: String.raw`Delete “D:\Public/a.md”` }],
    ["rm a.md", String.raw`C:\bots\fern`, { changes: String.raw`Delete “C:\bots\fern/a.md”` }],
    ["rm ../wren/a.md", DRIVE, { changes: String.raw`Delete “D:\bots\fern/../wren/a.md”` }],
    [
      String.raw`cd "D:\Public" && rm a.md`,
      DRIVE,
      { changes: String.raw`Delete “D:\Public/a.md”` },
    ],
    [
      "cat notes.md > a.md",
      String.raw`D:\Public`,
      { changes: String.raw`Write “D:\Public/a.md”, replacing it if it exists` },
    ],
  ])(
    "#6653: outside that folder its place is whole, without the bot's words: %s from %s",
    (command, start, row) => expect(does(command, DRIVE, start)).toEqual(row),
  );

  // "D:" alone is wherever that drive was left, and so is every folder gone to from there.
  it.each([
    ["cd D: && rm a.md", "D:a.md"],
    ["cd D: && cd drafts && rm a.md", "D:drafts/a.md"],
    ["cd D: && cd bots/fern && rm a.md", "D:bots/fern/a.md"],
    ["cd D: && cd bots && cd fern && rm a.md", "D:bots/fern/a.md"],
    [String.raw`cd D: && cd 'bots\fern' && rm a.md`, String.raw`D:bots\fern/a.md`],
    ["cd d:drafts && cd week && rm a.md", "d:drafts/week/a.md"],
    ["bash -c 'cd D: && cd bots/fern && rm a.md'", "D:bots/fern/a.md"],
    [String.raw`cd D: && cd '\bots\fern' && rm a.md`, String.raw`\bots\fern/a.md`],
  ])(
    "#6653: where on a drive a change is can't be told, the command stands beside it: %s",
    (command, place) => {
      for (const start of [undefined, FERN, DRIVE])
        expect(does(command, DRIVE, start), String(start)).toEqual({
          ...{ changes: `Delete \u201c${place}\u201d`, unclear: true },
        });
    },
  );

  it("#6653: a change to a path that starts at a drive has the command beside it", () => {
    expect(does(String.raw`rm "D:\Public\a.md"`, DRIVE)).toEqual({
      ...{ changes: "Delete files", unclear: true },
    });
  });

  it("#6653: a whole path after a drive alone says again where a change is", () => {
    for (const [command, changes] of [
      [String.raw`cd D: && cd "D:\Public" && rm a.md`, String.raw`Delete “D:\Public/a.md”`],
      [String.raw`cd D: && cd drafts && cd 'D:\bots\fern' && rm a.md`, "Delete a.md"],
      ["cd D: && cd D:/bots/fern && cd drafts && rm a.md", "Delete drafts/a.md"],
      ["cd D: && cd drafts && cd /srv/old && rm a.md", "Delete /srv/old/a.md"],
      ["cd D: && cd drafts && rm /srv/old/a.md", "Delete /srv/old/a.md"],
    ] as const)
      expect(does(command, DRIVE), command).toEqual({ changes });
  });

  // Unlike "D:", "D:/" says where: the top of that drive.
  it.each([
    ["cd D:/ && rm a.md", { changes: "Delete \u201cD:/a.md\u201d" }],
    ["cd D:/. && rm a.md", { changes: "Delete \u201cD:/a.md\u201d" }],
    ["cd D:/ && cd drafts && rm a.md", { changes: "Delete \u201cD:/drafts/a.md\u201d" }],
    ["cd D: && cd D:/ && rm a.md", { changes: "Delete \u201cD:/a.md\u201d" }],
    ["bash -c 'cd D:/ && rm a.md'", { changes: "Delete \u201cD:/a.md\u201d" }],
    ["cd D:/ && cat a.md", { reads: "cat \u201cD:/a.md\u201d" }],
    ["cd D:/ && ls", { reads: "ls \u201cD:/\u201d" }],
    ["ls D:/", { reads: "ls \u201cD:/\u201d" }],
    ["cd D:/ && cd bots/fern && rm a.md", { changes: "Delete a.md" }],
    ["cd D:/ && cat bots/fern/notes.md", { reads: "cat notes.md", said }],
  ])("#6653: the top of a drive is a place that is known: %s", (command, row) => {
    for (const start of [undefined, FERN, DRIVE])
      expect(does(command, DRIVE, start), String(start)).toEqual(row);
  });

  it("#6653: a read after a drive alone isn't taken for one in the bot's folder", () => {
    for (const command of [
      "cd D: && cat bots/fern/notes.md",
      "cd D: && cd bots/fern && cat notes.md",
    ]) {
      const says = "cat “D:bots/fern/notes.md”";
      expect(does(command, DRIVE), command).toEqual({ reads: says });
      expect(commandTitle(command, { reason: said, botReason: true, folder: DRIVE })).toEqual({
        ...{ asks: `Run ${says}?`, says },
      });
    }
  });

  it("#6653: another folder it lists or searches is in the row, never under the bot's words", () => {
    for (const [command, reads] of [
      [`cd /work/other && ls && cat ${FERN}/notes.md`, "ls /work/other and 1 more"],
      [`cd /work/other && cat ${FERN}/notes.md; rg spring`, "rg /work/other and 1 more"],
    ] as const)
      expect(does(command, FERN, FERN), command).toEqual({ reads });
    expect(does(`ls && cat ${FERN}/notes.md`, FERN, "/work/other")).toEqual({
      reads: "ls /work/other and 1 more",
    });
    // Where it starts isn't known, so what it lists may be anywhere.
    expect(does(`ls && cat ${FERN}/notes.md`, FERN)).not.toHaveProperty("said");
    // The bot's own folder, or another command's words, leave the bot's words and the file's name.
    expect(does("ls && cat notes.md", FERN, FERN)).toEqual({
      reads: "cat notes.md and 1 more",
      said,
    });
    expect(does(`cat ${FERN}/notes.md | grep spring`, FERN)).toEqual({
      reads: "cat notes.md",
      said,
    });
  });
});

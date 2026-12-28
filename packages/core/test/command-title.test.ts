// What a command deletes, moves or writes over, read from its text alone (#6585). Every command here
// is only a text: none of them is run.
import { describe, expect, it } from "vitest";
import { commandTitle, lineOf, pastFolder, readableOf, type ActionCall } from "../src/index.ts";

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
    "grep -rn 'rm -rf' src",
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

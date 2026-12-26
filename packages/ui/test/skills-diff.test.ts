// What Settings › Skills says differs between two skills of one name. Every skill is made up.
import type { SkillFiles } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { skillDiff } from "../src/settings/skills-diff.ts";
import { SKILLS_WORDS as W } from "../src/settings/skills-words.ts";

const SIDES = { left: W.theShared, right: W.whose("Wren") };
const file = (
  path: string,
  text: string | null,
  more: { executable?: boolean; hash?: string } = {},
) => ({
  ...{ path, text, executable: false, hash: String(text), ...more },
});
const skill = (
  text: string,
  {
    files = [],
    hash = text,
    ...more
  }: Partial<SkillFiles> & Partial<NonNullable<SkillFiles["main"]>> = {},
): SkillFiles => ({
  hash,
  main: { description: "Reads the tide.", text, rest: "", head: "", executable: false, ...more },
  files,
});
const diff = (left: SkillFiles, right: SkillFiles) => skillDiff(left, right, SIDES);
const lines = (rows: ReturnType<typeof diff>["parts"][number]["rows"]) =>
  rows?.map((row) => `${{ same: " ", removed: "-", added: "+" }[row.kind]}${row.text}`);

describe("what's different between two skills", () => {
  it("#4321: a step put between two is one line added, though those after it have new numbers", () => {
    const { parts, runs } = diff(
      skill("1. Ask where.\n2. Read the table.\n\nSay when.\n"),
      skill("1. Ask where.\n2. Ask when.\n3. Read the table.\n\nSay when.\n"),
    );
    expect(parts.map((part) => part.title)).toEqual([W.instructions]);
    expect(lines(parts[0]!.rows)).toEqual([
      ...[" 1. Ask where.", "+2. Ask when.", " 3. Read the table.", " Say when."],
    ]);
    expect(runs).toBeNull();
    // The new number is what would be taken, so it isn't left unsaid.
    expect(parts[0]!.notes).toEqual([W.numbersToo]);
  });

  it("#4321: lines that differ only in their list number or in spacing are said to, and no others", () => {
    const notes = (left: string, right: string) =>
      diff(skill(left), skill(right)).parts.map((part) => [part.rows === null, part.notes]);
    expect(notes("0. Ask.\n1. Read.", "1. Ask.\n2. Read.")).toEqual([[true, [W.numbersOnly]]]);
    expect(notes("Ask.\nRead.", "Ask.\n\nRead.")).toEqual([[true, [W.numbersOnly]]]);
    expect(notes("Ask.\nRead.", "Ask.  \nRead.")).toEqual([[true, [W.numbersOnly]]]);
    expect(notes("Ask.  \nRead.", "Ask.\nWrite.")).toEqual([[false, [W.numbersToo]]]);
    expect(notes("Ask.\nRead.", "Ask.\nWrite.")).toEqual([[false, []]]);
  });

  it("#4321: letter case, quotes, a hidden character and a number that is no list's are drawn as changed", () => {
    const drawn = (left: string, right: string) => {
      const [part] = diff(skill(left), skill(right)).parts;
      expect(part!.notes).toEqual([]);
      return lines(part!.rows)!.filter((line) => !line.startsWith(" "));
    };
    for (const [left, right] of [
      ["Ask Wren.", "Ask wren."],
      ['Say "yes".', "Say “yes”."],
      ["Say it's on.", "Say it’s on."],
      ["Ask.", "Ask.\u200b"],
      ["Ask.", "Ask.\u00a0"],
      ["Ask.", "\ufeffAsk."],
      ["  Ask.", "Ask."],
      ["30. June is the last day.", "31. June is the last day."],
    ] as const)
      expect(drawn(left, right)).toEqual([`-${left}`, `+${right}`]);
    // Not the next number of the list before it either.
    const steps = "1. Ask.\n2. Read.\n\n";
    const days = drawn(`${steps}7. May it is.`, `${steps}9. May it is.`);
    expect(days).toEqual(["-7. May it is.", "+9. May it is."]);
    // A line of nothing but a hidden character isn't an empty one.
    expect(drawn("Ask.", "Ask.\n\u200b")).toEqual(["+\u200b"]);
  });

  it("#6067: a byte order mark before the header adds no settings change to an edit", () => {
    const head = '---\nname: tide\ndescription: "Reads the tide."\n---\n\n';
    const marked = "\ufeff" + head.replaceAll("\n", "\r\n");
    const shared = skill("Ask which harbor.\r\n", { head: marked });
    const copy = skill("Ask which day.\n", { head });
    const { parts, runs } = diff(shared, copy);
    expect(parts.map((part) => part.title)).toEqual([W.instructions]);
    expect(lines(parts[0]!.rows)).toEqual(["-Ask which harbor.\r", "+Ask which day."]);
    expect(runs).toBeNull();
  });

  it("#4321: how a description is written, a name, a script's carriage return and a SKILL.md that can be run aren't called spacing", () => {
    const headed = (hash: string, line: string) =>
      skill("Same.", { hash, head: `---\nname: tide\ndescription: ${line}\n---\n\n` });
    const plain = headed("1", "Reads the tide.");
    const [quoted] = diff(plain, headed("2", '"Reads the tide."')).parts;
    expect(quoted!.title).toBe(W.settings);
    expect(lines(quoted!.rows)).toContain('+description: "Reads the tide."');
    expect(diff(plain, headed("3", "  Reads the tide. ")).parts).toEqual([]);

    const [name] = diff(
      skill("Same.", { rest: "name: tide" }),
      skill("Same.", { rest: "name: Tide" }),
    ).parts;
    expect(lines(name!.rows)).toEqual(["-name: tide", "+name: Tide"]);

    const [script] = diff(
      skill("Same.", { files: [file("a.sh", "one\ntwo\nthree\n")] }),
      skill("Same.", { files: [file("a.sh", "one\r\ntwo\nfour\n")] }),
    ).parts;
    expect(lines(script!.rows)).toEqual(["-one", "+one\r", " two", "-three", "+four"]);

    const run = diff(skill("Same."), skill("Same.", { executable: true }));
    expect(run.parts).toMatchObject([{ title: "SKILL.md", notes: [W.runsOnlyIn(SIDES.right)] }]);
  });

  it("#4321: a script that differs, one only one of them has and one that can't be shown are each there", () => {
    const run = { executable: true };
    const { parts, runs } = diff(
      skill("Same.", {
        files: [file("a.sh", "one\n", run), file("b.md", "b"), file("c.bin", null, { hash: "1" })],
      }),
      skill("Same.", {
        files: [file("a.sh", "two\n", run), file("c.bin", null, { hash: "2" }), file("d.txt", "")],
      }),
    );
    expect(parts.map((part) => [part.title, part.notes])).toEqual([
      [W.file("a.sh", true), []],
      ["b.md", [W.onlyIn(SIDES.left)]],
      ["c.bin", [W.cantShow]],
      ["d.txt", [W.onlyIn(SIDES.right)]],
    ]);
    expect(lines(parts[0]!.rows)).toEqual(["-one", "+two"]);
    expect(runs).toBe("script");
  });

  it("#4321: what a skill's front matter says beside its words, and who may run a file, is never left out", () => {
    const { parts, runs } = diff(skill("Same."), skill("Same.", { rest: "allowed-tools: Bash" }));
    expect(parts.map((part) => [part.title, lines(part.rows)])).toEqual([
      [W.settings, ["+allowed-tools: Bash"]],
    ]);
    expect(runs).toBe("settings");
    const ran = diff(
      skill("Same.", { files: [file("a.sh", "one")] }),
      skill("Same.", { files: [file("a.sh", "one", { executable: true })] }),
    );
    expect(ran.parts).toMatchObject([{ rows: null, notes: [W.runsOnlyIn(SIDES.right)] }]);
    expect(ran.runs).toBe("script");
  });

  it("#4321: the same words written another way are no difference to read, and a line mostly changed is marked whole", () => {
    const { parts, same } = diff(skill("Ask.\nRead."), skill("Ask.\r\nRead.\r\n"));
    expect([parts, same]).toEqual([[], false]);
    const [part] = diff(skill("Ask which harbor."), skill("Read every table twice.")).parts;
    expect(part!.rows!.every((row) => row.kind !== "same" && row.parts === null)).toBe(true);
    const [word] = diff(skill("Ask which harbor."), skill("Ask which day.")).parts;
    expect(word!.rows).toMatchObject([
      { parts: [{ text: "Ask which ", changed: false }, { text: "harbor", changed: true }, {}] },
      { parts: [{ changed: false }, { text: "day", changed: true }, {}] },
    ]);
  });
});

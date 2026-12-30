// Two calls in one turn whose Forgot rows read the same, from the scripted agent to the app and back.
import { forgottenItem, parseBridgeCommand } from "@clawtrate/core";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const forget = (id: string, item: string, scope = "bot") =>
  ({ type: "tool", id, tool: "forget", input: { scope, item } }) as const;

async function setUp(first: string, second: string, scope = "bot") {
  const server = await engine([
    [forget("one", first), forget("two", second, scope), { type: "say", pieces: ["Done."] }],
  ]);
  const me = await peer(server.address);
  const botId = await bot(me);
  const file = join(server.home, "bots", botId, "MEMORY.md");
  const archive = join(server.home, "bots", botId, "archive/memory.md");
  const at = stamp(me.client);
  const run = async (content: string) => {
    writeFileSync(file, content);
    const { key } = await me.apply({
      type: "createTask",
      botId,
      text: "Forget both.",
      label: null,
    });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    const state = me.client.state;
    const done = state.transcripts[key]!.runs[0]!;
    const commands = done.steps
      .filter((step) => step.engineTool === "forget")
      .map((step) => {
        const item = forgottenItem(step, done.id, key, state);
        expect(item).not.toBeNull();
        return { type: "undoForgottenMemory", ...item!, stamp: at } as const;
      });
    expect(commands).toHaveLength(2);
    expect(commands[0]!.text).toBe(commands[1]!.text);
    return (index: number) => me.apply(parseBridgeCommand(commands[index]));
  };
  return {
    run,
    file: () => readFileSync(file, "utf8"),
    bytes: () => readFileSync(file),
    edit: (text: string) => writeFileSync(file, text),
    archive: () => readFileSync(archive, "utf8"),
    change: (text: string) => writeFileSync(archive, text),
    profile: () => readFileSync(join(server.home, "profile", "USER.md"), "utf8"),
    add: (text: string) => me.apply({ type: "addProfileItem", text, stamp: at }),
  };
}

it.each([0, 1])(
  "#6429: either Forgot row can go first and puts back just its own link (%i)",
  async (index) => {
    // Each by its link: two with one name are forgotten only by their address.
    const e = await setUp("[Hall](https://example.com/a)", "[Hall](https://example.com/b)");
    const one = "- [Hall](https://example.com/a)\n";
    const two = "* [Hall](https://example.com/b)";
    const between = "- Take the train.\n";
    const undo = await e.run(one + between + two);
    expect(e.file()).toBe(between);
    await undo(index);
    expect(e.file()).toBe(index === 0 ? one + between : between + two);
    expect(e.archive()).not.toContain(index === 0 ? "/a)" : "/b)");
    expect(e.archive()).toContain(index === 0 ? "/b)" : "/a)");
    await expect(undo(index)).rejects.toThrow("That memory is no longer in the archive.");
    await undo(1 - index);
    expect(e.file()).toBe(one + between + two);
    expect(e.archive()).not.toContain("<!-- archived");
  },
);

it("#6429: the row says the file changed when Undo cannot find the old place", async () => {
  const e = await setUp("Hall", "Hall");
  const undo = await e.run("- First.\n- Hall\n- Hall\n- Last.\n");
  const archive = e.archive();
  e.edit("- A new note.\n");
  await expect(undo(1)).rejects.toThrow("This file changed since it was read.");
  expect(e.archive()).toBe(archive);
  expect(e.file()).toBe("- A new note.\n");
});

it("#6429: two cut titles with a literal ellipsis put back the right bot and profile notes", async () => {
  const start = "See the … map of the new station and the entrances to the platforms";
  const first = `${start} on the left.`;
  const second = `${start} on the right.`;
  const e = await setUp(first, second, "personal");
  await e.add(second);
  const undo = await e.run(`- ${first}\n`);
  await undo(1);
  expect(e.file()).toBe("");
  expect(e.profile()).toBe(`- ${second}\n`);
  await undo(0);
  expect(e.file()).toBe(`- ${first}\n`);
});

it("#6429: Forget keeps the byte order mark and Undo by row restores the exact link in place", async () => {
  const e = await setUp("Hall", "Hall", "personal");
  await e.add("Hall");
  const original = "\ufeff* [Hall](https://example.com/a)\n- Keep.\n";
  const undo = await e.run(original);
  expect(e.bytes()).toEqual(Buffer.from("\ufeff- Keep.\n"));
  expect(e.archive()).toContain('"cut":');
  expect(e.archive()).toContain('"row":"one"');
  await undo(0);
  expect(e.bytes()).toEqual(Buffer.from(original));
  expect(e.archive()).not.toContain("<!-- archived");
  expect(e.profile()).toBe("");
  await undo(1);
  expect(e.profile()).toBe("- Hall\n");
  expect(e.bytes()).toEqual(Buffer.from(original));
});

it("#6429: a current row restores an older entry even when the title's spacing differs", async () => {
  const e = await setUp("Likes tea.", "Likes tea.", "personal");
  await e.add("Likes tea.");
  const undo = await e.run("- Likes tea.\n");
  await undo(1);
  const archived = /<!-- archived (.*) -->/.exec(e.archive())![1]!;
  const { id: _id, row: _row, cut: _cut, ...old } = JSON.parse(archived) as Record<string, unknown>;
  old.text = "Likes  tea.";
  e.change(`- Likes tea. <!-- archived ${JSON.stringify(old)} -->\n`);
  await undo(0);
  expect(e.file()).toBe("- Likes tea.\n");
  expect(e.archive()).not.toContain("<!-- archived");
});

it("#6429: a disputed or missing row never restores a different note by title", async () => {
  const e = await setUp("[Hall](https://example.com/a)", "[Hall](https://example.com/b)");
  const undo = await e.run("- [Hall](https://example.com/a)\n- [Hall](https://example.com/b)\n");
  const archive = e.archive();
  const first = archive.split("\n").find((line) => line.includes("/a)"))!;
  for (const changed of [archive + first + "\n", archive.replace('"row":"two"', '"row":"one"')]) {
    e.change(changed);
    await expect(undo(0)).rejects.toThrow();
    expect(e.file()).toBe("");
    expect(e.archive()).toBe(changed);
  }
  // A second copy of the same entry under another row also leaves no safe choice.
  const second = archive.split("\n").find((line) => line.includes("/b)"))!;
  e.change(archive.replace(first, second.replace('"row":"two"', '"row":"one"')));
  await expect(undo(1)).rejects.toThrow();
  expect(e.file()).toBe("");
  // Even the last entry left needs the row of a call that sent one.
  e.change(archive);
  await undo(0);
  e.change(e.archive().replace(',"row":"two"', ""));
  await expect(undo(1)).rejects.toThrow();
  expect(e.file()).toBe("- [Hall](https://example.com/a)\n");
});

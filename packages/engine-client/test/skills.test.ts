// A bot's skills on the engine: the lines that say one wasn't set up, drawn in place; whose each
// "/" row is; and the engine's own entries left out of the bot's folder. Against a real engine in
// this process with the scripted agent.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScriptStep } from "@clawtrate/agents";
import { menuRowsOf, type MenuRow, type TranscriptItem } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { MenuRowTag } from "../../ui/src/Composer.tsx";
import { EngineLine } from "../../ui/src/EngineLine.tsx";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { bot, engine, peer, until } from "./engine.ts";

const SAY: ScriptStep = { type: "say", pieces: ["Done."] };

/** A bot named Ada whose folder the test writes as a person or its agent would. */
async function ada(turns: ScriptStep[][]) {
  const started = await engine(turns);
  const me = await peer(started.address);
  const botId = await bot(me, "Ada");
  const folder = join(started.home, "bots", botId);
  const write = (path: string, text: string) => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  /** A task whose first turn has ended, and what its transcript shows. */
  const task = async () => {
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    const transcript = await until(me.client, (state) => {
      const shown = state.transcripts[key];
      return shown?.runs[0]?.state === "completed" && shown.items.at(-1)?.role === "assistant"
        ? shown
        : null;
    });
    return { key, items: transcript.items };
  };
  return { me, botId, write, task };
}

/** What a line says, as the conversation draws it for Ada's task. */
const drawn = (item: TranscriptItem) =>
  renderToStaticMarkup(createElement(EngineLine, { line: item.engineLine!, bot: "Ada" }))
    .replace(/<\/?p[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");

describe("the lines that say a skill wasn't set up, on the engine", () => {
  it("draws each in place in the desk's words, and the count of the rest", async () => {
    const { write, task } = await ada([[SAY]]);
    // Six skills of Ada's own, each with a file in the way where its link goes in `.claude`, and
    // `.agents` a file, where no place for skills can be made.
    for (let n = 0; n < 6; n += 1) {
      write(`skills/s-${n}/SKILL.md`, `# s-${n}\n`);
      write(`.claude/skills/s-${n}`, "in the way");
    }
    write(".agents", "a file");
    const { items } = await task();

    expect(items.map((item) => item.role)).toEqual([
      "user",
      ...Array.from({ length: 6 }, () => "system"),
      "assistant",
    ]);
    const lines = items.filter((item) => item.engineLine !== undefined);
    expect(lines.map((item) => item.blocks)).toEqual(lines.map(() => []));
    expect(lines.map(drawn)).toEqual([
      "Ada's skills couldn't be set up in <code>.agents/skills</code>.",
      ...[0, 1, 2, 3].map(
        (n) =>
          `The skill "s-${n}" isn't set up: something at <code>.claude/skills/s-${n}</code> is in the way. It was left as it is.`,
      ),
      "2 more couldn't be set up.",
    ]);
  });

  it("draws one with no name, and leaves out a kind this build doesn't draw", () => {
    const record = testRecord(undefined, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const held = fromSnapshot({
      t: "task.snapshot",
      taskId,
      ...record.snapshot(taskId),
      task: record.snapshot(taskId).task ?? null,
    });
    const commit = (id: string, kind: string, payload: Record<string, unknown>) =>
      record.commit({ id, kind, payload, at: 5000 });
    commit("a", "turn.skill.left", {
      taskId,
      reason: "in-the-way",
      name: null,
      path: ".claude/skills/x",
    });
    const folded = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
    const [left] = folded.messages;
    expect(left?.line?.kind).toBe("skill-left");
    // A line of a kind a later engine writes, which this build doesn't draw.
    const later = { ...left!, id: "later", ordinal: left!.ordinal + 1, line: { kind: "renamed" } };
    const { items } = transcriptOf(
      taskId,
      { ...folded, messages: [...folded.messages, later as never] },
      null,
    );
    expect(items).toHaveLength(1);
    expect(drawn(items[0]!)).toBe(
      "A skill isn't set up: something at <code>.claude/skills/x</code> is in the way. It was left as it is.",
    );
  });
});

describe('whose each "/" row is, on the engine', () => {
  const tag = (row: MenuRow) =>
    renderToStaticMarkup(createElement(MenuRowTag, { row, bot: "Ada" })).replace(/<[^>]+>/g, "");

  it("lists the bot's own skills first, marked as its own, then the agent's, unmarked", async () => {
    const commands = [
      { name: "review", kind: "command" },
      { name: "plan", kind: "skill", description: "Plan the work" },
      { name: "deploy", kind: "skill" },
    ] as const;
    const { me, write, task } = await ada([[{ type: "commands", commands: [...commands] }, SAY]]);
    write("skills/deploy/SKILL.md", "# deploy\n");
    const { key } = await task();

    const rows = menuRowsOf(await me.apply({ type: "readComposerMenu", key, trigger: "/" }));
    expect(rows.map((row) => [row.name, row.source])).toEqual([
      ["deploy", "bot"],
      ["plan", "agent"],
      ["review", "agent"],
    ]);
    expect(rows.map(tag)).toEqual(["Ada&#x27;s own", "", ""]);
  });

  it("leaves a gateway's rows as they were: each by its tag", () => {
    const row = (kind: MenuRow["kind"]): MenuRow => ({
      kind,
      name: "x",
      description: null,
      insert: "/x",
    });
    expect(["skill", "your-skill", "command"].map((kind) => tag(row(kind as never)))).toEqual([
      "Bot skill",
      "Your skill",
      "Command",
    ]);
  });
});

describe("the bot's own folder, on the engine", () => {
  it("leaves out the engine's own entries, and opens a skill of the bot's as its file", async () => {
    const { me, botId, write, task } = await ada([[SAY], [SAY]]);
    write("skills/alpha/SKILL.md", "# alpha\n");
    await task();
    const list = async (path: string) =>
      (await me.apply({ type: "listWorkspace", botId, path, offset: 0 })).entries.map(
        (entry) => entry.name,
      );

    const root = await list("");
    expect(root).toContain("skills");
    expect(root).not.toContain("bot.json");
    expect(root).not.toContain("CLAUDE.md");
    // The links the engine made to Ada's skill are its own.
    expect(await list(".claude/skills")).toEqual([]);
    expect(await list(".agents/skills")).toEqual([]);

    const [file] = (
      await me.apply({ type: "listWorkspace", botId, path: "skills/alpha", offset: 0 })
    ).entries;
    expect(file?.name).toBe("SKILL.md");
    const read = await me.apply({
      type: "readWorkspaceFile",
      botId,
      path: file!.path,
      size: null,
      key: null,
    });
    if (read.status !== "content") throw new Error(`not read: ${read.status}`);
    expect(Buffer.from(read.transfer.data, "base64").toString()).toBe("# alpha\n");

    // Nor does "@" offer them.
    const { key } = await task();
    const files = menuRowsOf(
      await me.apply({ type: "readComposerMenu", key, trigger: "@", query: "" }),
    );
    const names = files.filter((row) => row.kind === "file").map((row) => row.name);
    expect(names).toContain("SKILL.md");
    expect(names).not.toContain("bot.json");
    expect(names).not.toContain("CLAUDE.md");
  });
});

// The line that says a bot can't use Clawtrate's tools, as the engine writes it in a task and this
// client draws it: in place, in the words the engine gave, naming the program.
import { randomUUID } from "node:crypto";
import type { TranscriptItem } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { EngineLine } from "../../ui/src/EngineLine.tsx";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const drawn = (item: TranscriptItem, bot: string) =>
  renderToStaticMarkup(createElement(EngineLine, { line: item.engineLine!, bot }))
    .replace(/<\/?p[^>]*>/g, "")
    .replace(/&#x27;/g, "'");

describe("the line that says a bot can't use Clawtrate's tools", () => {
  it.each([
    ["claude", "Claude Code"],
    ["codex", "Codex"],
  ] as const)(
    "#3190: is drawn in place for %s, in the words the engine wrote",
    (agent, program) => {
      const record = testRecord(undefined, { newId: randomUUID });
      const taskId = taskIdOf(createTask(record));
      const held = fromSnapshot({
        t: "task.snapshot",
        taskId,
        ...record.snapshot(taskId),
        task: record.snapshot(taskId).task ?? null,
      });
      record.commit({
        id: "notice",
        kind: "turn.notice",
        payload: { taskId, toolsShadowed: agent },
        at: 5000,
      });
      const folded = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
      const [message] = folded.messages;
      expect(message?.line).toEqual({ kind: "tools-shadowed", agent });
      const { items } = transcriptOf(taskId, folded, null);
      expect(items).toHaveLength(1);
      expect(items[0]!.engineLine).toEqual({ kind: "tools-shadowed", agent });
      // The engine's sentence and the one drawn are the same, for the bot as it is named.
      const bot = message!.text.slice(0, message!.text.indexOf(" can't"));
      expect(drawn(items[0]!, bot)).toBe(message!.text);
      expect(message!.text).toBe(
        `${bot} can't use Clawtrate's tools: ${program} has another tool server named “clawtrate”. ` +
          `Rename or remove that server in ${program}'s settings.`,
      );
    },
  );

  it("#3190: is not written for a program that says nothing of its tool servers", () => {
    const record = testRecord(undefined, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    for (const agent of ["opencode", "kiro", "copilot", "made-up"]) {
      record.commit({
        id: `notice-${agent}`,
        kind: "turn.notice",
        payload: { taskId, toolsShadowed: agent },
        at: 5000,
      });
    }
    expect(record.snapshot(taskId).messages).toEqual([]);
  });
});

it.each([
  [{ folderToolsOff: true }, { kind: "folder-tools-off" }],
  [{ folderAsksEach: true }, { kind: "folder-asks-each" }],
  [
    { folderSettingsOff: { helpers: true } },
    { kind: "folder-settings-off", missing: ["helpers", "commands"] },
  ],
  [{ folderSettingsOff: { helpers: false } }, { kind: "folder-settings-off", missing: [] }],
  [
    { folderSettingsOff: { helpers: false, missing: ["tools"] } },
    { kind: "folder-settings-off", missing: ["tools"] },
  ],
  [
    {
      folderSettingsOff: {
        helpers: false,
        missing: ["plugins", "tools", "commands", "helpers", "a word"],
      },
    },
    { kind: "folder-settings-off", missing: ["helpers", "commands", "tools", "plugins"] },
  ],
  [
    { folderSettingsOff: { helpers: false, missing: [], skills: "some" } },
    { kind: "folder-settings-off", missing: [], skills: "some" },
  ],
  [
    { folderSettingsOff: { helpers: false, missing: [], skills: "all" } },
    { kind: "folder-settings-off", missing: [], skills: "all" },
  ],
  [
    { folderSettingsOff: { helpers: false, missing: ["tools"], skills: "some" } },
    { kind: "folder-settings-off", missing: ["tools"], skills: "some" },
  ],
  [
    { folderSettingsOff: { helpers: false, missing: ["tools"], skills: "all" } },
    { kind: "folder-settings-off", missing: ["tools"], skills: "all" },
  ],
  [
    { folderSettingsOff: { helpers: false, missing: [], skills: "a word" } },
    { kind: "folder-settings-off", missing: [] },
  ],
])(
  "#5080: a line about a bot's folder is drawn in the words the engine wrote, %#",
  (notice, line) => {
    const record = testRecord(undefined, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    record.commit({ id: "notice", kind: "turn.notice", payload: { taskId, ...notice }, at: 5000 });
    const shown = record.snapshot(taskId);
    const held = fromSnapshot({ t: "task.snapshot", taskId, ...shown, task: shown.task ?? null });
    const { items } = transcriptOf(taskId, held, null);
    expect(items.map((item) => item.engineLine)).toEqual([line]);
    const { text } = held.messages[0]!;
    const bot = /^(.+?)(?:'s folder| asks)/u.exec(text)![1]!;
    expect(drawn(items[0]!, bot)).toBe(text);
  },
);

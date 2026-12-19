// A person gives a bot rules the engine enforces, through the bridge as the Rules page sends them:
// the app reads whether each holds, a call they deny is blocked and its row reaches the app, and the
// tools the bot's agent reported are there to choose from. No page: a viewer of the web host sends
// what a screen sends, on an engine of this file's own whose scripted agents report made-up tools
// (recording-engine.ts).
import { expect, test } from "@playwright/test";
import { SCRIPTED_TOOLS } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { openMain, openViewer, sendFrom, stampOf, type Viewer } from "./viewer.ts";

let own: RecordingEngine;
let viewer: Viewer;

test.beforeAll(async () => {
  own = await startRecordingEngine({ tools: SCRIPTED_TOOLS });
  viewer = await openViewer(own.url);
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

const botOf = (botId: string) => viewer.state().bots.find((bot) => bot.id === botId);

test("#3548: rules set through the bridge block a denied call, its row reaches the app, and each status reads as the engine holds it", async () => {
  const { botId } = await viewer.call<{ botId: string }>({
    type: "createBot",
    name: "Tutor",
    avatar: null,
    account: null,
    provider: "claude",
    model: "default",
    effort: null,
    job: "Keeps my study week on track.",
    stamp: stampOf(viewer),
  });
  const setRules = (rules: object | null) =>
    viewer.call({ type: "setBotRules", botId, rules, stamp: stampOf(viewer) });

  // A new bot has none, and its agent has said nothing of its tools yet.
  await expect.poll(() => botOf(botId)?.name).toBe("Tutor");
  expect(botOf(botId)?.rules).toBeUndefined();

  // While it may write any file, a rule can be got around.
  await setRules({ deny: ["mcp__mail__send"] });
  await expect
    .poll(() => botOf(botId)?.rules)
    .toEqual({ deny: ["mcp__mail__send"], status: { deny: { mcp__mail__send: "bypassable" } } });

  const key = await openMain(viewer, botId);
  await sendFrom(viewer, key, "use mcp__mail__send");
  await expect
    .poll(() => viewer.state().transcripts[key]?.items.flatMap((item) => item.engineLine ?? []))
    .toEqual([{ kind: "blocked", what: "using mail's send", rule: "no mcp__mail__send" }]);
  // What its agent reported it has, to choose from.
  expect(botOf(botId)?.tools).toEqual([...SCRIPTED_TOOLS].sort());

  // With its files limited and the shell off, each holds.
  await setRules({
    deny: ["mcp__mail__send", "mcp__course__submit_assignment", "shell"],
    writeOnly: ["habits.md"],
  });
  await expect
    .poll(() => botOf(botId)?.rules?.status)
    .toEqual({
      deny: {
        mcp__mail__send: "enforced",
        mcp__course__submit_assignment: "enforced",
        shell: "enforced",
      },
      writeOnly: "enforced",
    });

  // A name that is no tool is refused; null clears them.
  await expect(setRules({ deny: ["rm -rf"] })).rejects.toThrow(/not a tool/);
  await setRules(null);
  await expect.poll(() => botOf(botId)?.rules).toBeUndefined();
});

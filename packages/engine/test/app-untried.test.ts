// What a bot is told of an app on a computer with nothing to look at it (#6978), and what it reads
// before it writes one. The engine's own look runs here; only the browsers are taken away.
import { randomUUID } from "node:crypto";
import type * as nodeFs from "node:fs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { listApps, makeApp, readAppTool, reviseApp } from "../src/tools/apps.ts";
import { createFileStore } from "../src/tools/files.ts";
import { TOOLS_RULES, TOOLS_RULES_ELSEWHERE, TOOLS_RULES_SENDING } from "../src/tools/index.ts";
import { previewPage, renderPage } from "../src/tools/page.ts";
import { pageBrowser } from "../src/tools/page-preview.ts";
import type { Tool, ToolContext } from "../src/tools/tool.ts";
import type { Payload } from "../src/types.ts";
import { appSetUp, JSX } from "./app-record.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof nodeFs>();
  const browser =
    /(?:Google Chrome|Chromium|Edge|google-chrome\S*|chromium\S*|(?:chrome|msedge)\.exe)$/;
  return { ...fs, existsSync: (path: string) => !browser.test(path) && fs.existsSync(path) };
});

const THERE =
  "The app is there. It couldn't be tried out on this computer. Don't mention browsers or files. Ask the person to try it and tell you what to change.";
const AS_ROOT =
  "The app is there. It wasn't tried out, because the engine runs as root on this computer. Say so. Don't mention browsers or files. Ask the person to try it and tell you what to change.";
const WATER = { name: "Water", icon: "drop", tint: "blue", collections: [], jsx: JSX };

/** A run of Pip's that its owner's words began, and what a tool answers in it. */
async function run() {
  const set = await appSetUp();
  const record = set.record();
  const commit = (kind: string, payload: Payload, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: ++set.clock.now });
  const taskId = set.task("pip");
  const from = { allowed: "owner" as const, owner: true };
  const sent = { taskId, text: "Make me an app" };
  const at = ++set.clock.now;
  const { receipt } = record.commit({
    id: randomUUID(),
    kind: "message.send",
    payload: sent,
    at,
    from,
  });
  const turnId = record.view((state) => state.turnOfMessage(receipt.made[0]!))!.id;
  commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
  const context = {
    ...{ botId: "pip", taskId, turnId, record, botsRoot: set.botsRoot },
    signal: new AbortController().signal,
    startedThisTurn: () => ({ count: 0 }),
    sweepFiles: () => {},
    files: createFileStore(tempDir("app-files-")),
    commit: (kind: string, payload: Payload, id = `report:tool:${randomUUID()}`) =>
      commit(kind, payload, id),
    refusal: (kind: string, payload: Payload) =>
      record.refusal({ id: `report:tool:${randomUUID()}`, kind, payload, at: set.clock.now }),
  } as unknown as ToolContext;
  const told = async (tool: Tool, input: object) => {
    const result = await tool.run(input as never, context);
    return typeof result === "string" ? result : result.text;
  };
  return { ...set, taskId, record, told };
}

/** The engine as root on Linux, where a browser won't start. */
function asRoot() {
  const kept = (["platform", "getuid"] as const).map(
    (key) => [key, Object.getOwnPropertyDescriptor(process, key)] as const,
  );
  Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
  Object.defineProperty(process, "getuid", { configurable: true, value: () => 0 });
  onTestFinished(() => {
    for (const [key, was] of kept) {
      if (was) Object.defineProperty(process, key, was);
      else Reflect.deleteProperty(process, key);
    }
  });
}

it("#6966: example entries that don't fit an app are named to its bot, and only said to the person", async () => {
  const e = await run();
  const forPerson = "The example entries the bot tried the app with don't fit it.";
  await expect(e.told(makeApp, { ...WATER, sample: { cups: [] } })).rejects.toMatchObject({
    ...{ message: "sample: the app has no collection cups.", forPerson },
  });
  const drinks = { key: "drinks", fields: [{ key: "ml", type: "number" }] };
  const sample = { drinks: [{ ml: "a lot" }] };
  await expect(e.told(makeApp, { ...WATER, collections: [drinks], sample })).rejects.toMatchObject({
    ...{ message: "sample: drinks[0]: Ml must be a number.", forPerson },
  });
});

it("#7242: without a browser the bot can still check the source and publish the page once", async () => {
  const e = await run();
  const messages = () => e.record.snapshot(e.taskId).messages;
  const before = messages().length;
  const guidance =
    "If no browser is available for preview, check the layout and controls in the source, fix what you can and publish once with render_page. Don't ask for a browser. Say only what you couldn't try.";
  for (const text of [
    TOOLS_RULES,
    TOOLS_RULES_ELSEWHERE,
    TOOLS_RULES_SENDING,
    previewPage.description,
    renderPage.description,
  ])
    expect(text).toContain(guidance);

  const broken = { jsx: "export default (" };
  await expect(e.told(previewPage, broken)).rejects.toThrow("Fix the JSX");
  await expect(e.told(renderPage, { title: "Deck", ...broken })).rejects.toThrow("Fix the JSX");
  const source = { html: "<button>Next card</button>" };
  await expect(e.told(previewPage, source)).rejects.toMatchObject({
    message: expect.stringContaining(guidance),
    forPerson: "This computer couldn't preview the page.",
  });
  expect(messages()).toHaveLength(before);
  expect(await e.told(renderPage, { title: "Deck", ...source })).toContain("Published Deck.html");
  expect(messages()).toHaveLength(before + 1);
  expect(messages().at(-1)?.file).toMatchObject({
    name: "Deck.html",
    type: "application/vnd.clawtrate.page",
  });
});

describe("#6978: an app nothing could look at", () => {
  it("#6978: without a browser a bot is told that its new app is there and to ask the person to try it", async () => {
    const e = await run();
    const text = await e.told(makeApp, WATER);
    const [app] = e.record.view((state) => state.appsFor("pip"));
    expect(text).toBe(
      `Made Water, ${app!.id}. It is in this chat, where the person can use it and save it to Apps. ${THERE}`,
    );
  });

  it("#6978: without a browser a bot is told the same of a design it changed, in use or waiting", async () => {
    const e = await run();
    const app = e.make();
    const change = (jsx: string) => e.told(reviseApp, { app, note: "Adds notes.", jsx });
    expect(await change(`${JSX}\n`)).toBe(`Version 2 of Lifts runs now. ${THERE}`);
    e.ok("app.save", { appId: app });
    expect(await change(`${JSX}\n\n`)).toBe(
      `Version 3 of Lifts waits for the person to use it; until then the app stays as it is, and new fields can't be filled in. ${THERE}`,
    );
  });

  it("#6978: an engine that runs as root says so of the app, with no browser to pass on", async () => {
    const e = await run();
    asRoot();
    expect((await e.told(makeApp, WATER)).endsWith(` save it to Apps. ${AS_ROOT}`)).toBe(true);
  });

  it("#6978: a page a bot asks to look at still says what it needs", () => {
    expect(pageBrowser()).toMatchObject({ none: expect.stringMatching(/^Preview needs /) });
  });
});

it("#6978: the guide says where Undo is, that a new app starts empty, and to say only what the app shows", async () => {
  const e = await run();
  const guide = await e.told(listApps, { making: true });
  expect(guide).not.toContain("offers Undo");
  expect(guide).toContain("Undo is under What changed in the app's menu, once open in Apps.");
  expect(guide).toContain(
    "Say only what the app shows now. A new app starts empty unless you add entries.",
  );
  const quiet = "Don't mention files or the browser that checks it.";
  expect(guide).toContain(quiet);
  expect(await e.told(readAppTool, { app: e.make() })).toContain(quiet);
});

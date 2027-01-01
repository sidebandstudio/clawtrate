// A bot asked to connect an app or an account (#9120) looks once at what this build of Clawtrate
// connects and gives one answer: a link where the person connects it, or that Clawtrate can't yet.
// The engine, its scripted agent and the channel service are stand-ins, on loopback.
import { describe, expect, it } from "vitest";
import { TOOLS_RULES } from "../src/index.ts";
import { TOOLS_RULES_ELSEWHERE } from "../src/tools/index.ts";
import { CONNECT_WORDS, connectApp } from "../src/tools/connect-app.ts";
import type { GoogleUse } from "../src/connections/accounts.ts";
import { googleTools } from "../src/tools/google.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { chatEngine, chatService, soon } from "./chat-service-stand-in.ts";

type Build = Parameters<typeof connectApp>[0];
const NONE: Build = { google: [], chat: [] };
const ALL: Build = { google: ["calendar", "mail"], chat: ["slack", "discord"] };

const asked = async (build: Build, app: string, more: Partial<ToolContext> = {}) => {
  const context = {
    ...{ record: { engineId: "engine-1" }, botId: "maple" },
    ...{ computerName: () => "Studio", ...more },
  } as unknown as ToolContext;
  return connectApp(build).run({ app } as never, context);
};
const notYet = (app: string) => `${CONNECT_WORDS.notYet(app)}\n${CONNECT_WORDS.stop}`;
const LINK = "End your reply with [Open Connections](clawtrate-setting:place/connections/engine-1)";

describe("#9120: a bot asked to connect an app says what Clawtrate connects, and does no more", () => {
  it.each([
    ["Slack", "Slack"],
    ["my slack", "Slack"],
    ["Discord", "Discord"],
    ["calendar", "a calendar"],
    ["my email", "a mail account"],
    ["Gmail", "Gmail"],
    ["Notion", "Notion"],
    ["the\nGoogle Drive", "Google Drive"],
  ])("#9120: a build that connects nothing says so for %j, in one sentence", async (app, shown) => {
    expect(await asked(NONE, app)).toBe(notYet(shown));
  });

  it("#9120: an app that can't be connected is no dead end for someone who said what it is for", async () => {
    const answer = await asked(NONE, "Notion");
    expect(answer).toMatch(
      /^This version of Clawtrate can't connect Notion yet\. Nothing was added or opened\.\n/,
    );
    expect(answer).toContain("If they said what they want it for, add one sentence on how you can");
    expect(answer).toContain("don't look for another way to connect it");
  });

  it("#9120: each app is answered by what this build has, never by another one it has", async () => {
    expect(await asked({ ...ALL, chat: ["slack"] }, "Discord")).toBe(notYet("Discord"));
    for (const app of ["calendar", "Google Calendar", "email", "Gmail", "Google"])
      expect(await asked(ALL, app), app).toBe(CONNECT_WORDS.google);
    expect(await asked({ ...ALL, google: ["mail"] }, "my calendar")).toBe(notYet("a calendar"));
    for (const app of ["Google Drive", "Outlook calendar", "constructor", "Notion"])
      expect(await asked(ALL, app), app).toBe(notYet(app));
  });

  it("#9306: Slack and Discord are never refused where the build offers them, whatever they are called", async () => {
    for (const [app, service] of [
      ...["my slack", "Slack workspace", "our team's Slack", "#general on Slack", "SLACK app"].map(
        (name) => [name, "slack"],
      ),
      ...["our Discord server", "the Discord", "Discord bot", "a channel in our discord"].map(
        (name) => [name, "discord"],
      ),
    ] as [string, "slack" | "discord"][]) {
      const shown = service === "slack" ? "Slack" : "Discord";
      expect(await asked(ALL, app), app).toBe(
        `${CONNECT_WORDS.theirs(shown)} End your reply with [Open ${shown} in Connections]` +
          `(clawtrate-setting:place/connections/engine-1 "${service}")`,
      );
    }
    expect(await asked(ALL, "Slack and Discord")).toBe(
      `${CONNECT_WORDS.theirs("Slack and Discord")} ${LINK}`,
    );
    expect(connectApp(ALL).description).toContain('"put yourself in our Discord"');
    for (const rules of [TOOLS_RULES, TOOLS_RULES_ELSEWHERE])
      expect(rules).toContain("or to come into their Slack or Discord, call connect_app");
  });

  it("#9306: a bot that can't be linked says why with its own program, and names one that can", async () => {
    const bots = [
      { id: "maple", name: "Maple" },
      { id: "cedar", name: "Cedar" },
    ];
    const at = (why: "codex" | "other", linkable: string[], programs = ["claude"]) =>
      asked(ALL, "Slack", {
        record: {
          engineId: "engine-1",
          view: (read: (state: unknown) => unknown) => read({ bots: () => bots }),
        },
        chats: {
          notLinkable: () => why,
          linkable: (id: string) => linkable.includes(id),
          programs: () => programs,
        },
      } as unknown as Partial<ToolContext>);
    const button =
      "End your reply with [Open Slack in Connections]" +
      '(clawtrate-setting:place/connections/engine-1 "slack")';
    const other = `Cedar can. The person links it under Connections. ${button}`;
    const own = "I run on Codex. Only Claude Code bots can answer in Slack for now.";
    expect(await at("codex", ["cedar"])).toBe(`${own} ${other}`);
    expect(await at("codex", [])).toBe(own);
    // The programs are the engine's, not a list here.
    expect(await at("codex", [], ["claude", "kiro"])).toBe(
      "I run on Codex. Only Claude Code and Kiro bots can answer in Slack for now.",
    );
    const away = "I work on another computer. Only bots on Studio can answer in Slack for now.";
    expect(await at("other", ["cedar"])).toBe(`${away} ${other}`);
    expect(await at("other", [])).toBe(away);
    for (const why of ["codex", "other"] as const)
      expect(await at(why, [], [])).toBe("I can't answer in Slack right now.");
  });

  it("#9120: a bot is sent to the Google card only in a build that has it", async () => {
    for (const google of [[], ["calendar"], ["mail"], ["calendar", "mail"]] as const) {
      const use = google.length > 0 ? ({ groups: google } as unknown as GoogleUse) : undefined;
      const has = googleTools(use).some(({ name }) => name === "connect_google");
      const answers = [];
      for (const app of ["calendar", "email"]) answers.push(await asked({ google, chat: [] }, app));
      expect(answers.includes(CONNECT_WORDS.google)).toBe(has);
    }
  });

  it("#9120: a bot on another computer is told that only bots at home use a Google account", async () => {
    expect(await asked(ALL, "calendar", { elsewhere: true })).toBe(
      CONNECT_WORDS.googleElsewhere("Studio"),
    );
  });

  it("#9120: the bot's rules and the tool itself keep it from adding a tool server or opening a sign-in", () => {
    for (const rules of [TOOLS_RULES, TOOLS_RULES_ELSEWHERE]) {
      expect(rules).toContain("call connect_app before anything else");
      expect(rules).toContain("goes straight to connect_google, without connect_app");
      expect(rules).toContain("Never add a tool server, a plugin or a connector");
    }
    expect(connectApp(NONE).description).toContain("never add a tool server");
  });

  it("#9120: where Google is, a calendar and mail go straight to its card, and nowhere else", () => {
    const without = connectApp(NONE).description;
    expect(without).toContain('"connect Slack", "connect my calendar", "link my email" or "add');
    expect(without).not.toContain("connect_google");
    const both = connectApp(ALL).description;
    expect(both).toContain('"connect Slack" or "add Notion"');
    expect(both).toContain("this isn't for a calendar or mail: call connect_google at once");
    expect(both).toContain("unless they name one that isn't Google's");
    const mail = connectApp({ ...ALL, google: ["mail"] }).description;
    expect(mail).toContain('"connect Slack", "connect my calendar" or "add Notion"');
    expect(mail).toContain("this isn't for mail: call connect_google at once");
  });

  it.each([
    ["without Slack", null, notYet("Slack")],
    ["with Slack", undefined, `${CONNECT_WORDS.theirs("Slack")} End your reply with [Open `],
  ])(
    "#9120: “connect slack” in a build %s is one call and one answer, with no card",
    async (...of) => {
      const [, config, answer] = of;
      const e = await chatEngine(await chatService(), {
        ...(config === null && { config }),
        answer: () => [
          { type: "tool", id: "look", tool: "connect_app", input: { app: "Slack" }, tell: true },
        ],
      });
      const made = await e.ask("command", "task.create", { botId: "maple", title: "Plans" });
      const taskId = (made.made as string[])[0]!;
      await e.ask("command", "message.send", { taskId, text: "connect slack" });
      await soon(async () =>
        expect((await e.snapshot(taskId)).turns).toMatchObject([{ status: "finished" }]),
      );
      const { items, messages, requests } = await e.snapshot(taskId);
      expect(items).toMatchObject([{ engineTool: "connect_app", status: "completed" }]);
      expect(requests).toEqual([]);
      expect((messages as { text: string }[]).at(-1)!.text.startsWith(answer)).toBe(true);
    },
  );

  it("#9306: “connect slack” to a bot on a program that can't be linked says so in one answer", async () => {
    const e = await chatEngine(await chatService(), {
      can: () => ({ answersOnly: undefined }) as never,
      answer: () => [
        { type: "tool", id: "look", tool: "connect_app", input: { app: "our Slack" }, tell: true },
      ],
    });
    const made = await e.ask("command", "task.create", { botId: "maple", title: "Plans" });
    const taskId = (made.made as string[])[0]!;
    await e.ask("command", "message.send", { taskId, text: "connect our slack" });
    await soon(async () =>
      expect((await e.snapshot(taskId)).turns).toMatchObject([{ status: "finished" }]),
    );
    const { messages } = await e.snapshot(taskId);
    expect((messages as { text: string }[]).at(-1)!.text).toBe(CONNECT_WORDS.notNow("Slack"));
  });
});

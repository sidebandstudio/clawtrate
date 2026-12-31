// An engine packaged with `CLAWTRATE_APPS=off` (`apps/on.ts`): what it tells a client, what it
// refuses, and what its bots are given. The record keeps every app; `packages/engine-client`'s
// `apps-off.test.ts` starts one record off and on again.
import { ScriptedAgent } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { APPS_OFF, APPS_OFF_TEXT, appsAskedOff, appsDefines } from "../src/apps/on.ts";
import { ENGINE_PROTOCOL, startEngine, TOOLS_RULES } from "../src/index.ts";
import { HAS_APPS } from "../src/move.ts";
import { APP_TOOLS } from "../src/tools/apps.ts";
import { deleteCard } from "../src/tools/asked-bots.ts";
import { TOOLS_RULES_ELSEWHERE, TOOLS_RULES_SENDING } from "../src/tools/index.ts";
import { NOT_ELSEWHERE, TOOLS } from "../src/tools/server.ts";
import { withRepliedPage } from "../src/turns/quotes.ts";
import { appSetUp } from "./app-record.ts";
import { addDevice, addPerson } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

// As a build has it (`scripts/build.ts`), before any module of the engine is read.
vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__CLAWTRATE_APPS_OFF__ =
    "Apps are off in this version of Clawtrate.";
});
beforeAll(() => expect(APPS_OFF).toBe(APPS_OFF_TEXT));

async function ask(peer: Peer, frame: Frame): Promise<Frame> {
  const id = randomUUID();
  peer.send({ ...frame, id });
  for (;;) {
    const given = await peer.next();
    if (given.id === id) return given;
  }
}
async function nextOf(peer: Peer, t: string): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (frame.t === t) return frame;
  }
}

describe("an engine packaged with apps off", () => {
  it("says nothing of apps in its welcome or in the list of chats, though its record has one", async () => {
    const s = await appSetUp();
    s.ok("app.save", { appId: s.make() });
    const { port } = await serve(s.record());
    const first = await connect(port);
    first.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await nextOf(first, "welcome")).not.toHaveProperty("apps");
    const peer = await owner(port);
    peer.send({ t: "follow", stream: "shell", apps: true });
    const shell = await nextOf(peer, "shell");
    expect(shell).not.toHaveProperty("apps");
    expect(JSON.stringify(shell)).not.toContain("Lifts");
  });

  it("#7342: tells a Member how many unsaved apps go with a chat or a bot, but not which", async () => {
    const s = await appSetUp();
    const appId = s.make();
    const credential = addDevice(s.record(), s.db, "sam", ["read", "operate", "manage"]);
    addPerson(s.db);
    const { port } = await serve(s.record(), { readers: s.record().readers() });
    const sam = await connect(port);
    sam.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    await nextOf(sam, "welcome");
    const told = async (peer: Peer) => [
      await ask(peer, { t: "read", kind: "task.waiting", payload: { taskId: s.taskId } }),
      await ask(peer, {
        ...{ t: "read", kind: "bot.teams" },
        payload: { botId: "pip", deleting: true },
      }),
    ];
    const said = await told(sam);
    expect(said).toMatchObject([{ value: { unsavedApps: 1 } }, { value: { appCount: 1 } }]);
    expect(JSON.stringify(said)).not.toContain(appId);
    expect(await told(await owner(port))).toMatchObject([
      { value: { unsavedAppIds: [appId] } },
      { value: { appIds: [appId] } },
    ]);
  });

  it("refuses each command and read of an app with the same plain reason, and changes nothing", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a");
    const before = [s.get(appId), s.records(appId)];
    const { port } = await serve(s.record());
    const peer = await owner(port);
    for (const [kind, payload] of [
      ["app.save", { appId }],
      ["app.pin", { appId, pinned: true }],
      ["app.remove", { appId }],
      ["app.write", { appId, ops: [{ op: "remove", id: "a", revision: 1 }] }],
      ["app.save-page", { fileId: "none" }],
    ] as const)
      expect(await ask(peer, { t: "command", kind, payload }), kind).toMatchObject({
        ...{ t: "result", ok: false, reason: APPS_OFF_TEXT },
      });
    for (const kind of ["app.get", "app.source", "app.records", "app.export", "apps.removed"])
      expect(await ask(peer, { t: "read", kind, payload: { appId } }), kind).toMatchObject({
        ...{ t: "answer", ok: false, reason: APPS_OFF_TEXT },
      });
    expect([s.get(appId), s.records(appId)]).toEqual(before);
  });

  it("takes a message that names an app as its words alone, and gives the bot no line about one", async () => {
    const s = await appSetUp();
    const app = s.make();
    const { port } = await serve(s.record());
    const payload = { taskId: s.taskId, text: "Add a chart", app };
    const said = await ask(await owner(port), { t: "command", kind: "message.send", payload });
    expect(said).toMatchObject({ ok: true });
    const id = String((said.made as string[])[0]);
    const { record } = s;
    const sent = record().view((state) => state.message(id))!;
    expect(sent.text).toBe("Add a chart");
    expect(sent.app).toBeUndefined();
    // One kept with its app from before, as it is given to the bot when its turn comes.
    const kept = { ...sent, app };
    expect(record().view((state) => withRepliedPage(state, kept, kept.text))).toBe("Add a chart");
  });

  it("gives a bot no tool for apps and no word of them, and answers a call of one as of any unknown tool", async () => {
    const names = APP_TOOLS.map(({ name }) => name);
    expect(names).toContain("make_app");
    expect(TOOLS.filter(({ name }) => names.includes(name))).toEqual([]);
    expect(NOT_ELSEWHERE.filter((name) => names.some((each) => name.endsWith(each)))).toEqual([]);

    const clock = manualClock();
    const agent = new ScriptedAgent({
      turns: [[{ type: "pause", ms: 1 }]],
      clock: { sleep: () => new Promise<void>(() => {}) },
    });
    const engine = await startEngine({
      ...{ home: `${tempDir("apps-off-")}/home`, ownerSecret: SECRET, clock, env: {} },
      agents: new Map([["codex", agent]]),
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    const command = async (kind: string, payload: Frame) => {
      const said = await ask(peer, { t: "command", kind, payload });
      expect(said, kind).toMatchObject({ ok: true });
      return String((said.made as string[])[0]);
    };
    const botId = await command("bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    peer.send({ t: "follow", stream: "shell" });
    for (;;) {
      const { bots } = await nextOf(peer, "shell");
      if ((bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready")) break;
    }
    const taskId = await command("task.create", { botId, title: "Plan" });
    await command("message.send", { taskId, text: "Make me an app for my workouts" });
    await vi.waitFor(() => expect(agent.opened).toHaveLength(1));

    const { instructions, toolServer } = agent.opened[0]!;
    for (const text of [instructions, TOOLS_RULES, TOOLS_RULES_ELSEWHERE, TOOLS_RULES_SENDING]) {
      for (const name of names) expect(text).not.toMatch(new RegExp(`\\b${name}\\b`));
      expect(text).not.toMatch(/it is an app|put in an app/);
      expect(text).toContain("Never claim a check you could not run.");
    }

    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${toolServer!.bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(toolServer!.url), { requestInit: { headers } }),
    );
    onTestFinished(() => mcp.close());
    const { tools } = await mcp.listTools();
    expect(tools.map(({ name }) => name)).toContain("render_page");
    expect(tools.filter(({ name }) => names.includes(name))).toEqual([]);
    const answer = (name: string) =>
      mcp.callTool({ name, arguments: {} }).then(
        (said) => JSON.stringify(said).replaceAll(name, "NAME"),
        (error: Error) => error.message.replaceAll(name, "NAME"),
      );
    const unknown = await answer("no_such_tool");
    expect(unknown).toContain("not found");
    for (const name of names) expect(await answer(name), name).toBe(unknown);
  });

  it("deletes a bot that has an app, and says why one can't move without a word of apps", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.save", { appId });
    expect(HAS_APPS).not.toMatch(/\bapps?\b/i);
    expect(s.record().view((state) => state.hasApps("pip"))).toBe(true);
    await s.settled("bot.remove", { botId: "pip" });
    expect(s.record().view((state) => state.bot("pip")?.status)).toBe("removed");
    expect(s.shell().apps).toMatchObject([{ id: appId, botId: "" }]);
    await s.settled("bot.restore", { botId: "pip" });
    expect(s.shell().apps).toMatchObject([{ id: appId }]);
  });
});

describe("#7014: a bot's card before it deletes another", () => {
  it("#7014: says nothing of the apps that bot made while apps are off", async () => {
    const s = await appSetUp();
    s.ok("app.save", { appId: s.make() });
    const record = s.record();
    const card = deleteCard(
      { record },
      record.view((state) => state.bot("pip"))!,
    );
    expect(card.whole).toContain("What goes");
    expect(card.whole).not.toMatch(/\bapps?\b/i);
  });
});

describe("CLAWTRATE_APPS", () => {
  it("is on when it isn't set, and stops a build at any word but on and off", () => {
    for (const on of [undefined, "", " ", "on", " on "]) expect(appsAskedOff(on)).toBe(false);
    expect(appsAskedOff("off")).toBe(true);
    for (const wrong of ["0", "false", "OFF", "no", "offf"])
      expect(() => appsDefines(wrong)).toThrow("CLAWTRATE_APPS is neither on nor off");
    expect(appsDefines(undefined)).toEqual({ __CLAWTRATE_APPS_OFF__: '""' });
    expect(appsDefines("off")).toEqual({ __CLAWTRATE_APPS_OFF__: JSON.stringify(APPS_OFF_TEXT) });
  });
});

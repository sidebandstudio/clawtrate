// The app's runtime on an engine instead of a gateway: the real engine in this process, its agent
// scripted, reached over a socket as the phone reaches it.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AttachmentStore,
  toBase64,
  type ClawtrateState,
  type GatewayAccount,
  type WebSocketLike,
} from "@clawtrate/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { ScriptedAgent, type AgentLook } from "../../../packages/agents/src/index.ts";
import { ENGINE_SEND_LIMITS, NOT_AVAILABLE } from "../../../packages/engine-client/src/index.ts";
import { startEngine, type Engine } from "../../../packages/engine/src/index.ts";
import { WORKS_ON_WORDS } from "../../../packages/ui/src/bots/works-on-words.ts";
import { engineCreateLine, engineState } from "../../../packages/ui/src/bots/words.ts";
import { engineMachine, machineName } from "../../../packages/ui/src/format.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { engineClient } from "../src/engine.ts";
import { homeModel } from "../src/lists.ts";
import type { IosHost } from "../src/host/index.ts";
import { isHeld, type OpenChat } from "../../../packages/ui/src/gone-chat.ts";
import type { Runtime } from "../src/runtime.ts";

const hint = vi.hoisted(() => ({ url: "", credential: "" }));
/** What the app did through its host: each socket it opened. */
const host = vi.hoisted(() => ({ opened: [] as string[] }));

vi.mock("react-native", () => ({ Settings: { get: () => undefined, set: () => {} } }));
vi.mock("../src/host/index.ts", () => {
  const iosHost: Partial<IosHost> = {
    createWebSocket: (url) => {
      host.opened.push(url);
      return new WebSocket(url) as unknown as WebSocketLike;
    },
    randomId: randomUUID,
    devEngine: hint,
    engineSessions: { read: () => null } as unknown as IosHost["engineSessions"],
    // A file the test chose is its own words, whatever its address.
    pickers: {
      read: async () => toBase64(new TextEncoder().encode(NOTES)),
      remove: () => {},
    } as unknown as IosHost["pickers"],
    secrets: { redact: (text) => text, excerpt: (text) => text } as IosHost["secrets"],
  };
  return { createIosHost: () => iosHost };
});

const REPLY = "The beds are watered.";
const NOTES = "# Beds\n\nWater the roses first.\n";
const MB = 1024 * 1024;

let engine: Engine;
let home: string;
let runtime: Runtime;
let botId: string;

/** Resolves with what `pick` finds in the runtime's state, as soon as it finds it. */
function until<T>(pick: (state: ClawtrateState) => T | undefined | null | false): Promise<T> {
  return new Promise((resolve) => {
    const check = () => {
      const found = pick(runtime.client.state);
      if (found === undefined || found === null || found === false) return;
      stop();
      resolve(found);
    };
    const stop = runtime.client.store.subscribe(check);
    check();
  });
}

const stamp = () => ({
  gatewayId: runtime.client.state.connection.gatewayId,
  target: runtime.client.state.connection.target,
});

/** A program a look finds signed in, with a default model that runs fast and one that doesn't. */
class LookedAgent extends ScriptedAgent {
  async look(): Promise<AgentLook> {
    return {
      found: true,
      signedIn: true,
      models: [
        {
          id: "garden-large",
          name: "Garden Large",
          isDefault: true,
          efforts: ["low", "medium", "high"],
          defaultEffort: "medium",
          fast: true,
        },
        { id: "garden-small", name: "Garden Small", isDefault: false, efforts: [], fast: false },
      ],
    };
  }
}

beforeAll(async () => {
  const ownerSecret = randomBytes(32).toString("base64url");
  const agent = new LookedAgent({
    turns: [
      [
        { type: "say", pieces: ["The beds", " are watered."] },
        // What the program offers by name, as it says once a session starts.
        {
          type: "commands",
          commands: [
            { name: "prune", kind: "skill", description: "Cuts back what has overgrown." },
            { name: "seed", kind: "skill", description: "Sows the next row." },
            { name: "review", kind: "command", description: "Reviews the changes." },
          ],
        },
      ],
      [{ type: "ask", id: "wait", kind: "question", prompt: "Which bed next?" }],
    ],
  });
  engine = await startEngine({
    home: (home = join(tempDir("mobile-engine-"), "home")),
    ownerSecret,
    agents: new Map([["codex", agent]]),
    env: {},
  });
  hint.url = `ws://127.0.0.1:${engine.port}/ws`;
  hint.credential = ownerSecret;
  runtime = (await import("../src/runtime.ts")).startRuntime();
  await until((state) => state.connection.status === "connected");
  ({ botId } = await runtime.send({
    type: "createBot",
    name: "Ada",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Looks after the garden.",
    stamp: stamp(),
  }));
});

afterAll(async () => {
  runtime?.client.stop();
  await engine?.close();
});

describe("the app on an engine", () => {
  it("lists the engine's bots, sends a message, shows the reply, and stops a run", async () => {
    expect(runtime.setupCodes).toBeUndefined();
    const listed = await until((state) => state.bots.find((bot) => bot.id === botId));
    expect(listed.name).toBe("Ada");

    const { key } = await runtime.send({
      type: "createTask",
      botId,
      text: "Water the beds",
      label: null,
    });
    await runtime.send({ type: "openSession", key });
    const done = await until((state) => {
      const transcript = state.transcripts[key];
      return transcript?.runs[0]?.state === "completed" && transcript;
    });
    expect(
      done.items.map((item) => [
        item.role,
        item.blocks[0]?.kind === "text" ? item.blocks[0].text : null,
      ]),
    ).toEqual([
      ["user", "Water the beds"],
      ["assistant", REPLY],
    ]);
    // Home's row for the bot shows the engine's preview of its newest message, the reply.
    await until(
      (state) =>
        homeModel(state, {}, Date.now()).rows.find((row) => row.bot.id === botId)?.preview ===
        REPLY,
    );

    await runtime.send({
      type: "sendMessage",
      key,
      text: "And next?",
      mode: "auto",
      attachmentIds: [],
    });
    const running = await until(
      (state) =>
        state.transcripts[key]?.runs[1]?.state === "waiting" && state.transcripts[key]!.runs[1]!,
    );
    await runtime.send({ type: "stopRun", key, runId: running.id });
    await until((state) => state.transcripts[key]?.runs[1]?.state === "stopped");
  });

  it("#8479: a chat settled here is not kept as one that another device took away", async () => {
    const { key } = await runtime.send({ type: "newTask", botId, label: "Beds" });
    const task = await until((state) => state.tasksByBot[botId]?.find((each) => each.key === key));
    const { connection, bots } = runtime.client.state;
    const chat: OpenChat = {
      ...{ gatewayId: connection.gatewayId!, bot: bots.find(({ id }) => id === botId)!, task },
      ...{ listed: true, on: connection.connectedAt, read: true },
    };
    const settle = (at = stamp()) =>
      runtime.send({ type: "archiveTask", key, stop: false, stamp: at });
    await expect(settle({ ...stamp(), target: -1 })).rejects.toThrow();
    // Refused here, it can still go by another device.
    expect(isHeld(chat, { ...runtime.client.state, tasksByBot: {} })).toBe(true);
    await settle();
    await until((state) => !state.tasksByBot[botId]?.some((each) => each.key === key));
    expect(isHeld(chat, runtime.client.state)).toBe(false);
  });

  it("#4531: on iPhone an engine brief can be turned on and changed once under its own revision", async () => {
    const made = await runtime.send({
      type: "createBriefRoutine",
      input: {
        botId,
        name: "Morning brief",
        text: "Write my brief.",
        schedule: {
          kind: "cron",
          expr: "30 7 * * 1-5",
          tz: "UTC",
          everyMs: null,
          at: null,
          name: null,
        },
        target: "other",
        reads: [{ kind: "overnight" }],
        deliver: { chat: true, phone: false },
      },
      stamp: stamp(),
    });
    if (made.status !== "saved") throw new Error(made.status);
    const { id, change } = made.routine;
    expect(change).toBeTruthy();
    const update = {
      type: "updateBriefRoutine",
      id,
      ifChange: change!,
      edit: { deliver: { chat: true, phone: true } },
      stamp: stamp(),
    } as const;
    expect(await runtime.send(update)).toMatchObject({
      status: "saved",
      routine: { id, deliver: { chat: true, phone: true }, reads: [{ kind: "overnight" }] },
    });
    expect(
      await runtime.send({ ...update, edit: { reads: [{ kind: "questions" }] } }),
    ).toMatchObject({
      status: "refused",
      error: "the routine has changed since.",
    });
  });

  it("refuses what the engine doesn't answer as not available", async () => {
    const at = stamp();
    const refused = [
      runtime.send(
        { type: "readUsage", botId, period: "today", timeZone: "UTC", detail: true, stamp: at },
        () => true,
      ),
      runtime.send({ type: "readComposerMenu", key: null, trigger: "/" }),
      runtime.client.readProfileSkillFile(botId, at, "skills/prune/SKILL.md"),
    ];
    expect(runtime.client.state.connection.briefs).toBe(true);
    for (const each of refused) await expect(each).rejects.toThrow(NOT_AVAILABLE);
    // "@" lists the engine's bots.
    expect(await runtime.send({ type: "readComposerMenu", key: null, trigger: "@" })).toEqual([
      { kind: "bot", name: "Ada", description: null, insert: "@Ada", botId },
    ]);
    // The engine stays connected: a refusal is the command's alone.
    expect(runtime.client.state.connection.status).toBe("connected");
  });

  it("answers the bot profile from what the engine gives", async () => {
    const at = stamp();
    await until((state) => state.accounts.models.length > 0);
    await expect(runtime.client.refreshProfileBot(botId, at)).resolves.toBeUndefined();
    expect(await runtime.client.readProfileSettings(botId, at)).toEqual({
      model: { text: "codex/default", cut: false },
      hasOwnModel: false,
      fast: false,
      gatewayFast: null,
      effort: { text: "medium", cut: false },
    });
    // The agent's default, by its name and what it runs today, with that model's efforts.
    expect(
      await runtime.client.readProfileModel(botId, at, {
        provider: "codex",
        model: "default",
        account: null,
      }),
    ).toMatchObject({
      name: "Codex picks",
      today: "Garden Large",
      levels: ["low", "medium", "high"],
      supportsFast: true,
    });
    // Its instructions as the engine reads its files.
    const [agents] = await runtime.send({ type: "readBotInstructions", botId, stamp: at });
    await runtime.send({
      type: "writeBotInstruction",
      botId,
      name: "AGENTS.md",
      content: "Water the beds at dawn.",
      expectedHash: agents!.hash,
      stamp: at,
    });
    expect(await runtime.client.readProfileInstruction(botId, at, "AGENTS.md")).toEqual({
      text: "Water the beds at dawn.",
      cut: false,
    });
    // The job it was made with.
    expect(await runtime.client.readProfileInstruction(botId, at, "SOUL.md")).toEqual({
      text: "Looks after the garden.\n",
      cut: false,
    });
    // Its skills by name and description, never on or off or a path: one in the bot's own folder
    // has a card, its text; the agent's own has none, and none is read for it.
    const folder = join(home, "bots", botId, "skills", "prune");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "Cut back to the second bud.");
    const skill = (name: string, description: string, hasCard: boolean) => ({
      key: name,
      name: { text: name, cut: false },
      description: { text: description, cut: false },
      enabled: null,
      hasCard,
      path: null,
    });
    // The engine lists what the agent offered once the first test's turn has said so: wait for it.
    await vi.waitFor(async () =>
      expect(await runtime.client.readProfileSkills(botId, at)).toEqual({
        rows: [
          skill("prune", "Cuts back what has overgrown.", true),
          skill("seed", "Sows the next row.", false),
        ],
        truncated: false,
      }),
    );
    expect(await runtime.client.readProfileSkillCard(botId, at, "prune")).toEqual({
      text: "Cut back to the second bud.",
      cut: false,
    });
    // The fast switch saves, and the read after it shows what was saved: no false failure.
    for (const on of [true, false]) {
      await runtime.send({ type: "setBotFastMode", botId, on, stamp: at });
      expect((await runtime.client.readProfileSettings(botId, at)).fast).toBe(on);
    }
    // Another connection's profile is never answered.
    await expect(
      runtime.client.readProfileSettings(botId, { ...at, gatewayId: "elsewhere" }),
    ).rejects.toThrow("The bot profile is unavailable on this connection.");
  });

  it("sends the credential to the engine it was started on and no other address", async () => {
    const elsewhere = "wss://elsewhere.example/ws";
    await expect(runtime.send({ type: "connect", url: elsewhere, token: null })).rejects.toThrow(
      NOT_AVAILABLE,
    );
    await expect(runtime.client.connect({ url: elsewhere })).rejects.toThrow(NOT_AVAILABLE);
    await expect(
      runtime.send({ type: "connect", url: "ws://127.0.0.1:1/ws", token: null }),
    ).rejects.toThrow(NOT_AVAILABLE);
    expect(host.opened.every((url) => url === hint.url)).toBe(true);
    expect(runtime.client.state.connection).toMatchObject({
      status: "connected",
      gatewayUrl: hint.url,
    });
  });

  it("holds a message's files to the engine's limits, in its words, and sends them", async () => {
    // The composer checks a message against the same limits.
    expect(runtime.client.state.connection.sendLimits).toBe(ENGINE_SEND_LIMITS);
    const picture = { uri: "file:///garden.png", name: "garden.png", mimeType: "image/png" };
    runtime.attached.add("large", [{ ...picture, bytes: 32 * MB + 1 }]);
    await expect(runtime.attached.send("large", async () => null)).rejects.toThrow(
      /^garden\.png is too large\. Files can be up to 32 MB\.$/,
    );
    // A picture of 32 MB is room taken, not a refusal: the gateway's limit is far smaller.
    runtime.attached.add("ceiling", [{ ...picture, bytes: 32 * MB }]);
    await expect(runtime.attached.send("ceiling", async () => null)).rejects.toThrow(
      /^garden\.png: /,
    );

    const { key } = await runtime.send({ type: "createTask", botId, text: "Notes", label: null });
    await runtime.send({ type: "openSession", key });
    const notes = { uri: "file:///notes.md", name: "notes.md", mimeType: "text/markdown" };
    runtime.attached.add("notes", [{ ...notes, bytes: new TextEncoder().encode(NOTES).length }]);
    await runtime.attached.send("notes", (attachmentIds) =>
      runtime.send({ type: "sendMessage", key, text: "Read these", mode: "auto", attachmentIds }),
    );
    const sent = await until((state) =>
      state.transcripts[key]?.items.find((item) => item.attachments?.length),
    );
    // The engine gives a file its type from its bytes and name.
    expect(sent.attachments).toEqual([
      {
        fileId: expect.any(String),
        fileName: "notes.md",
        mimeType: "text/plain",
        sizeBytes: NOTES.length,
      },
    ]);
    // What Save reads a file over 5 MB with, from the engine this runtime is on.
    const back: Uint8Array[] = [];
    const file = runtime.handedFile!(stamp(), key, sent.attachments![0]!.fileId!);
    for await (const piece of file.pieces()) back.push(piece);
    expect(Buffer.concat(back).toString()).toBe(NOTES);
  });

  it("links a task the engine lists, from its own list, and none it doesn't or while not connected", async () => {
    const { key } = await runtime.send({ type: "createTask", botId, text: "Roses", label: null });
    const engineId = runtime.client.state.connection.gatewayId!;
    const title = (await until((state) => state.tasksByBot[botId]?.find((t) => t.key === key)))
      .title;
    expect(runtime.client.linkTasks([key, "not-a-task"])).toEqual([
      { link: { gateway: engineId, key }, title },
    ]);
    // A client of the same engine that hasn't connected links nothing.
    const idle = engineClient(
      (url) => new WebSocket(url) as never,
      hint.url,
      { credential: hint.credential },
      new AttachmentStore({ newId: randomUUID }),
    );
    expect(idle.client.linkTasks([key])).toEqual([]);
    idle.client.stop();
  });

  it("#4325: tells the engine it lists the files a bot asks to send another bot", async () => {
    const sent: string[] = [];
    const phone = engineClient(
      (url) => {
        const socket = new WebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = (data: string) => {
          sent.push(data);
          send(data);
        };
        return socket as never;
      },
      hint.url,
      { credential: hint.credential },
      new AttachmentStore({ newId: randomUUID }),
    );
    await phone.client.connect({ url: hint.url });
    const said = () =>
      sent.map((data) => JSON.parse(data)).find(({ kind }) => kind === "connection.understands");
    await vi.waitFor(() => expect(said()).toBeDefined());
    expect(said().payload).toMatchObject({ files: true });
    phone.client.stop();
  });

  it("#5191: tells the engine its card shows the whole draft a bot asks to save", async () => {
    const sent: string[] = [];
    const phone = engineClient(
      (url) => {
        const socket = new WebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = (data: string) => {
          sent.push(data);
          send(data);
        };
        return socket as never;
      },
      hint.url,
      { credential: hint.credential },
      new AttachmentStore({ newId: randomUUID }),
    );
    await phone.client.connect({ url: hint.url });
    const said = () =>
      sent.map((data) => JSON.parse(data)).find(({ kind }) => kind === "connection.understands");
    await vi.waitFor(() => expect(said()).toBeDefined());
    expect(said().payload).toMatchObject({ drafts: true });
    phone.client.stop();
  });

  it.each([
    ["Studio", "Studio"],
    [" ", "your computer"],
  ])(
    "#5572: on the engine's own credential the phone names a computer called %j as %s, never this Mac",
    async (host, place) => {
      const there = await startEngine({
        home: join(tempDir("mobile-engine-"), "home"),
        ownerSecret: hint.credential,
        agents: new Map(),
        env: {},
        computer: { host, os: "macOS 27.0", arch: "arm64" },
      });
      const url = `ws://127.0.0.1:${there.port}/ws`;
      const phone = engineClient(
        (at) => new WebSocket(at) as never,
        url,
        { credential: hint.credential },
        new AttachmentStore({ newId: randomUUID }),
      );
      try {
        await phone.client.connect({ url });
        await vi.waitFor(() => expect(phone.client.state.connection.status).toBe("connected"));
        const { connection } = phone.client.state;
        const codex = (status: string) => ({ provider: "codex", status }) as GatewayAccount;
        // New bot's line under Create and its rows; the Runs on sheet's rows.
        expect(engineCreateLine(codex("missing"), true, engineMachine(connection)!)).toBe(
          `Codex isn't signed in on ${place}, so it can't run this bot.`,
        );
        expect(engineState(codex("not-found"), engineMachine(connection)!)).toBe(`Not on ${place}`);
        expect(WORKS_ON_WORDS.signedInOn(machineName(connection))).toBe(`Signed in on ${place}`);
      } finally {
        phone.client.stop();
        await there.close();
      }
    },
  );

  it("keeps drafts in memory", () => {
    const at = runtime.drafts.place(runtime.client.state.connection, "agent:ada:roses").key;
    runtime.drafts.set(at, "Water the roses");
    expect(runtime.drafts.get(at)).toBe("Water the roses");
  });
});

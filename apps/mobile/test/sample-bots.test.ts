import {
  botMainConversation,
  callFromStep,
  ClawtrateClient,
  gatewayStamp,
  splitDrafts,
} from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canWrite } from "../../../packages/ui/src/access.ts";
import { DRAFTS_KEY } from "../src/drafts.ts";
import { homeModel, taskRows } from "../src/lists.ts";
import { engineReadOnly } from "../src/presentation/access.ts";
import { withQuestions } from "../src/presentation/questions.ts";
import { withRunActivity } from "../src/presentation/run-activity.ts";
import { createSampleBots, SAMPLE_READ_ONLY, SAMPLE_REPLY } from "../src/sample-bots.ts";
import { chatRows } from "../src/transcript.ts";

afterEach(() => vi.unstubAllGlobals());

const main = (sample: ReturnType<typeof createSampleBots>) =>
  botMainConversation("otto", sample.client.state.tasksByBot.otto).key;

const sendText = (sample: ReturnType<typeof createSampleBots>, key: string, text: string) =>
  sample.send({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });

describe("sample bots", () => {
  it("F-675: reads and sends entirely on the phone with no socket or HTTP request", async () => {
    const socket = vi.fn();
    const fetch = vi.fn();
    vi.stubGlobal("WebSocket", socket);
    vi.stubGlobal("fetch", fetch);
    const sample = createSampleBots();
    const { connection, bots, tasksByBot } = sample.client.state;
    expect(connection.gatewayName).toBe("Sample bots");
    expect(connection.gatewayUrl).toBeNull();
    expect(connection.paired).toBe(false);
    expect(canWrite(connection)).toBe(false);
    expect(bots.map((bot) => bot.name)).toEqual(["Otto", "Marlow", "Pip"]);
    for (const bot of bots) {
      expect(bot.theme).toBeTruthy();
      expect(tasksByBot[bot.id]!.filter((task) => task.isMain)).toHaveLength(1);
      expect(tasksByBot[bot.id]!.filter((task) => !task.isMain)).toHaveLength(2);
      for (const task of tasksByBot[bot.id]!) expect(task.preview).not.toMatch(/\*\*/);
      expect((await sample.send({ type: "readBotJob", botId: bot.id })).job).toBeTruthy();
    }
    const key = main(sample);
    await sample.send({ type: "openSession", key });
    await sendText(sample, key, "Check the fan.");
    await sample.send({ type: "retry" });
    await sample.send({ type: "closeSession", key });
    expect(socket).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("F-675: sends exactly one fixed reply per message and changes only that chat and its row", async () => {
    const sample = createSampleBots();
    const before = structuredClone(sample.client.state);
    const key = main(sample);
    const { messageId } = await sendText(sample, key, "Water the herbs.");
    await sendText(sample, key, "/anything");
    const after = sample.client.state;
    const { items, listedAs, ...unchanged } = after.transcripts[key]!;
    expect(items.slice(0, -4)).toEqual(before.transcripts[key]!.items);
    expect(items.slice(-4).map((item) => [item.role, item.blocks[0]])).toEqual([
      ["user", { kind: "text", text: "Water the herbs." }],
      ["assistant", { kind: "text", text: SAMPLE_REPLY }],
      ["user", { kind: "text", text: "/anything" }],
      ["assistant", { kind: "text", text: SAMPLE_REPLY }],
    ]);
    expect(items.at(-4)?.messageId).toBe(messageId);
    expect(listedAs).toEqual({ updatedAt: items.at(-1)!.timestamp, preview: SAMPLE_REPLY });
    const was = before.transcripts[key]!;
    expect({ ...unchanged, items: was.items, listedAs: was.listedAs }).toEqual(was);
    expect({
      ...after,
      transcripts: { ...after.transcripts, [key]: was },
    }).toEqual({
      ...before,
      tasksByBot: {
        ...before.tasksByBot,
        otto: before.tasksByBot.otto!.map((task) =>
          task.key === key ? { ...task, ...listedAs } : task,
        ),
      },
    });
    await expect(
      sample.send({ type: "createTask", botId: "otto", text: "New", label: null }),
    ).rejects.toThrow(SAMPLE_READ_ONLY);
    await expect(sample.send({ type: "setShowChannelChats", on: true })).rejects.toThrow(
      SAMPLE_READ_ONLY,
    );
    expect(sample.client.state).toBe(after);
  });

  it("F-675: a sent message's reply and time show on Home and in the bot's tasks, as a real bot's do", async () => {
    let clock = new Date(2026, 11, 6, 9, 0).getTime();
    const sample = createSampleBots(() => clock);
    const home = () => homeModel(sample.client.state, {}, clock).rows;
    const pip = () => home().find((row) => row.bot.id === "pip")!;
    const errands = sample.client.state.tasksByBot.pip!.find(
      (task) => task.title === "Saturday errands",
    )!;
    const before = pip();
    clock += 30 * 60_000;
    await sendText(sample, errands.key, "Add the post office.");
    const after = pip();
    expect(before.preview).not.toBe(SAMPLE_REPLY);
    expect(after.preview).toBe(SAMPLE_REPLY);
    expect(after.time).not.toBe(before.time);
    expect(home()[0]!.bot.id).toBe("pip");
    const [first] = taskRows(sample.client.state.tasksByBot.pip!, {}, clock);
    expect(first).toMatchObject({ title: "Saturday errands", time: after.time });
  });

  it("F-675: breaks equal-time task ties by key, matching groupTasks", async () => {
    const clock = new Date(2026, 11, 6, 9, 0).getTime();
    const sample = createSampleBots(() => clock);
    const byTitle = (title: string) =>
      sample.client.state.tasksByBot.pip!.find((task) => task.title === title)!;
    const picnic = byTitle("Plan a picnic");
    const errands = byTitle("Saturday errands");
    await sendText(sample, picnic.key, "Pack napkins.");
    await sendText(sample, errands.key, "Add the post office.");
    expect(sample.client.state.tasksByBot.pip!.map((task) => task.key)).toEqual([
      errands.key,
      picnic.key,
      byTitle("Pip").key,
    ]);
  });

  it("F-675: drops sent and unsent messages on exit and keeps no saved gateway", async () => {
    const sample = createSampleBots();
    await sample.drafts.ready;
    const key = main(sample);
    const draft = sample.drafts.place(sample.client.state.connection, key).key;
    sample.drafts.set(draft, "A private draft");
    await sendText(sample, key, "A private message");
    expect(sample.drafts.get(draft)).toBe("A private draft");
    expect(await sample.storage.get(DRAFTS_KEY)).toBeNull();
    expect(await sample.client.savedSettings()).toBeNull();
    sample.leave();
    expect(sample.drafts.get(draft)).toBe("");
    expect(sample.client.state.transcripts).toEqual({});
    await expect(sendText(sample, key, "Too late")).rejects.toThrow(SAMPLE_READ_ONLY);
    const next = createSampleBots();
    expect(next.client.state.transcripts[main(next)]?.items).toHaveLength(2);
    expect(await next.client.savedSettings()).toBeNull();
  });

  it("F-675: draws folded activity, an answered question and a draft from the built-in history", () => {
    const { state } = createSampleBots().client;
    const rows = (botId: string, title: string, name: string) => {
      const task = state.tasksByBot[botId]!.find((item) => item.title === title)!;
      const transcript = state.transcripts[task.key]!;
      const base = chatRows(task, transcript, name, Date.now(), { connected: true, closed: false });
      return withRunActivity(
        withQuestions(base, transcript, state.connection),
        transcript,
        false,
        callFromStep,
        undefined,
        () => false,
      );
    };
    const work = rows("otto", "Free up space", "Otto");
    expect(work.some(({ kind }) => kind === "action")).toBe(false);
    expect(work.find((row) => row.kind === "activity")?.details).toMatchObject([
      { kind: "action" },
    ]);
    expect(work.find((row) => row.kind === "bot")?.text).toContain("There are 24 GB free now.");
    const picnic = rows("pip", "Plan a picnic", "Pip").find((row) => row.kind === "question");
    expect(picnic?.card).toMatchObject({ status: "answered", answers: { time: ["Lunch"] } });
    const draft = rows("marlow", "Write a garden note", "Marlow").find((row) => row.kind === "bot");
    expect(splitDrafts(draft!.text).some(({ type }) => type === "draft")).toBe(true);
  });

  it("F-675: runs on a client in the engine's shape, which reads as a session that may only read", async () => {
    const socket = vi.fn();
    vi.stubGlobal("WebSocket", socket);
    const sample = createSampleBots();
    const { client, session } = sample;
    expect(client).not.toBeInstanceOf(ClawtrateClient);
    const { connection } = client.state;
    expect(connection).toMatchObject({ engine: true, computer: "Sample bots", scopes: ["read"] });
    expect(engineReadOnly(connection)).toBe(true);
    expect(client.store.get()).toBe(client.state);
    // The session answers what the screens send, as the engine's does.
    expect((await session.apply({ type: "readBotJob", botId: "pip" })).job).toBeTruthy();
    expect(session.openTasks().size).toBe(0);
    expect(session.computerViewer()).toBeNull();
    const key = main(sample);
    // The engine's rule for a link: the sample's id is no engine's, so no chip links a task.
    expect(client.linkTasks([key])).toEqual([]);
    const stamp = gatewayStamp(connection);
    await expect(client.connect({ url: "ws://example.test" })).rejects.toThrow(SAMPLE_READ_ONLY);
    await expect(client.readComposerMenu(key, "/")).rejects.toThrow(SAMPLE_READ_ONLY);
    await expect(
      client.readProfileModel("otto", stamp, { provider: "openai", model: "gpt", account: null }),
    ).rejects.toThrow(SAMPLE_READ_ONLY);
    expect(() => client.peekTakeBack(key, "message")).toThrow(SAMPLE_READ_ONLY);
    await expect(
      client.readUsage({ botId: null, period: "week", timeZone: "UTC", detail: false }),
    ).rejects.toThrow("Unsupported method");
    await expect(session.apply({ type: "readUsageLimits", stamp })).rejects.toThrow(
      "Unsupported method",
    );
    expect(await client.readProfileSettings("otto", stamp)).toMatchObject({ hasOwnModel: false });
    expect(socket).not.toHaveBeenCalled();
  });
});

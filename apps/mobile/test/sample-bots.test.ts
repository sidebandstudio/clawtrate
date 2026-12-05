import { botMainConversation, splitDrafts } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canWrite } from "../../../packages/ui/src/access.ts";
import { DRAFTS_KEY } from "../src/drafts.ts";
import { createSampleBots, SAMPLE_READ_ONLY, SAMPLE_REPLY } from "../src/sample-bots.ts";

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

  it("F-675: sends exactly one fixed reply per message and changes only that chat", async () => {
    const sample = createSampleBots();
    const before = structuredClone(sample.client.state);
    const key = main(sample);
    const { messageId } = await sendText(sample, key, "Water the herbs.");
    await sendText(sample, key, "/anything");
    const after = sample.client.state;
    const { items, ...unchanged } = after.transcripts[key]!;
    expect(items.slice(0, -4)).toEqual(before.transcripts[key]!.items);
    expect(items.slice(-4).map((item) => [item.role, item.blocks[0]])).toEqual([
      ["user", { kind: "text", text: "Water the herbs." }],
      ["assistant", { kind: "text", text: SAMPLE_REPLY }],
      ["user", { kind: "text", text: "/anything" }],
      ["assistant", { kind: "text", text: SAMPLE_REPLY }],
    ]);
    expect(items.at(-4)?.messageId).toBe(messageId);
    expect({ ...unchanged, items: before.transcripts[key]!.items }).toEqual(
      before.transcripts[key],
    );
    expect({
      ...after,
      transcripts: { ...after.transcripts, [key]: before.transcripts[key]! },
    }).toEqual(before);
    await expect(
      sample.send({ type: "createTask", botId: "otto", text: "New", label: null }),
    ).rejects.toThrow(SAMPLE_READ_ONLY);
    await expect(sample.send({ type: "setShowChannelChats", on: true })).rejects.toThrow(
      SAMPLE_READ_ONLY,
    );
    expect(sample.client.state).toBe(after);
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

  it("has a completed action, an answered question and a marked draft in the built-in history", () => {
    const { state } = createSampleBots().client;
    const transcript = (botId: string, title: string) =>
      state.transcripts[state.tasksByBot[botId]!.find((task) => task.title === title)!.key]!;
    const work = transcript("otto", "Free up space");
    expect(work.runs[0]?.state).toBe("completed");
    expect(work.runs[0]?.steps[0]?.status).toBe("done");
    const picnic = transcript("pip", "Plan a picnic");
    expect(picnic.questions[0]?.status).toBe("answered");
    expect(picnic.questions[0]?.answers).toEqual({ time: ["Lunch"] });
    const draft = transcript("marlow", "Write a garden note").items[1]?.blocks[0];
    expect(
      draft?.kind === "text" && splitDrafts(draft.text).some(({ type }) => type === "draft"),
    ).toBe(true);
  });
});

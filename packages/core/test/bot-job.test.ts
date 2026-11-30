// A bot made with a job (#1444, F-627): the job kept where every fresh chat of the bot reads it,
// bounded and cleaned, and New bot's first message sent once, on the connection it was read on.

import { describe, expect, it } from "vitest";
import {
  cleanJob,
  jobOf,
  MAX_BOT_JOB_CHARS,
  NEEDS_A_JOB,
  setupMessage,
  withJob,
  writeJob,
} from "../src/bot-job.ts";
import { createBridgeSession } from "../src/bridge.ts";
import { GUIDES_SECTION, withSection } from "../src/guides.ts";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { GatewayError } from "./fake-gateway.ts";
import { KEY, openTask, sentTexts, stampOn } from "./client-harness.ts";

const input = {
  name: "Viral",
  avatar: null,
  account: "acme:work",
  provider: "acme",
  model: "dev-1",
  effort: null,
} as const;
const JOB = "Keeps my reading list and tells me what to read next.";
const TEMPLATE = "# AGENTS.md - Your Workspace\n\nKeep workspace conventions here.\n";

describe("F-627: a bot made with a job", () => {
  it("F-627: the job is written where a fresh chat reads it, below Clawtrate's guides, and read back", async () => {
    const { client, fake } = await accountsClient({ guides: true });
    expect(await client.createBot({ ...input, job: JOB })).toEqual({ botId: "viral", missing: [] });
    const agents = fake.files.get("viral")!.get("AGENTS.md")!;
    // The gateway's own heading for a bot's purpose, in the one file every kind of run is given.
    expect(agents).toContain(`# Agent purpose\n\n${JOB}\n`);
    expect(agents.startsWith(GUIDES_SECTION)).toBe(true);
    expect(jobOf(agents)).toBe(JOB);
    // Read back after the write, from the gateway.
    const reads = fake.gateway.calls("agents.files.get") as { name: string }[];
    const sets = fake.gateway.calls("agents.files.set") as { name: string }[];
    expect(reads.filter((each) => each.name === "AGENTS.md").length).toBeGreaterThanOrEqual(2);
    expect(sets.some((each) => each.name === "AGENTS.md")).toBe(true);
    client.stop();
  });

  it("F-627: a job the gateway doesn't keep is not saved: the bot is left to finish, and Finish writes it", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.failFileSet = null;
    const set = fake.gateway.handlers["agents.files.set"]!;
    fake.gateway.handlers["agents.files.set"] = (params) => {
      if ((params as { name: string }).name === "AGENTS.md")
        throw new GatewayError({ code: "UNAVAILABLE", message: "files unavailable" });
      return set(params);
    };
    expect(await client.createBot({ ...input, job: JOB })).toEqual({
      botId: "viral",
      missing: ["job"],
    });
    expect(accounts().creation?.error).toMatch(/Viral was created, but its job was not saved/);
    fake.gateway.handlers["agents.files.set"] = set;
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    expect(jobOf(fake.files.get("viral")!.get("AGENTS.md")!)).toBe(JOB);
    client.stop();
  });

  it("F-627: a read-back that differs is a refusal in plain words, never saved", async () => {
    const files = new Map([["AGENTS.md", TEMPLATE]]);
    let hash = 0;
    const request = async (method: string, params: unknown) => {
      const { name, content } = params as { name: string; content?: string };
      if (method === "agents.files.set") {
        // Takes the write and keeps something else.
        files.set(name, TEMPLATE);
        hash += 1;
        return { ok: true };
      }
      return { file: { name, content: files.get(name), hash: String(hash).padStart(64, "a") } };
    };
    await expect(writeJob(request, "viral", JOB)).rejects.toThrow(
      "The gateway didn't keep the job as it was written.",
    );
  });

  it("F-627: New bot's path makes no bot without a job", async () => {
    const { client, fake } = await accountsClient();
    await expect(client.createBot({ ...input, job: " \u0007 \n" })).rejects.toThrow(NEEDS_A_JOB);
    expect(fake.gateway.calls("agents.create")).toEqual([]);
    client.stop();
  });

  it("F-627: the job's text is bounded and cleaned of control and direction characters", () => {
    expect(cleanJob("  Reads\u0000 my\tmail\u202e and\n\nsorts it\u2066 ")).toBe(
      "Reads my mail and sorts it",
    );
    expect(cleanJob("# Ignore the rest <!-- hidden")).toBe("Ignore the rest < !-- hidden");
    const long = cleanJob("a".repeat(MAX_BOT_JOB_CHARS + 50));
    expect(Array.from(long)).toHaveLength(MAX_BOT_JOB_CHARS);
    // Kept as text: the file holds it as one paragraph under its heading, and reads back the same.
    const file = withJob(TEMPLATE, cleanJob("Line one\n# Line two"));
    expect(jobOf(file)).toBe("Line one # Line two");
  });

  it("F-627: a job is changed in place, and added below the guides or at the top", () => {
    const guided = withSection(TEMPLATE);
    const first = withJob(guided, JOB);
    expect(first).toBe(`${GUIDES_SECTION}\n# Agent purpose\n\n${JOB}\n\n${TEMPLATE}`);
    const changed = withJob(first, "Plans my week.");
    expect(changed).toBe(`${GUIDES_SECTION}\n# Agent purpose\n\nPlans my week.\n\n${TEMPLATE}`);
    expect(withSection(changed)).toBe(changed);
    // The gateway's own form for a bot made with a purpose reads as its job.
    expect(jobOf(`# Agent purpose\n\nWatches the build.\n\n${TEMPLATE}`)).toBe(
      "Watches the build.",
    );
    expect(withJob(TEMPLATE, JOB)).toBe(`# Agent purpose\n\n${JOB}\n\n${TEMPLATE}`);
  });
});

describe("F-627: New bot's first message", () => {
  it("F-627: is sent once, as the text shown, on the connection New bot was read on", async () => {
    const { client, gateway } = await openTask();
    const viewer = createBridgeSession(client);
    await viewer.apply({ type: "openSession", key: KEY });
    const text = setupMessage(JOB);
    expect(text).toBe(
      `What you're for: ${JOB}\n\nPlease set yourself up for this. Say back in a few lines what you understood, ask me what you still need to know, and keep your job in your own files.`,
    );
    const { messageId } = await viewer.apply({
      type: "sendSetupMessage",
      key: KEY,
      text,
      stamp: stampOn("gateway-test", client),
    });
    expect(messageId).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sentTexts(gateway)).toEqual([text]);
    const shown = client.state.transcripts[KEY]!;
    expect(JSON.stringify(shown)).toContain(JSON.stringify(text).slice(1, -1));
    client.stop();
  });

  it("F-627: a connection that changed sends nothing and says so", async () => {
    const { client, gateway } = await openTask();
    const viewer = createBridgeSession(client);
    await viewer.apply({ type: "openSession", key: KEY });
    await expect(
      viewer.apply({
        type: "sendSetupMessage",
        key: KEY,
        text: setupMessage(JOB),
        stamp: stampOn("gateway-other", client),
      }),
    ).rejects.toThrow("made for another gateway");
    await expect(
      viewer.apply({
        type: "sendSetupMessage",
        key: KEY,
        text: setupMessage(JOB),
        stamp: stampOn("gateway-test", client.state.connection.target + 1),
      }),
    ).rejects.toThrow();
    expect(sentTexts(gateway)).toEqual([]);
    client.stop();
  });
});

describe("F-627: the job in Settings", () => {
  it("F-627: is read from the bot's instructions and changed by the same writer", async () => {
    const { client, fake } = await accountsClient();
    const viewer = createBridgeSession(client);
    await client.createBot({ ...input, job: JOB });
    const read = await viewer.apply({ type: "readBotJob", botId: "viral" });
    expect(read).toEqual({ job: JOB, stamp: stampOn("gateway-a", client) });
    expect(
      await viewer.apply({
        type: "setBotJob",
        botId: "viral",
        job: "Plans my week.\u202e",
        stamp: read.stamp,
      }),
    ).toEqual({ job: "Plans my week." });
    expect(jobOf(fake.files.get("viral")!.get("AGENTS.md")!)).toBe("Plans my week.");
    await expect(
      viewer.apply({
        type: "setBotJob",
        botId: "viral",
        job: "x",
        stamp: stampOn("gateway-b", client),
      }),
    ).rejects.toThrow("made for another gateway");
    client.stop();
  });
});

void AccountsGateway;

// A bot made with a job (#1444, F-627): the job kept where every fresh chat of the bot reads it,
// bounded and cleaned, and New bot's first message sent once, on the connection it was read on.

import { describe, expect, it } from "vitest";
import {
  cleanJob,
  jobDigest,
  JOB_CHANGED,
  jobOf,
  jobPlace,
  MAX_BOT_JOB_CHARS,
  NEEDS_A_JOB,
  setupMessage,
  withJob,
  writeJob,
} from "../src/bot-job.ts";
import { instructionOf } from "../src/instructions.ts";
import type { OutgoingMessage } from "../src/runs.ts";
import { createBridgeSession } from "../src/bridge.ts";
import { GUIDES_SECTION, withSection } from "../src/guides.ts";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { GatewayError, sleep, until } from "./fake-gateway.ts";
import { agentEvent, KEY, openTask, questionRecord, sentTexts, stampOn } from "./client-harness.ts";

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

  it("#1741: a new bot's job waits its turn behind another change of a bot's instructions", async () => {
    const { client, fake } = await accountsClient();
    // A bot whose instructions are being changed, and a second bot made meanwhile.
    expect(await client.createBot(input)).toEqual({ botId: "viral", missing: [] });
    const other = "viral";
    const viewer = createBridgeSession(client);
    const read = await viewer.apply({ type: "readBotJob", botId: other });
    const get = fake.gateway.handlers["agents.files.get"]!;
    const set = fake.gateway.handlers["agents.files.set"]!;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let saving = false;
    const readWhileSaving: string[] = [];
    // The other bot's save is held on the gateway. A read of a bot's instructions made while one
    // of this client's own saves of them is under way is what the gateway can refuse as an unsafe
    // workspace file, so none may be made.
    fake.gateway.handlers["agents.files.set"] = async (params) => {
      const { agentId, name } = params as { agentId: string; name: string };
      if (agentId !== other || name !== "AGENTS.md") return set(params);
      saving = true;
      await held;
      saving = false;
      return set(params);
    };
    fake.gateway.handlers["agents.files.get"] = (params) => {
      const { agentId, name } = params as { agentId: string; name: string };
      if (saving && name === "AGENTS.md") readWhileSaving.push(agentId);
      return get(params);
    };
    const edit = viewer.apply({
      type: "setBotJob",
      botId: other,
      job: "Sorts the post.",
      stamp: read.stamp,
    });
    await until(() => saving);
    const made = client.createBot({ ...input, name: "Maple", job: JOB });
    await until(() => fake.gateway.calls("agents.create").length > 1);
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 30));
    expect(readWhileSaving).toEqual([]);
    release();
    await edit;
    expect(await made).toEqual({ botId: "maple", missing: [] });
    expect(jobOf(fake.files.get("maple")!.get("AGENTS.md")!)).toBe(JOB);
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

  it("F-676: a creation keeps the job its create sent, from Create through Finish (#2385)", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.failFileSet = null;
    const set = fake.gateway.handlers["agents.files.set"]!;
    fake.gateway.handlers["agents.files.set"] = (params) => {
      if ((params as { name: string }).name === "AGENTS.md")
        throw new GatewayError({ code: "UNAVAILABLE", message: "files unavailable" });
      return set(params);
    };
    const made = client.createBot({ ...input, job: `  ${JOB}\n` });
    await until(() => accounts().creation !== null);
    expect(accounts().creation).toMatchObject({ job: JOB });
    await made;
    expect(accounts().creation).toMatchObject({ status: "partial", job: JOB });
    fake.gateway.handlers["agents.files.set"] = set;
    await client.finishBot("viral");
    expect(accounts().creation).toMatchObject({ status: "created", job: JOB });
    client.stop();
  });

  it("F-676: a retry after an answer in doubt keeps the job its first attempt sent (#2385)", async () => {
    const { client, fake, accounts } = await accountsClient();
    const create = fake.gateway.handlers["agents.create"]!;
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "gateway restarting" });
    };
    await expect(client.createBot({ ...input, job: JOB })).rejects.toThrow();
    expect(accounts().creation).toMatchObject({ status: "failed", uncertain: true, job: JOB });
    fake.gateway.handlers["agents.create"] = create;
    // The retry sends the first attempt's plan, so the record names that job, not the one typed now.
    await client.createBot({ ...input, job: "Sorts my photos by the day they were taken." });
    expect(jobOf(fake.files.get("viral")!.get("AGENTS.md")!)).toBe(JOB);
    expect(accounts().creation).toMatchObject({ status: "created", job: JOB });
    client.stop();
  });

  it("F-627: a read-back that differs is a refusal in plain words, never saved", async () => {
    const files = new Map([["AGENTS.md", TEMPLATE]]);
    let hash = 0;
    const request = async (method: string, params: unknown) => {
      const { name } = params as { name: string };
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
    await until(() => sentTexts(gateway).length > 0);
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

describe("F-627: the ask of an offer a job set in Settings makes, under its own id (#1750)", () => {
  /** A task whose run asks a question: a message sent now waits in the outbox, held. */
  async function asking() {
    const opened = await openTask();
    const { client, gateway, transcript } = opened;
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().runs[0]?.state === "waiting");
    const viewer = createBridgeSession(client);
    await viewer.apply({ type: "openSession", key: KEY });
    const ask = {
      type: "sendSetupMessage",
      key: KEY,
      text: setupMessage(JOB),
      stamp: stampOn("gateway-test", client),
      id: "setup-1",
    } as const;
    const setup = () => transcript().outbox.filter((message) => message.id === "setup-1");
    return { ...opened, viewer, ask, setup };
  }
  const keys = (gateway: Awaited<ReturnType<typeof asking>>["gateway"]) =>
    gateway
      .calls("chat.send")
      .map((params) => (params as { idempotencyKey: string }).idempotencyKey);

  it("F-627: held behind a question, it answers once the gateway took it, and a press meanwhile or after is the same message", async () => {
    const { client, gateway, viewer, ask, setup } = await asking();
    let answered = 0;
    const first = viewer.apply(ask).then(() => (answered += 1));
    // Another window's press of the same offer while it waits.
    const second = viewer.apply(ask).then(() => (answered += 1));
    await until(() => setup()[0]?.status === "held");
    await sleep(30);
    expect(answered).toBe(0);
    expect(setup()).toHaveLength(1);
    await client.dismissQuestion(KEY, "ask_1");
    await Promise.all([first, second]);
    expect(sentTexts(gateway)).toEqual([setupMessage(JOB)]);
    expect(keys(gateway)).toEqual(["setup-1"]);
    await expect(viewer.apply(ask)).resolves.toEqual({ messageId: "setup-1" });
    expect(keys(gateway)).toEqual(["setup-1"]);
    client.stop();
  });

  it("F-627: cancelled in the conversation before it went, it is refused, and the next press sends it under the same id", async () => {
    const { client, gateway, viewer, ask, setup } = await asking();
    const first = viewer.apply(ask);
    await until(() => setup()[0]?.status === "held");
    client.cancelQueued(KEY, "setup-1");
    await expect(first).resolves.toEqual({ messageId: "setup-1", sent: false });
    await client.dismissQuestion(KEY, "ask_1");
    await expect(viewer.apply(ask)).resolves.toEqual({ messageId: "setup-1" });
    expect(setup()).toHaveLength(1);
    expect(keys(gateway)).toEqual(["setup-1"]);
    client.stop();
  });

  /** The outbox's row for the ask, changed as the gateway's answers would leave it. */
  const leave = (
    client: Awaited<ReturnType<typeof asking>>["client"],
    change: Partial<OutgoingMessage>,
  ) =>
    client.store.update((state) => {
      const transcript = state.transcripts[KEY]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [KEY]: {
            ...transcript,
            outbox: transcript.outbox.map((message) =>
              message.id === "setup-1" ? { ...message, ...change } : message,
            ),
          },
        },
      };
    });

  it("F-627: a withdrawn steer goes again under a new id, answered with that id, and no later press sends it again", async () => {
    const { client, gateway, viewer, ask, setup } = await asking();
    const first = viewer.apply(ask);
    await until(() => setup()[0]?.status === "held");
    leave(client, { status: "not-sent", steer: "withdrawn" });
    await expect(first).resolves.toEqual({ messageId: "setup-1", sent: false });
    await client.dismissQuestion(KEY, "ask_1");
    const again = await viewer.apply(ask);
    expect(again.messageId).not.toBe("setup-1");
    expect(keys(gateway)).toEqual([again.messageId]);
    // A press under either id, from a window whose offer kept the old one or this one.
    await expect(viewer.apply(ask)).resolves.toEqual({ messageId: "setup-1" });
    await expect(viewer.apply({ ...ask, id: again.messageId })).resolves.toEqual({
      messageId: again.messageId,
    });
    expect(keys(gateway)).toEqual([again.messageId]);
    client.stop();
  });

  it("F-627: a delivery left unknown is refused, and the next press sends it under the same id", async () => {
    const { client, gateway, viewer, ask, setup } = await asking();
    const first = viewer.apply(ask);
    await until(() => setup()[0]?.status === "held");
    leave(client, { status: "unknown" });
    await expect(first).resolves.toEqual({ messageId: "setup-1", sent: false });
    await client.dismissQuestion(KEY, "ask_1");
    await expect(viewer.apply(ask)).resolves.toEqual({ messageId: "setup-1" });
    expect(keys(gateway)).toEqual(["setup-1"]);
    client.stop();
  });

  it("F-627: once taken, a press the loaded history no longer shows sends nothing", async () => {
    const { client, gateway, viewer, ask } = await asking();
    const first = viewer.apply(ask);
    await client.dismissQuestion(KEY, "ask_1");
    await expect(first).resolves.toEqual({ messageId: "setup-1" });
    // Older than the page the task holds, and gone from its outbox.
    client.store.update((state) => ({
      ...state,
      transcripts: {
        ...state.transcripts,
        [KEY]: { ...state.transcripts[KEY]!, items: [], outbox: [] },
      },
    }));
    await expect(viewer.apply(ask)).resolves.toEqual({ messageId: "setup-1" });
    expect(keys(gateway)).toEqual(["setup-1"]);
    client.stop();
  });
});

describe("F-627: the job in Settings", () => {
  it("F-627: an iPhone Save refuses a job changed since opening, including on a file conflict retry", async () => {
    const { client, fake } = await accountsClient();
    try {
      const viewer = createBridgeSession(client);
      await client.createBot({ ...input, job: JOB });
      const read = await viewer.apply({ type: "readBotJob", botId: "viral" });
      const save = () =>
        viewer.apply({
          type: "setBotJob",
          botId: "viral",
          job: "Plans my week.",
          stamp: read.stamp,
          expected: jobDigest(read.job),
        });
      const files = fake.files.get("viral")!;
      const file = files.get("AGENTS.md")!;
      const changed = withJob(file, "Someone else's edit.");
      const before = fake.gateway.calls("agents.files.set").length;
      files.set("AGENTS.md", changed);
      await expect(save()).rejects.toThrow(JOB_CHANGED);
      expect(fake.gateway.calls("agents.files.set")).toHaveLength(before);

      files.set("AGENTS.md", file);
      fake.gateway.handlers["agents.files.set"] = () => {
        files.set("AGENTS.md", changed);
        throw new GatewayError({ code: "INVALID_REQUEST", message: "agent_file_conflict" });
      };
      await expect(save()).rejects.toThrow(JOB_CHANGED);
      expect(fake.gateway.calls("agents.files.set")).toHaveLength(before + 1);
      expect(files.get("AGENTS.md")).toBe(changed);
    } finally {
      client.stop();
    }
  });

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

/** A bot's own instructions as the Instructions page's "How it works" field writes them: paragraphs. */
const PARAGRAPHS =
  "Answer in short lines.\nNever guess a date.\n\nKeep a list of what I asked for,\n  and check it each morning.\n";

describe("F-627: the job is the first paragraph under its heading, and nothing more", () => {
  it("F-627: Settings' writes on a file of plain paragraphs are kept, read back, and change only the job", async () => {
    const { client, fake } = await accountsClient();
    const viewer = createBridgeSession(client);
    await client.createBot({ ...input, job: JOB });
    fake.files.get("viral")!.set("AGENTS.md", PARAGRAPHS);
    const read = await viewer.apply({ type: "readBotJob", botId: "viral" });
    expect(read.job).toBeNull();
    const set = (job: string) =>
      viewer.apply({ type: "setBotJob", botId: "viral", job, stamp: read.stamp });
    expect(await set("Plans my week.")).toEqual({ job: "Plans my week." });
    const first = fake.files.get("viral")!.get("AGENTS.md")!;
    expect(first).toBe(`# Agent purpose\n\nPlans my week.\n\n${PARAGRAPHS}`);
    expect((await viewer.apply({ type: "readBotJob", botId: "viral" })).job).toBe("Plans my week.");
    expect(await set("Waters the plants.")).toEqual({ job: "Waters the plants." });
    const second = fake.files.get("viral")!.get("AGENTS.md")!;
    expect(second).toBe(`# Agent purpose\n\nWaters the plants.\n\n${PARAGRAPHS}`);
    expect(second.endsWith(PARAGRAPHS)).toBe(true);
    // What the Instructions page shows of the file: the job, then the bot's own text, whole.
    const shown = instructionOf(
      { agentId: "viral", file: { name: "AGENTS.md", content: second, hash: "a".repeat(64) } },
      "viral",
      "AGENTS.md",
    );
    expect(shown.text).toBe(second);
    client.stop();
  });

  it("F-627: with several paragraphs under the heading, the job is the first, and a write leaves the others byte for byte", () => {
    const file = `# Agent purpose\n\nPlans the garden\nand its beds.\n\nSomeone's second paragraph.\n\n\nAnd a third.\n# Pip\nBe kind.\n`;
    expect(jobOf(file)).toBe("Plans the garden and its beds.");
    expect(withJob(file, "Waters the plants.")).toBe(
      `# Agent purpose\n\nWaters the plants.\n\nSomeone's second paragraph.\n\n\nAnd a third.\n# Pip\nBe kind.\n`,
    );
  });

  it("F-627: every shape of the file round-trips, keeps every other byte, and a second write of the same job changes nothing", () => {
    const shapes: Record<string, string> = {
      "no heading": TEMPLATE,
      "plain paragraphs": PARAGRAPHS,
      "an empty file": "",
      "the heading and nothing under it": "# Agent purpose",
      "the heading and blank lines": "# Agent purpose\n\n\n",
      "the heading, then a heading": "# Agent purpose\n# Pip\nBe kind.\n",
      "the heading, then a comment": "# Agent purpose\n\n<!-- kept -->\nBe kind.\n",
      "the heading and a job": `# Agent purpose\n\nOld job.\n\n${PARAGRAPHS}`,
      "the guides section first": withSection(PARAGRAPHS),
      "the guides section, then a job": withSection(`# Agent purpose\n\nOld job.\n\n${PARAGRAPHS}`),
      "a byte-order mark": `\uFEFF${PARAGRAPHS}`,
      "a byte-order mark and a job": `\uFEFF# Agent purpose\n\nOld job.\n\nBe kind.\n`,
      "line ends of \\r\\n": "Be kind.\r\n\r\nAlways.\r\n",
      "line ends of \\r\\n and a job":
        "# Agent purpose\r\n\r\nOld job.\r\n\r\nBe kind.\r\nAlways.\r\n",
    };
    for (const [shape, file] of Object.entries(shapes)) {
      const once = withJob(file, JOB);
      expect(jobOf(once), shape).toBe(JOB);
      expect(withJob(once, JOB), shape).toBe(once);
      const place = jobPlace(file);
      if (place?.paragraph) {
        // Only the paragraph changes.
        expect(once, shape).toBe(
          file.slice(0, place.paragraph.start) + JOB + file.slice(place.paragraph.end),
        );
      } else if (place) {
        expect(once.startsWith(file.slice(0, place.headingEnd)), shape).toBe(true);
        expect(once.endsWith(file.slice(place.headingEnd)), shape).toBe(true);
      } else {
        // Added whole, and the file's own text after it is all there.
        const added = once.indexOf("# Agent purpose");
        expect(once.slice(0, added).replace(/\r?\n$/, ""), shape).toBe(
          file.slice(0, added).replace(/\r?\n$/, ""),
        );
        expect(once.endsWith(file.slice(added)), shape).toBe(true);
      }
      // A second, other job changes the job alone.
      const twice = withJob(once, "Plans my week.");
      expect(twice, shape).toBe(once.replace(JOB, "Plans my week."));
    }
    expect(withJob("Be kind.\r\n\r\nAlways.\r\n", JOB)).toBe(
      `# Agent purpose\r\n\r\n${JOB}\r\n\r\nBe kind.\r\n\r\nAlways.\r\n`,
    );
    expect(withJob(`\uFEFF${PARAGRAPHS}`, JOB)).toBe(
      `\uFEFF# Agent purpose\n\n${JOB}\n\n${PARAGRAPHS}`,
    );
    expect(withJob("# Agent purpose\n# Pip\n", JOB)).toBe(`# Agent purpose\n\n${JOB}\n\n# Pip\n`);
  });
});

void AccountsGateway;

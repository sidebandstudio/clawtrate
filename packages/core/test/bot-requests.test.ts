// A bot makes a bot with the person (#1444, F-628): the request is a write of its own among
// the run's steps, read strictly, judged by the test a rename is held to, and made at most once a
// run; Undo removes only the bot it made, and only while nobody has written to it.

import { describe, expect, it } from "vitest";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import type { BotDeleteRead } from "../src/bot-delete.ts";
import { judgeAsk, type RunFacts, type RunStepFacts } from "../src/bot-names.ts";
import { emptyActivity } from "../src/runs.ts";
import {
  judgeNewBot,
  MAX_NEW_BOT_REQUEST_CHARS,
  newBotLineWords,
  newBotWrites,
  parseNewBotRequest,
  undoOffered,
  undoRequest,
  writtenTo,
  type NewBotLine,
} from "../src/bot-requests.ts";

const JOB = "Keeps my reading list and tells me what to read next.";
const BLOCK = `Name: Wren\nJob: ${JOB}\n`;
const step = (toolName: string, args: unknown, ok = true): RunStepFacts => ({
  toolName,
  args: JSON.stringify(args),
  ok,
});
const asked = (answer: string) => step("ask_user", { questions: [{ question: answer }] });
const write = (content: string, path = "NEW-BOT.md") => step("write", { path, content });
/** The run in the bot's own main conversation: two question cards, then the block. */
const STEPS = [asked("What should it be called?"), asked("What is it for?"), write(BLOCK)];
/** The person's own message, sent from this device in this conversation. */
const mine = (steps: RunStepFacts[] = STEPS): RunFacts => ({
  sentHere: true,
  text: "Make me a new bot",
  attachments: false,
  steered: false,
  steps,
});
const judge = (over: Partial<Parameters<typeof judgeNewBot>[0]> = {}) =>
  judgeNewBot({ steps: STEPS, facts: mine(), own: true, control: true, ...over });

describe("F-628: the request is a write of the bot's own, read strictly", () => {
  it("F-628: a name line and a job line, and nothing else, is a request", () => {
    expect(parseNewBotRequest(BLOCK)).toEqual({ name: "Wren", job: JOB });
    expect(parseNewBotRequest(`Name: Wren\nJob: ${JOB}`)).toEqual({ name: "Wren", job: JOB });
    for (const text of [
      `Name: Wren\nJob: ${JOB}\nModel: big`,
      `Job: ${JOB}\nName: Wren`,
      "Name: Wren\n",
      `Name:\nJob: ${JOB}`,
      `name: Wren\nJob: ${JOB}`,
      `Name: ${"W".repeat(41)}\nJob: ${JOB}`,
      `Name: Wren\nJob: ${"a".repeat(401)}`,
      `Name: Wren\nJob: ${"a".repeat(MAX_NEW_BOT_REQUEST_CHARS)}`,
      `Name: Wren\nJob: \u0007`,
    ])
      expect(parseNewBotRequest(text), text.slice(0, 40)).toBeNull();
    // A bot's text: cleaned as a name and as a job are.
    expect(parseNewBotRequest("Name: Wr\u202een\nJob: Reads\u0000 my mail")).toEqual({
      name: "Wren",
      job: "Reads my mail",
    });
  });

  it("F-628: only a whole-file write of NEW-BOT.md in the run's steps counts; an edit or a read never does", () => {
    expect(newBotWrites(STEPS)).toEqual([{ index: 2, request: { name: "Wren", job: JOB } }]);
    expect(
      newBotWrites([step("edit", { path: "NEW-BOT.md", oldText: "a", newText: BLOCK })]),
    ).toEqual([{ index: 0, request: null }]);
    expect(newBotWrites([write(BLOCK, "notes/NEW-BOT.md"), write(BLOCK, "OTHER.md")])).toEqual([]);
    expect(newBotWrites([step("read", { path: "NEW-BOT.md" })])).toEqual([]);
    expect(newBotWrites([{ ...write(BLOCK), ok: false }])).toEqual([]);
  });

  it("F-628: a block already in the file before the run makes nothing", () => {
    // The run only read the file: there is no write of it among its steps to take a request from.
    expect(judge({ steps: [step("read", { path: "NEW-BOT.md" })], facts: mine([]) })).toBeNull();
    expect(judge({ steps: [asked("Hi")], facts: mine([asked("Hi")]) })).toBeNull();
  });
});

describe("F-628: a bot is made only for the person's own ask, where it was asked", () => {
  it("F-628: made when the bot wrote it in its own main conversation, for the person's own message, with full control", () => {
    expect(judge()).toEqual({ kind: "make", request: { name: "Wren", job: JOB } });
  });

  it("F-628: a block written by a run a routine started makes nothing", () => {
    // A routine's run isn't the owner's message sent from this device: nothing can be judged as asked.
    expect(judge({ facts: null })).toMatchObject({ kind: "refused", reason: "not-asked" });
  });

  it("F-628: another bot's message, a chat app or another device's run makes nothing", () => {
    expect(judge({ facts: { ...mine(), sentHere: false, text: null } })).toMatchObject({
      kind: "refused",
      reason: "not-asked",
    });
    expect(judge({ facts: { ...mine(), steered: true } })).toMatchObject({ reason: "not-asked" });
  });

  it("F-628: a write that follows an outside read makes nothing", () => {
    for (const before of [
      step("web_fetch", { url: "https://example.test" }),
      step("read", { path: "notes.md" }),
      step("sessions_history", { sessionKey: "agent:pip:main" }),
    ]) {
      const steps = [before, ...STEPS];
      expect(judge({ steps, facts: mine(steps) }), before.toolName!).toMatchObject({
        kind: "refused",
        reason: "outside",
      });
    }
    // A file handed over with the message is outside content too.
    expect(judge({ facts: { ...mine(), attachments: true } })).toMatchObject({ reason: "outside" });
  });

  it("F-628: a request written in a task's conversation, or by a bot other than the conversation's own, makes nothing", () => {
    expect(judge({ own: false })).toMatchObject({ kind: "refused", reason: "not-asked" });
    expect(newBotLineWords(line({ status: "refused", reason: "not-asked" }))).toBe(
      "No bot was made: only a message you send here can ask for one.",
    );
  });

  it("F-628: the same request written by a bot in its own main conversation makes the bot, whichever bot it is", () => {
    // Nothing about which bot it is decides: only where it was asked, and by whom.
    expect(judge({ own: true })).toEqual({ kind: "make", request: { name: "Wren", job: JOB } });
  });

  it("F-628: a connection without full control makes nothing", () => {
    expect(judge({ control: false })).toMatchObject({ kind: "refused", reason: "no-control" });
  });

  it("F-628: a second block in the same run makes nothing more", () => {
    const steps = [...STEPS, write(`Name: Heron\nJob: ${JOB}\n`)];
    expect(judge({ steps, facts: mine(steps) })).toEqual({
      kind: "make",
      request: { name: "Wren", job: JOB },
    });
  });
});

const line = (over: Partial<NewBotLine> = {}): NewBotLine => ({
  botId: "clawtrate-main-bot",
  run: "run-1",
  stamp: { gatewayId: "gateway-a", target: 1 },
  status: "made",
  name: "Wren",
  job: JOB,
  made: "wren",
  createdAt: 1_700,
  reason: null,
  error: null,
  stays: false,
  filesKept: false,
  ...over,
});
const read = (over: Partial<BotDeleteRead> = {}): BotDeleteRead => ({
  stamp: { gatewayId: "gateway-a", target: 1 },
  botId: "wren",
  listed: true,
  main: false,
  name: "Wren",
  nameDigest: "0".repeat(64),
  confirm: { text: "Wren", by: "name" },
  createdAt: 1_700,
  workspace: "/srv/claw/workspaces/wren",
  folder: "own",
  sharedWith: [],
  sharedOmitted: 0,
  ...over,
});
const empty = { tasksByBot: {}, transcripts: {} };

describe("F-628: Made, with Open and Undo", () => {
  it("F-628: the line says Made and what became of it", () => {
    expect(newBotLineWords(line())).toBe("Made Wren");
    expect(newBotLineWords(line({ status: "undone" }))).toBe("Wren was removed.");
    expect(newBotLineWords(line({ status: "refused", reason: "not-asked" }))).toBe(
      "No bot was made: only a message you send here can ask for one.",
    );
  });

  it("F-628: Undo removes exactly the bot made, with the delete's own checks", () => {
    expect(undoOffered(line(), empty)).toBe(true);
    expect(undoRequest(line(), read(), false)).toEqual({
      request: {
        botId: "wren",
        stamp: { gatewayId: "gateway-a", target: 1 },
        deleteFiles: false,
        reviewed: {
          nameDigest: "0".repeat(64),
          createdAt: 1_700,
          workspace: "/srv/claw/workspaces/wren",
          folder: "own",
          sharedWith: [],
          sharedOmitted: 0,
        },
        typed: "Wren",
      },
    });
  });

  it("F-628: Undo isn't offered once anybody has written to the bot, and refuses then", () => {
    const sent = {
      tasksByBot: {},
      transcripts: { "agent:wren:main": { items: [{}], outbox: [] } },
    } as never;
    expect(writtenTo(sent, "wren")).toBe(true);
    expect(undoOffered(line(), sent)).toBe(false);
    const tasked = { tasksByBot: { wren: [{ key: "agent:wren:t1" }] }, transcripts: {} } as never;
    expect(undoOffered(line(), tasked)).toBe(false);
    expect(undoRequest(line(), read(), true)).toEqual({
      error: "Wren has been written to, so it stays.",
      stays: true,
    });
  });

  it("F-628: Undo never removes another bot: one made again under the id, or the gateway's own bot", () => {
    expect(undoRequest(line(), read({ createdAt: 1_800 }), false)).toEqual({
      error: "This is no longer the bot made here, so it stays.",
      stays: true,
    });
    expect(undoRequest(line(), read({ main: true }), false)).toMatchObject({
      error: expect.any(String),
    });
    expect(undoRequest(line(), read({ botId: "pip" }), false)).toMatchObject({
      error: expect.any(String),
    });
    expect(undoRequest(line({ createdAt: null }), read(), false)).toMatchObject({
      error: expect.any(String),
    });
    expect(undoOffered(line({ createdAt: null }), empty)).toBe(false);
    expect(undoOffered(line({ status: "undone" }), empty)).toBe(false);
  });
});

describe("F-628: judged on the steps the facts were read with", () => {
  it("F-628: facts whose steps don't hold the write make nothing, and unknown steps can't be judged", () => {
    // Outside reads and the write are among the steps this device holds, but the facts were read
    // with no steps: the write isn't found where the outside reads are checked.
    const steps = [step("web_fetch", { url: "https://example.test" }), ...STEPS];
    expect(judge({ steps, facts: mine([]) })).toBeNull();
    expect(judge({ steps, facts: { ...mine(), steps: null } })).toMatchObject({
      kind: "refused",
      reason: "not-asked",
    });
  });
});

describe("F-628: the gateway's default model, read when the app hasn't read it yet", () => {
  /** A run of Otto's main conversation that wrote the block, sent from this device. */
  async function judged(options: { failRead: boolean }) {
    const fake = new AccountsGateway();
    fake.unavailable = options.failRead;
    const { client } = await accountsClient({ gateway: fake, read: false });
    expect(client.state.accounts.status).toBe("idle");
    const inside = client as unknown as {
      runFactsOf: () => { steps: RunStepFacts[]; steered: boolean; owner: boolean };
      botNames: { factsOf: () => Promise<RunFacts> };
      judgeNewBotRun: (botId: string, key: string, run: string) => Promise<void>;
    };
    inside.runFactsOf = () => ({ steps: STEPS, steered: false, owner: true });
    inside.botNames.factsOf = async () => mine();
    await inside.judgeNewBotRun("otto", "agent:otto:main", "run-1");
    return { client, fake };
  }

  it("F-628: a fresh client whose accounts are idle reads them, and makes the bot on the default model", async () => {
    const { client, fake } = await judged({ failRead: false });
    expect(client.state.botRequests?.[0]).toMatchObject({
      status: "made",
      name: "Wren",
      made: "wren",
    });
    expect(fake.gateway.calls("agents.create")).toEqual([
      expect.objectContaining({ name: "Wren", model: "acme/dev-1" }),
    ]);
    client.stop();
  });

  it("F-628: a read that fails says so and makes nothing", async () => {
    const { client, fake } = await judged({ failRead: true });
    const made = client.state.botRequests?.[0];
    expect(made).toMatchObject({ status: "refused", reason: "unread" });
    expect(newBotLineWords(made!)).toBe(
      "No bot was made: Clawtrate couldn't read the gateway's models. Ask again in a moment.",
    );
    expect(fake.gateway.calls("agents.create")).toEqual([]);
    client.stop();
  });
});

describe("F-628: Undo never loses what was there before, or written since", () => {
  it("F-628: Undo's delete never asks for the bot's files to go, whatever its folder holds", () => {
    // A folder kept from a bot removed earlier, holding only the starting files, BOOTSTRAP.md
    // among them, and perhaps the person's own words in them: it stays too.
    for (const folder of ["own", "shared", "unknown"] as const)
      expect(undoRequest(line(), read({ folder }), false), folder).toMatchObject({
        request: { deleteFiles: false },
      });
    expect(newBotLineWords(line({ status: "undone", filesKept: true }))).toBe(
      "Wren was removed. Its files were left where they were.",
    );
  });

  it("F-628: a send of this device still on its way to the bot, in any of its conversations, counts as written to", () => {
    const sending = {
      tasksByBot: {},
      transcripts: { "agent:wren:reading": { items: [], outbox: [{}] } },
    } as never;
    expect(writtenTo(sending, "wren")).toBe(true);
    expect(undoOffered(line(), sending)).toBe(false);
  });

  it("F-628: Undo is held to its line's connection, not a fresh one", () => {
    expect(
      undoRequest(line({ stamp: { gatewayId: "gateway-a", target: 7 } }), read(), false),
    ).toMatchObject({
      request: { stamp: { gatewayId: "gateway-a", target: 7 } },
    });
  });
});

describe("F-628: Undo, against the gateway", () => {
  type Inside = {
    readBotDelete: (botId: string) => Promise<BotDeleteRead>;
    deleteBot: (request: unknown) => Promise<unknown>;
    store: { update: (change: (state: never) => unknown) => void };
  };
  async function made(over: Partial<NewBotLine> = {}, sessions: string[] = ["agent:wren:main"]) {
    const fake = new AccountsGateway();
    const { client } = await accountsClient({ gateway: fake });
    const stamp = {
      gatewayId: client.state.connection.gatewayId,
      target: client.state.connection.target,
    };
    const inside = client as unknown as Inside;
    const deletes: unknown[] = [];
    inside.readBotDelete = async () => read({ stamp });
    inside.deleteBot = async (request) => {
      deletes.push(request);
      return { kind: "answered", listed: false };
    };
    fake.gateway.handlers["sessions.list"] = () => ({ sessions: sessions.map((key) => ({ key })) });
    fake.gateway.handlers["chat.history"] = () => ({ messages: [] });
    inside.store.update(
      (state: never) =>
        ({ ...(state as object), botRequests: [line({ stamp, ...over })] }) as never,
    );
    return { client, deletes, stamp };
  }

  it("F-628: removes the bot when nothing was written to it, on the line's own connection", async () => {
    const { client, deletes, stamp } = await made();
    await client.undoNewBot("run-1", stamp);
    expect(deletes).toEqual([
      expect.objectContaining({ botId: "wren", stamp, deleteFiles: false }),
    ]);
    expect(client.state.botRequests?.[0]).toMatchObject({ status: "undone", filesKept: true });
    client.stop();
  });

  it("F-628: a fresh check of every conversation of the bot, just before the delete, refuses it", async () => {
    const { client, deletes, stamp } = await made({}, ["agent:wren:main", "agent:wren:hidden"]);
    await client.undoNewBot("run-1", stamp);
    expect(deletes).toEqual([]);
    expect(client.state.botRequests?.[0]).toMatchObject({
      status: "made",
      stays: true,
      error: "Wren has been written to, so it stays.",
    });
    client.stop();
  });

  it("F-628: a send put on its way during the delete's own reads sends no delete", async () => {
    const { client, stamp } = await made();
    const inside = client as unknown as Omit<Inside, "deleteBot"> & {
      deleteBot: (
        request: unknown,
        options?: { refusal?: () => string | null },
      ) => Promise<unknown>;
    };
    const sent: unknown[] = [];
    inside.deleteBot = async (request, options) => {
      // Another window of this device sends Wren a message while the delete reads the bot list.
      inside.store.update(
        (state: never) =>
          ({
            ...(state as object),
            transcripts: {
              "agent:wren:main": {
                ...emptyActivity,
                sessionKey: "agent:wren:main",
                status: "ready",
                items: [],
                error: null,
                hasMore: false,
                live: null,
                linkedRuns: {},
                interSession: [],
                mcpTools: {},
                outbox: [{ id: "m1", text: "Hello", status: "sending" }],
              },
            },
          }) as never,
      );
      const refused = options?.refusal?.() ?? null;
      if (refused !== null) return { kind: "not-sent", message: refused };
      sent.push(request);
      return { kind: "answered", listed: false };
    };
    await client.undoNewBot("run-1", stamp);
    expect(sent).toEqual([]);
    expect(client.state.botRequests?.[0]).toMatchObject({
      status: "made",
      stays: true,
      error: "Wren has been written to, so it stays.",
    });
    client.stop();
  });

  it("F-628: another connection or gateway than the line's refuses Undo with the fixed sentence", async () => {
    const { client, deletes, stamp } = await made();
    await client.undoNewBot("run-1", { ...stamp, gatewayId: "gateway-other" });
    expect(client.state.botRequests?.[0]?.error).toBe(
      "This change was made for another gateway, so nothing was sent.",
    );
    // Not for good: on its own connection it can still go.
    expect(client.state.botRequests?.[0]?.stays).toBe(false);
    const elsewhere = await made({ stamp: { ...stamp, target: stamp.target + 1 } });
    await elsewhere.client.undoNewBot("run-1", { ...stamp, target: stamp.target + 1 });
    expect(elsewhere.client.state.botRequests?.[0]?.error).toBe(
      "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
    );
    expect([...deletes, ...elsewhere.deletes]).toEqual([]);
    client.stop();
    elsewhere.client.stop();
  });
});

describe("F-628: a judged run is acted on once, ever", () => {
  async function runOf(scrubbed = false) {
    const fake = new AccountsGateway();
    const { client } = await accountsClient({ gateway: fake });
    const inside = client as unknown as {
      runFactsOf: () => { steps: RunStepFacts[]; steered: boolean; owner: boolean };
      botNames: { factsOf: () => Promise<RunFacts> };
      judgeNewBotRun: (botId: string, key: string, run: string) => Promise<void>;
      createBot: (input: unknown) => Promise<unknown>;
      secrets: () => string[];
    };
    inside.runFactsOf = () => ({ steps: STEPS, steered: false, owner: true });
    inside.botNames.factsOf = async () => mine();
    const creates: unknown[] = [];
    inside.createBot = async (input) => {
      creates.push(input);
      if (scrubbed) throw new Error("refused for heldtokenforthistest");
      return { botId: "wren", missing: [] };
    };
    inside.secrets = () => ["heldtokenforthistest"];
    const judge = () => inside.judgeNewBotRun("otto", "agent:otto:main", "run-1");
    return { client, creates, judge };
  }

  it("F-628: a repeated end after the line was closed never reaches Create again", async () => {
    const { client, creates, judge } = await runOf();
    await judge();
    expect(creates).toHaveLength(1);
    client.dismissNewBot("run-1");
    await judge();
    expect(creates).toHaveLength(1);
    expect(client.state.botRequestRuns).toEqual([
      { gatewayId: client.state.connection.gatewayId, run: "run-1" },
    ]);
    client.stop();
  });

  it("F-628: two ends of one run at once make one bot", async () => {
    const { client, creates, judge } = await runOf();
    await Promise.all([judge(), judge()]);
    expect(creates).toHaveLength(1);
    client.stop();
  });

  it("F-628: the gateway's words on the line have every credential taken out", async () => {
    const { client, judge } = await runOf(true);
    await judge();
    expect(client.state.botRequests?.[0]).toMatchObject({
      status: "refused",
      reason: "refused",
      error: "refused for [credential]",
    });
    client.stop();
  });
});

describe("F-628: judging fails closed", () => {
  it("F-628: a run whose steps are missing, or that read with Clawtrate's own tools first, isn't the person's ask", () => {
    expect(judgeAsk({ ...mine(), steps: null }, 0)).toEqual({ asked: false, source: null });
    for (const read of [
      "clawtrate_here",
      "clawtrate_tasks",
      "clawtrate_bots",
      "a_tool_nobody_knows",
    ]) {
      const steps = [step(read, {}), ...STEPS];
      expect(judge({ steps, facts: mine(steps) }), read).toMatchObject({
        kind: "refused",
        reason: "outside",
      });
    }
  });
});

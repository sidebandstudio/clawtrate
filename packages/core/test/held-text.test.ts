// A message that repeats a credential this device holds, as every viewer gets it from the client
// (#1955): the credential shows as `HELD_MARK`, whole and as the gateway's redaction shortens it,
// in history, in reply quotes, in inter-session messages, in a reply as it streams and in a
// message read whole for Copy; and in an action's tool output and raw call, a task's preview line
// and a search snippet (#1993).
import { describe, expect, it } from "vitest";
import { ClawtrateClient } from "../src/client.ts";
import { HELD_MARK, withoutHeld } from "../src/diagnostics.ts";
import { INTERACTIVE_SCOPES } from "../src/scopes.ts";
import type { Transcript } from "../src/types.ts";
import { FAST, KEY, URL_A, grantingGateway, openTask } from "./client-harness.ts";
import { guidesOptions, memoryStorage, testHost, tokenKey, until } from "./fake-gateway.ts";

/** Made up: this device's token for the gateway. */
const TOKEN = "qX7pZm-test-token-0000";
/** Made up: a shared gateway token typed only when reconnecting later. */
const SHARED_TOKEN = "sH4rEd-gateway-token-9999";
/** As the gateway's redaction shortens it: 12 of its start, "…" and 4 of its end (#1944). */
const CUT = `${TOKEN.slice(0, 12)}…${TOKEN.slice(-4)}`;

const holding = (token = TOKEN) =>
  memoryStorage({
    connection: JSON.stringify({ url: URL_A, token: null }),
    [tokenKey(URL_A)]: JSON.stringify({
      token,
      grantedScopes: INTERACTIVE_SCOPES,
      heldScopes: INTERACTIVE_SCOPES,
    }),
  });

const texts = (blocks: readonly { kind: string; text?: string }[]) =>
  blocks.flatMap((block) => (block.kind === "text" ? [block.text] : []));

describe("F-689: a message that repeats a credential this device holds", () => {
  it("F-689: shows it as ••• whole and shortened, in history and read whole, and leaves other text as sent", async () => {
    const gateway = grantingGateway();
    const ask = "Is the disk full… or nearly?";
    gateway.handlers["chat.history"] = () => ({
      messages: [
        { role: "user", content: ask, __openclaw: { id: "u1", seq: 1 } },
        {
          role: "assistant",
          content: [{ type: "text", text: `The setup token was ${TOKEN}, or ${CUT}.` }],
          __openclaw: { id: "a1", seq: 2, runId: "run-1" },
        },
      ],
      hasMore: false,
    });
    const { client, transcript } = await openTask({ gateway, storage: holding() });
    try {
      const shown = `The setup token was ${HELD_MARK}, or ${HELD_MARK}.`;
      expect(transcript().items.map((item) => texts(item.blocks))).toEqual([[ask], [shown]]);
      const whole = await client.readHistoryItem(KEY, transcript().items[1]!.id);
      expect(texts(whole!.blocks)).toEqual([shown]);
      expect(JSON.stringify(transcript())).not.toContain(TOKEN.slice(0, 12));
    } finally {
      client.stop();
    }
  });

  it("F-689: shows it as ••• in a reply's quote, in history and read whole", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = () => ({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: `I connected with ${TOKEN}.` }],
          __openclaw: { id: "a1", seq: 1, runId: "run-1" },
        },
        {
          role: "user",
          content: "Rotate that token.",
          __openclaw: {
            id: "u2",
            seq: 2,
            replyToId: "a1",
            replyToPreview: {
              text: `I connected with ${TOKEN}, logged as ${CUT}.`,
              senderLabel: "Otto",
            },
          },
        },
      ],
      hasMore: false,
    });
    const { client, transcript } = await openTask({ gateway, storage: holding() });
    try {
      const reply = transcript().items[1]!;
      const shown = `I connected with ${HELD_MARK}, logged as ${HELD_MARK}.`;
      expect(reply.replyTo?.text).toBe(shown);
      const whole = await client.readHistoryItem(KEY, reply.id);
      expect(whole?.replyTo?.text).toBe(shown);
      expect(JSON.stringify(transcript())).not.toContain(TOKEN.slice(0, 12));
    } finally {
      client.stop();
    }
  });

  it("F-689: shows it as ••• in a message from another session", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = () => ({
      messages: [
        {
          role: "user",
          content: `Forwarded token ${TOKEN} and ${CUT}.`,
          provenance: {
            kind: "inter_session",
            sourceSessionKey: "agent:other:main",
            sourceTool: "sessions_send",
          },
          __openclaw: { id: "m1", seq: 1 },
        },
      ],
      hasMore: false,
    });
    const { client, transcript } = await openTask({ gateway, storage: holding() });
    try {
      const shown = `Forwarded token ${HELD_MARK} and ${HELD_MARK}.`;
      expect(transcript().interSession.map((message) => message.text)).toEqual([shown]);
      expect(JSON.stringify(transcript())).not.toContain(TOKEN.slice(0, 12));
    } finally {
      client.stop();
    }
  });

  it("F-689: shows it as ••• in a reply as it streams", async () => {
    const { client, gateway, transcript } = await openTask({ storage: holding() });
    try {
      gateway.emit("chat", {
        runId: "run-1",
        sessionKey: KEY,
        seq: 1,
        state: "delta",
        message: {
          role: "assistant",
          content: [{ type: "text", text: `The setup token was ${TOKEN}` }],
        },
      });
      await until(() => transcript().runs.some((run) => run.id === "run-1"));
      const shown = `The setup token was ${HELD_MARK}`;
      expect(transcript().runs.find((run) => run.id === "run-1")!.text).toBe(shown);
      expect(transcript().live).toEqual({ runId: "run-1", text: shown });
    } finally {
      client.stop();
    }
  });

  it("F-689: re-scrubs already loaded items when the held credential set changes on reconnect", async () => {
    const gateway = grantingGateway();
    let failHistory = false;
    gateway.handlers["chat.history"] = () => {
      if (failHistory) throw new Error("history unavailable");
      return {
        messages: [
          {
            role: "assistant",
            content: [{ type: "text", text: `Shared token ${SHARED_TOKEN}.` }],
            __openclaw: { id: "a1", seq: 1, runId: "run-1" },
          },
        ],
        hasMore: false,
      };
    };
    const { client, transcript } = await openTask({ gateway, storage: holding() });
    try {
      expect(texts(transcript().items[0]!.blocks)).toEqual([`Shared token ${SHARED_TOKEN}.`]);
      failHistory = true;
      await client.connect({ url: URL_A, token: SHARED_TOKEN });
      await until(() => client.state.connection.status === "connected");
      expect(texts(transcript().items[0]!.blocks)).toEqual([`Shared token ${HELD_MARK}.`]);
      expect(JSON.stringify(transcript())).not.toContain(SHARED_TOKEN);
    } finally {
      client.stop();
    }
  });

  it("F-689: hides a longer held credential whole when another held credential is its prefix", async () => {
    const shorter = "device-token";
    const longer = "device-token-7f3a9c2e";
    const gateway = grantingGateway();
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
    gateway.handlers["chat.history"] = () => ({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: `Token is ${longer}.` }],
          __openclaw: { id: "a1", seq: 1, runId: "run-1" },
        },
      ],
      hasMore: false,
    });
    const storage = holding(shorter);
    const client = new ClawtrateClient(
      { ...testHost(gateway, storage), heldSecrets: () => [longer] },
      { ...FAST, ...guidesOptions(storage) },
    );
    try {
      await client.start();
      await until(() => client.state.discovery.status === "ready");
      client.openSession(KEY);
      await until(() => client.state.transcripts[KEY]?.status === "ready");
      const transcript = client.state.transcripts[KEY]!;
      expect(texts(transcript.items[0]!.blocks)).toEqual([`Token is ${HELD_MARK}.`]);
      const whole = await client.readHistoryItem(KEY, transcript.items[0]!.id);
      expect(texts(whole!.blocks)).toEqual([`Token is ${HELD_MARK}.`]);
      expect(JSON.stringify(transcript)).not.toContain("7f3a9c2e");
    } finally {
      client.stop();
    }
  });

  /** A bot that reads a config file holding the token, with the token on the command line. */
  const toolHistory = () => ({
    messages: [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-1",
            name: "exec",
            arguments: { command: `curl -H "Authorization: Bearer ${TOKEN}" example.invalid` },
          },
        ],
        __openclaw: { id: "a1", seq: 1, runId: "run-1" },
      },
      {
        role: "toolResult",
        toolCallId: "call-1",
        isError: false,
        content: [{ type: "text", text: `token = ${TOKEN}\nlogged = ${CUT}` }],
        __openclaw: { id: "t1", seq: 2, runId: "run-1" },
      },
    ],
    hasMore: false,
  });
  const toolStep = (transcript: Transcript) =>
    transcript.runs.flatMap((run) => run.steps).find((step) => step.kind === "tool")!;

  it("F-689: shows it as ••• in an action's tool output, whole and shortened", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = toolHistory;
    const { client, transcript } = await openTask({ gateway, storage: holding() });
    try {
      const shown = `token = ${HELD_MARK}\nlogged = ${HELD_MARK}`;
      expect(toolStep(transcript()).result?.text).toBe(shown);
      const calls = transcript().items.flatMap((item) =>
        item.blocks.flatMap((block) => (block.kind === "tool-call" ? [block] : [])),
      );
      expect(calls.map((call) => call.result?.text)).toEqual([shown]);
    } finally {
      client.stop();
    }
  });

  it("F-689: shows it as ••• in an action's raw call, kept and read whole", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = toolHistory;
    const { client, transcript } = await openTask({ gateway, storage: holding() });
    try {
      const step = toolStep(transcript());
      expect(step.argsText?.text).toContain(`Bearer ${HELD_MARK}`);
      expect(JSON.stringify(transcript())).not.toContain(TOKEN.slice(0, 12));
      const read = await client.readStepRaw(KEY, step.id);
      expect(read?.status).toBe("available");
      const raw = JSON.stringify(read);
      expect(raw).toContain(`Bearer ${HELD_MARK}`);
      expect(raw).not.toContain(TOKEN.slice(0, 12));
    } finally {
      client.stop();
    }
  });

  it("F-689: shows it as ••• in a task's preview line", async () => {
    const gateway = grantingGateway();
    const row = (preview: string) => ({
      key: KEY,
      agentId: "otto",
      label: "Disk space",
      classification: "direct",
      lastMessagePreview: preview,
      updatedAt: 100,
    });
    const listed = { sessions: [row(`The token is ${TOKEN}`)], hasMore: false };
    gateway.handlers["agents.list"] = () => ({
      defaultId: "otto",
      agents: [{ id: "otto", identity: { name: "Otto" } }],
    });
    gateway.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: listed });
    gateway.handlers["sessions.list"] = () => listed;
    const { client } = await openTask({ gateway, storage: holding() });
    const preview = () => client.state.tasksByBot.otto?.find((task) => task.key === KEY)?.preview;
    try {
      await until(() => preview() !== undefined);
      expect(preview()).toBe(`The token is ${HELD_MARK}`);
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        agentId: "otto",
        lastMessagePreview: `Logged as ${CUT}`,
        updatedAt: 200,
      });
      await until(() => preview()?.startsWith("Logged as") === true);
      expect(preview()).toBe(`Logged as ${HELD_MARK}`);
    } finally {
      client.stop();
    }
  });

  it("F-689: shows it as ••• in a search snippet, also when the token is what was searched", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.search"] = () => ({
      results: [
        {
          sessionKey: KEY,
          sessionId: "s",
          messageId: "a1",
          role: "assistant",
          timestamp: 1,
          snippet: `…the config holds ${TOKEN} and logs ${CUT}…`,
        },
      ],
    });
    const { client } = await openTask({ gateway, storage: holding() });
    try {
      for (const query of ["config", TOKEN]) {
        const found = await client.searchMessages(query, null);
        expect(found.hits.map((hit) => hit.snippet)).toEqual([
          `…the config holds ${HELD_MARK} and logs ${HELD_MARK}…`,
        ]);
      }
    } finally {
      client.stop();
    }
  });

  it("skips scanning transcript.items when the array reference is unchanged from before", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = () => ({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "Already scrubbed." }],
          __openclaw: { id: "a1", seq: 1, runId: "run-0" },
        },
      ],
      hasMore: false,
    });
    const { client, transcript } = await openTask({ gateway, storage: holding() });
    try {
      gateway.emit("chat", {
        runId: "run-1",
        sessionKey: KEY,
        seq: 1,
        state: "delta",
        message: { role: "assistant", content: [{ type: "text", text: "Starting" }] },
      });
      await until(() => transcript().runs.some((run) => run.id === "run-1"));
      const base = transcript();
      let itemReads = 0;
      const items = new Proxy(base.items, {
        get(target, prop, receiver) {
          itemReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      const before: Transcript = { ...base, items };
      const next: Transcript = {
        ...before,
        runs: base.runs.map((run) =>
          run.id === "run-1" ? { ...run, text: `Streamed ${TOKEN}` } : run,
        ),
        live: { runId: "run-1", text: `Streamed ${TOKEN}` },
      };
      const scrubbed = withoutHeld(next, [TOKEN], before);
      expect(itemReads).toBe(0);
      expect(scrubbed.items).toBe(items);
      expect(scrubbed.runs.find((run) => run.id === "run-1")!.text).toBe(`Streamed ${HELD_MARK}`);
      expect(scrubbed.live).toEqual({ runId: "run-1", text: `Streamed ${HELD_MARK}` });
    } finally {
      client.stop();
    }
  });
});

// A message that repeats a credential this device holds, as every viewer gets it from the client
// (#1955): the credential shows as `HELD_MARK`, whole and as the gateway's redaction shortens it,
// in history, in a reply as it streams and in a message read whole for Copy.
import { describe, expect, it } from "vitest";
import { HELD_MARK } from "../src/diagnostics.ts";
import { INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { KEY, URL_A, grantingGateway, openTask } from "./client-harness.ts";
import { memoryStorage, tokenKey, until } from "./fake-gateway.ts";

/** Made up: this device's token for the gateway. */
const TOKEN = "qX7pZm-test-token-0000";
/** As the gateway's redaction shortens it: 12 of its start, "…" and 4 of its end (#1944). */
const CUT = `${TOKEN.slice(0, 12)}…${TOKEN.slice(-4)}`;

const holding = () =>
  memoryStorage({
    connection: JSON.stringify({ url: URL_A, token: null }),
    [tokenKey(URL_A)]: JSON.stringify({
      token: TOKEN,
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
});

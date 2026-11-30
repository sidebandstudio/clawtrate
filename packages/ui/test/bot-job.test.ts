// A bot made with a job (#1444, F-627): New bot's field, its first message and the line when that
// wasn't sent, and the job's row in Settings. Bots are made up.
import {
  MAX_BOT_JOB_CHARS,
  NEEDS_A_JOB,
  setupMessage,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { JOB_ROW, JobRow } from "../src/bots/JobRow.tsx";
import {
  askWords,
  CREATE_AND_SET_UP,
  JOB_EXAMPLE,
  jobGiven,
  notAskedWords,
  sendSetup,
  setupAskFor,
} from "../src/bots/setup-ask.ts";

const JOB = "Keeps my reading list and tells me what to read next.";
const STAMP = { gatewayId: "gateway-a", target: 3 };

describe("F-627: New bot asks what the bot is for", () => {
  it("F-627: the dialog refuses an empty job, and one only of spaces or control characters", () => {
    expect(jobGiven("")).toBe(false);
    expect(jobGiven("  \n\t")).toBe(false);
    expect(jobGiven("\u0007\u202e")).toBe(false);
    expect(jobGiven(JOB)).toBe(true);
    // Without a job there is nothing to send either.
    expect(setupAskFor("pip", " ", STAMP)).toBeUndefined();
    expect(NEEDS_A_JOB).toBe("Say what it's for.");
  });

  it("F-627: the field's example and the button say what Create does", () => {
    expect(JOB_EXAMPLE).toBe("For example: keeps my reading list and tells me what to read next");
    expect(CREATE_AND_SET_UP).toBe("Create and set up");
    expect(MAX_BOT_JOB_CHARS).toBe(400);
  });
});

describe("F-627: the new bot's first message", () => {
  it("F-627: a first message is sent once, on the dialog's connection, and is the text shown", async () => {
    const ask = setupAskFor("pip", JOB, STAMP)!;
    expect(ask).toEqual({ botId: "pip", text: setupMessage(JOB), stamp: STAMP, state: "send" });
    const sent: unknown[] = [];
    const next = await sendSetup(
      ask,
      "agent:pip:main",
      { gatewayId: "gateway-b", target: 9 },
      async (command) => {
        sent.push(command);
        return { messageId: "m1" };
      },
    );
    expect(next).toBeNull();
    expect(sent).toEqual([
      { type: "sendSetupMessage", key: "agent:pip:main", text: setupMessage(JOB), stamp: STAMP },
    ]);
    // One already going sends nothing more.
    expect(
      await sendSetup({ ...ask, state: "sending" }, "agent:pip:main", STAMP, async (command) => {
        sent.push(command);
      }),
    ).toMatchObject({ state: "sending" });
    expect(sent).toHaveLength(1);
  });

  it("F-627: a connection that changed sends nothing and says so, with a button to ask", async () => {
    const ask = setupAskFor("pip", JOB, STAMP)!;
    const refused = await sendSetup(ask, "agent:pip:main", STAMP, async () => {
      throw new Error("This screen was made for another gateway.");
    });
    expect(refused).toEqual({ ...ask, state: "unasked" });
    expect(notAskedWords("Pip")).toBe("Pip hasn't been asked to set itself up yet.");
    expect(askWords("Pip")).toBe("Ask Pip to set up");
    // A bot opened as it is, or finished later, isn't asked by itself.
    expect(setupAskFor("pip", JOB, null)).toMatchObject({ state: "unasked" });
    const sent: unknown[] = [];
    expect(
      await sendSetup(
        { ...ask, stamp: null, state: "unasked" },
        "agent:pip:main",
        null,
        async (c) => {
          sent.push(c);
        },
      ),
    ).toMatchObject({ state: "unasked" });
    expect(sent).toEqual([]);
  });
});

describe("F-627: the job in Settings", () => {
  it("F-627: is one row, named for what it is", () => {
    const bridge = { invoke: () => new Promise(() => {}) } as unknown as ClawtrateBridge;
    const html = renderToStaticMarkup(
      createElement(
        BridgeProvider,
        { bridge },
        createElement(JobRow, {
          bot: {
            id: "pip",
            name: "Pip",
            emoji: null,
            avatarUrl: null,
            theme: null,
            model: null,
            isDefault: false,
          },
          connection: { status: "connected", canAdmin: true, connectedAt: 1 } as never,
          info: { readOnly: false } as never,
          visible: true,
          announce: () => {},
        }),
      ),
    );
    expect(JOB_ROW).toBe("What it's for");
    expect(html).toContain(`<dt>What it&#x27;s for</dt>`);
    expect(html.match(/<dt>/g)).toHaveLength(1);
  });
});

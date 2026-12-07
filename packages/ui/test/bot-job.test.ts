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
import { JOB_FIELD, settlement } from "../src/bots/settings-request.ts";
import {
  askWords,
  canChangeJob,
  jobLineShows,
  noJobWords,
  noteJobSaved,
  NOT_SET_YET,
  requestSetupAsk,
  SET_JOB,
  setSetupAskHandler,
  type SetupAsk,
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

describe("F-627: the job in Settings, for every bot", () => {
  it("F-627: every bot has the row, before its read too", () => {
    const bridge = { invoke: () => new Promise(() => {}) } as unknown as ClawtrateBridge;
    const html = renderToStaticMarkup(
      createElement(
        BridgeProvider,
        {
          bridge,
          children: null,
        },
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
    expect(html).toContain("<dt>What it&#x27;s for</dt>");
    expect(html.match(/<dt>/g)).toHaveLength(1);
    expect(NOT_SET_YET).toBe("Not set yet");
    // No place for the conversation's line to land yet: the row read replaces what is drawn.
    expect(html).not.toContain("data-bs-job");
  });

  it("F-627: a press on the conversation's line opens the row's field, once it is drawn", () => {
    const request = { botId: "pip", part: "job" as const, seq: 1 };
    expect(settlement(request, "pip", () => null)).toBeNull();
    // The row's own button is pressed, so the field opens with the cursor in it (#1647).
    expect(settlement(request, "pip", (s) => (s === "[data-bs-job]" ? "usable" : null))).toEqual({
      focus: "[data-bs-job]",
      press: true,
    });
    expect(settlement(request, "otto", () => "usable")).toBeNull();
    // The field already open: focused, never pressed again (#1647).
    expect(
      settlement(request, "pip", (s) =>
        s === JOB_FIELD || s === "[data-bs-job]" ? "usable" : null,
      ),
    ).toEqual({ focus: JOB_FIELD, press: false });
  });

  it("F-627: Change model opens the model menu, and Change account the Change account page; each where it can", () => {
    const model = { botId: "pip", part: "model" as const, seq: 1 };
    const drawn =
      (usable: string[], disabled: string[] = []) =>
      (s: string) =>
        usable.includes(s)
          ? ("usable" as const)
          : disabled.includes(s)
            ? ("disabled" as const)
            : null;
    expect(settlement(model, "pip", drawn([]))).toBeNull();
    expect(
      settlement(model, "pip", drawn(["[data-bs='account']", '[data-testid="model-select"]'])),
    ).toEqual({ focus: '[data-testid="model-select"]', press: true });
    // Below admin the menu is disabled: the first page shows, and nothing is pressed.
    expect(
      settlement(model, "pip", drawn(["[data-bs='account']"], ['[data-testid="model-select"]'])),
    ).toEqual({ focus: null, press: false });
    const account = { botId: "pip", part: "account" as const, seq: 2 };
    expect(settlement(account, "pip", drawn([]))).toBeNull();
    expect(settlement(account, "pip", drawn(["[data-bs='change']", "[data-bs-focus]"]))).toEqual({
      focus: "[data-bs='change']",
      press: true,
    });
    // No Change here: the Account page's heading, nothing pressed.
    expect(settlement(account, "pip", drawn(["[data-bs-focus]"]))).toEqual({
      focus: "[data-bs-focus]",
      press: false,
    });
    expect(settlement(account, "otto", drawn(["[data-bs='change']"]))).toBeNull();
  });

  it("F-627: the job can be changed only with admin rights, connected, on a host that isn't read-only", () => {
    const at = (canAdmin: boolean, status: "connected" | "error") => ({ canAdmin, status });
    expect(canChangeJob(at(true, "connected"), false)).toBe(true);
    expect(canChangeJob(at(true, "connected"), undefined)).toBe(true);
    expect(canChangeJob(at(false, "connected"), false)).toBe(false);
    expect(canChangeJob(at(true, "error"), false)).toBe(false);
    expect(canChangeJob(at(true, "connected"), true)).toBe(false);
  });

  it("F-627: saving a job sends nothing; Ask hands one ask to the shell, on the row's read", () => {
    const taken: SetupAsk[] = [];
    noteJobSaved("gateway:gateway-a", "pip", JOB);
    expect(taken).toEqual([]);
    const ask = setupAskFor("pip", JOB, STAMP)!;
    expect(requestSetupAsk(ask)).toBe(false);
    const forget = setSetupAskHandler((each) => taken.push(each));
    expect(requestSetupAsk(ask)).toBe(true);
    forget();
    expect(taken).toEqual([{ botId: "pip", text: setupMessage(JOB), stamp: STAMP, state: "send" }]);
  });
});

describe("F-627: the main conversation of a bot with no job", () => {
  it("F-627: says so once its read has no job, and not after a job is saved", () => {
    expect(noJobWords("Pip")).toBe("Pip has no job yet.");
    expect(SET_JOB).toBe("Set what it's for");
    expect(jobLineShows(undefined, null)).toBe(false);
    expect(jobLineShows(null, null)).toBe(true);
    expect(jobLineShows(JOB, null)).toBe(false);
    expect(jobLineShows(null, JOB)).toBe(false);
  });
});

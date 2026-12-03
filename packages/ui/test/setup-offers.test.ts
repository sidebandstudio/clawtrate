// The offer to ask a bot to set itself up after its first job is set in Settings (#1743, F-627):
// kept on this device per gateway and bot until asked or declined, shown the same in Settings and
// in the main conversation, sent once. Bots and gateways are made up.
import { setupMessage, type ConnectionState } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupOffer } from "../src/bots/JobRow.tsx";
import {
  askWords,
  canAsk,
  notAskedWords,
  sendSetup,
  setupAskFor,
  type SetupAsk,
} from "../src/bots/setup-ask.ts";
import {
  askAnswered,
  askGoing,
  declineSetup,
  jobDigest,
  MAX_SETUP_OFFERS,
  NOT_NOW,
  notSentWords,
  offeredAfterSave,
  offerScope,
  offerSetup,
  setupOffer,
} from "../src/bots/setup-offers.ts";

const JOB = "Keeps my reading list and tells me what to read next.";
const STAMP = { gatewayId: "gateway-a", target: 3 };
const A = offerScope(STAMP)!;
const B = offerScope({ gatewayId: "gateway-b" })!;

const data = new Map<string, string>();
const storage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => void data.set(key, value),
  removeItem: (key: string) => void data.delete(key),
};
beforeEach(() => {
  data.clear();
  vi.stubGlobal("localStorage", storage);
});
afterEach(() => {
  // Each test leaves no offer behind for the next.
  for (const scope of [A, B]) for (const bot of ["pip", "otto"]) declineSetup(scope, bot);
  for (let n = 0; n < MAX_SETUP_OFFERS + 8; n += 1) declineSetup(A, `bot-${n}`);
  vi.unstubAllGlobals();
});

/** An ask pressed on the offer, as the row and the line make it. */
const offerAsk = (botId: string, job: string): SetupAsk => ({
  ...setupAskFor(botId, job, STAMP)!,
  offer: { scope: A, job },
});

describe("#1743: the offer after a first job is kept until asked or declined", () => {
  it("F-627: a first job saved is offered for that bot, that job and that gateway only", () => {
    expect(setupOffer(A, "pip", JOB)).toBeNull();
    offerSetup(A, "pip", JOB);
    expect(setupOffer(A, "pip", JOB)).toBe("offered");
    expect(setupOffer(A, "otto", JOB)).toBeNull();
    expect(setupOffer(B, "pip", JOB)).toBeNull();
    // The job changed elsewhere is not the job it was offered for.
    expect(setupOffer(A, "pip", "Plans my week.")).toBeNull();
    expect(setupOffer(A, "pip", null)).toBeNull();
    // No gateway identity read: nowhere to keep it.
    expect(offerScope({ gatewayId: null })).toBeNull();
    expect(setupOffer(null, "pip", JOB)).toBeNull();
  });

  it("F-627: it is kept on this device as a digest of the job, never its text, and outlives a restart", () => {
    offerSetup(A, "pip", JOB);
    const stored = [...data.entries()];
    expect(stored).toEqual([
      [
        "clawtrate.setup-offers:gateway:gateway-a",
        JSON.stringify([{ bot: "pip", job: jobDigest(JOB) }]),
      ],
    ]);
    expect(stored.join(" ")).not.toContain("reading list");
    // Another window, or the app started again, reads the same offer from storage alone.
    data.set(
      "clawtrate.setup-offers:gateway:gateway-b",
      JSON.stringify([{ bot: "otto", job: jobDigest(JOB) }]),
    );
    expect(setupOffer(B, "otto", JOB)).toBe("offered");
  });

  it("F-627: Not now: not offered again for that job, here or after a restart", () => {
    offerSetup(A, "pip", JOB);
    declineSetup(A, "pip");
    expect(setupOffer(A, "pip", JOB)).toBeNull();
    expect(data.size).toBe(0);
    // Changing that job later is not a first job, so it isn't offered again.
    expect(offeredAfterSave(JOB, setupOffer(A, "pip", JOB))).toBe(false);
  });

  it("F-627: a first job is offered; a change follows a standing offer; a job asked for or declined, changed, is not", () => {
    expect(offeredAfterSave(null, null)).toBe(true);
    expect(offeredAfterSave(JOB, "offered")).toBe(true);
    expect(offeredAfterSave(JOB, "failed")).toBe(true);
    expect(offeredAfterSave(JOB, null)).toBe(false);
    expect(offeredAfterSave(JOB, "sending")).toBe(false);
    offerSetup(A, "pip", JOB);
    offerSetup(A, "pip", "Plans my week.");
    expect(setupOffer(A, "pip", "Plans my week.")).toBe("offered");
    expect(setupOffer(A, "pip", JOB)).toBeNull();
  });

  it("F-627: at most 32 offers a gateway, the oldest going first", () => {
    expect(MAX_SETUP_OFFERS).toBe(32);
    for (let n = 0; n < MAX_SETUP_OFFERS + 1; n += 1) offerSetup(A, `bot-${n}`, JOB);
    expect(setupOffer(A, "bot-0", JOB)).toBeNull();
    expect(setupOffer(A, "bot-1", JOB)).toBe("offered");
    expect(setupOffer(A, `bot-${MAX_SETUP_OFFERS}`, JOB)).toBe("offered");
    expect(JSON.parse(data.get("clawtrate.setup-offers:gateway:gateway-a")!)).toHaveLength(32);
  });

  it("F-627: damaged or missing storage: no offer is made up, and the window keeps its own", () => {
    data.set("clawtrate.setup-offers:gateway:gateway-a", "{not json");
    expect(setupOffer(A, "pip", JOB)).toBeNull();
    data.clear();
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    offerSetup(A, "pip", JOB);
    expect(setupOffer(A, "pip", JOB)).toBe("offered");
    declineSetup(A, "pip");
    expect(setupOffer(A, "pip", JOB)).toBeNull();
  });
});

describe("#1743: Ask sends the first message once", () => {
  it("F-627: sent: once, on the press's read, and the offer is gone for good", async () => {
    offerSetup(A, "pip", JOB);
    const ask = offerAsk("pip", JOB);
    const sent: unknown[] = [];
    askGoing(ask);
    // While it goes the offer waits, and a restart now would not offer it again.
    expect(setupOffer(A, "pip", JOB)).toBe("sending");
    expect(data.size).toBe(0);
    const next = await sendSetup(ask, "agent:pip:main", null, async (command) => {
      sent.push(command);
      return { messageId: "m1" };
    });
    expect(sent).toEqual([
      { type: "sendSetupMessage", key: "agent:pip:main", text: setupMessage(JOB), stamp: STAMP },
    ]);
    expect(askAnswered(ask, next)).toBeNull();
    expect(setupOffer(A, "pip", JOB)).toBeNull();
  });

  it("F-627: refused: nothing sent again by itself, the offer comes back saying so, and the shell keeps nothing", async () => {
    offerSetup(A, "pip", JOB);
    const ask = offerAsk("pip", JOB);
    askGoing(ask);
    let tries = 0;
    const next = await sendSetup(ask, "agent:pip:main", null, async () => {
      tries += 1;
      throw new Error("Sending to a bot needs write access, so it wasn't asked.");
    });
    expect(tries).toBe(1);
    expect(next).toMatchObject({ state: "unasked" });
    // The shell's own line (for New bot's empty conversation) isn't drawn for it: the offer is.
    expect(askAnswered(ask, next)).toBeNull();
    expect(setupOffer(A, "pip", JOB)).toBe("failed");
    expect(JSON.parse(data.get("clawtrate.setup-offers:gateway:gateway-a")!)).toEqual([
      { bot: "pip", job: jobDigest(JOB) },
    ]);
  });

  it("F-627: New bot's first message is kept by the shell as before", () => {
    const ask = setupAskFor("pip", JOB, STAMP)!;
    const unasked: SetupAsk = { ...ask, state: "unasked" };
    askGoing(ask);
    expect(setupOffer(A, "pip", JOB)).toBeNull();
    expect(askAnswered(ask, unasked)).toBe(unasked);
    expect(askAnswered(ask, null)).toBeNull();
  });
});

describe("#1743: what the offer shows, under the job and in the conversation", () => {
  const draw = (state: "offered" | "sending" | "failed", can = true) =>
    renderToStaticMarkup(
      createElement(SetupOffer, {
        bot: { name: "Pip" },
        state,
        canAsk: can,
        onAsk: () => {},
        onDecline: () => {},
      }),
    );

  it("F-627: Ask and a quiet Not now, in plain words", () => {
    const html = draw("offered");
    expect(askWords("Pip")).toBe("Ask Pip to set up");
    expect(notAskedWords("Pip")).toBe("Pip hasn't been asked to set itself up yet.");
    expect(NOT_NOW).toBe("Not now");
    expect(html).toContain(">Ask Pip to set up</button>");
    expect(html).toMatch(/data-variant="quiet"[^>]*>Not now<\/button>/);
    expect(html).not.toContain("disabled");
    expect(html).not.toContain('role="status"');
  });

  it("F-627: while it goes, Ask waits and Not now isn't offered", () => {
    const html = draw("sending");
    expect(html).toMatch(/disabled=""[^>]*>Ask Pip to set up/);
    expect(html).not.toContain("Not now");
  });

  it("F-627: refused, it says so and can be asked again", () => {
    const html = draw("failed");
    expect(notSentWords("Pip")).toBe("Couldn't send it, so Pip wasn't asked.");
    expect(html).toContain(`role="status">Couldn&#x27;t send it, so Pip wasn&#x27;t asked.</span>`);
    expect(html).toContain(">Ask Pip to set up</button>");
  });

  it("F-627: no Ask where it can't be sent: offline, without write access, on a read-only host", () => {
    const at = (canWrite: boolean, status: ConnectionState["status"]) => ({ canWrite, status });
    expect(canAsk(at(true, "connected"), false)).toBe(true);
    expect(canAsk(at(true, "connected"), undefined)).toBe(true);
    expect(canAsk(at(false, "connected"), false)).toBe(false);
    expect(canAsk(at(true, "reconnecting"), false)).toBe(false);
    expect(canAsk(at(true, "connected"), true)).toBe(false);
    const html = draw("offered", false);
    expect(html).not.toContain("Ask Pip");
    expect(html).toContain("Not now");
  });
});

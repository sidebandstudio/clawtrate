// The offer to ask a bot to set itself up after its first job is set in Settings (#1743, F-627):
// kept on this device per gateway and bot until asked or declined, shown the same in Settings and
// in the main conversation, sent once, in any number of windows and across a restart (#1750).
// Bots and gateways are made up.
import { setupMessage, type ConnectionState } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupOffer } from "../src/bots/JobRow.tsx";
import {
  askWords,
  canAsk,
  jobSaves,
  notAskedWords,
  noteJobSaved,
  savedJobFor,
  sendSetup,
  setupAskFor,
  type SetupAsk,
} from "../src/bots/setup-ask.ts";
import {
  askAnswered,
  askGoing,
  declineSetup,
  dropTakenOffers,
  jobDigest,
  keepSetupOffers,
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
const PIP = { id: "pip" };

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
const stored = () => JSON.parse(data.get("clawtrate.setup-offers:gateway:gateway-a") ?? "[]");
/** The host's answer to an ask: the gateway took it. */
const taken = (ask: SetupAsk, sent: unknown[]) =>
  sendSetup(ask, "agent:pip:main", null, async (command) => {
    sent.push(command);
    return { messageId: "m1" };
  });
/** Another window, or the app started again: its own copy of the offers, on the same storage. */
async function anotherWindow() {
  vi.resetModules();
  return import("../src/bots/setup-offers.ts");
}

describe("#1743: the offer after a first job is kept until asked or declined", () => {
  it("F-627: a first job saved is offered for that bot, that job and that gateway only", () => {
    expect(setupOffer(A, { id: "pip" }, JOB)).toBeNull();
    offerSetup(A, { id: "pip" }, JOB);
    expect(setupOffer(A, { id: "pip" }, JOB)).toBe("offered");
    expect(setupOffer(A, { id: "otto" }, JOB)).toBeNull();
    expect(setupOffer(B, { id: "pip" }, JOB)).toBeNull();
    // The job changed elsewhere is not the job it was offered for.
    expect(setupOffer(A, { id: "pip" }, "Plans my week.")).toBeNull();
    expect(setupOffer(A, { id: "pip" }, null)).toBeNull();
    // No gateway identity read: nowhere to keep it.
    expect(offerScope({ gatewayId: null })).toBeNull();
    expect(setupOffer(null, { id: "pip" }, JOB)).toBeNull();
  });

  it("F-627: it is kept on this device as a digest of the job, never its text, and outlives a restart", () => {
    offerSetup(A, { id: "pip" }, JOB);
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
    expect(setupOffer(B, { id: "otto" }, JOB)).toBe("offered");
  });

  it("F-627: Not now: not offered again for that job, here or after a restart", () => {
    offerSetup(A, { id: "pip" }, JOB);
    declineSetup(A, "pip");
    expect(setupOffer(A, { id: "pip" }, JOB)).toBeNull();
    expect(data.size).toBe(0);
    // Changing that job later is not a first job, so it isn't offered again.
    expect(offeredAfterSave(JOB, setupOffer(A, { id: "pip" }, JOB))).toBe(false);
  });

  it("F-627: a first job is offered; a change follows a standing offer; a job asked for or declined, changed, is not", () => {
    expect(offeredAfterSave(null, null)).toBe(true);
    expect(offeredAfterSave(JOB, "offered")).toBe(true);
    expect(offeredAfterSave(JOB, "failed")).toBe(true);
    expect(offeredAfterSave(JOB, null)).toBe(false);
    expect(offeredAfterSave(JOB, "sending")).toBe(false);
    offerSetup(A, { id: "pip" }, JOB);
    offerSetup(A, { id: "pip" }, "Plans my week.");
    expect(setupOffer(A, { id: "pip" }, "Plans my week.")).toBe("offered");
    expect(setupOffer(A, { id: "pip" }, JOB)).toBeNull();
  });

  it("F-627: at most 32 offers a gateway, the oldest going first", () => {
    expect(MAX_SETUP_OFFERS).toBe(32);
    for (let n = 0; n < MAX_SETUP_OFFERS + 1; n += 1) offerSetup(A, { id: `bot-${n}` }, JOB);
    expect(setupOffer(A, { id: "bot-0" }, JOB)).toBeNull();
    expect(setupOffer(A, { id: "bot-1" }, JOB)).toBe("offered");
    expect(setupOffer(A, { id: `bot-${MAX_SETUP_OFFERS}` }, JOB)).toBe("offered");
    expect(JSON.parse(data.get("clawtrate.setup-offers:gateway:gateway-a")!)).toHaveLength(32);
  });

  it("F-627: damaged or missing storage: no offer is made up, and the window keeps its own", () => {
    data.set("clawtrate.setup-offers:gateway:gateway-a", "{not json");
    expect(setupOffer(A, { id: "pip" }, JOB)).toBeNull();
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
    offerSetup(A, { id: "pip" }, JOB);
    expect(setupOffer(A, { id: "pip" }, JOB)).toBe("offered");
    declineSetup(A, "pip");
    expect(setupOffer(A, { id: "pip" }, JOB)).toBeNull();
  });
});

describe("#1743: Ask sends the first message once", () => {
  it("F-627: sent: once, on the press's read, under the offer's own message id, and the offer is gone for good", async () => {
    offerSetup(A, PIP, JOB);
    const sent: unknown[] = [];
    const going = askGoing(offerAsk("pip", JOB))!;
    // While it goes the offer waits, kept with its message id until the gateway takes it.
    expect(setupOffer(A, PIP, JOB)).toBe("sending");
    expect(going.id).toEqual(expect.any(String));
    expect(stored()).toEqual([{ bot: "pip", job: jobDigest(JOB), id: going.id }]);
    const next = await taken(going, sent);
    expect(sent).toEqual([
      {
        type: "sendSetupMessage",
        key: "agent:pip:main",
        text: setupMessage(JOB),
        stamp: STAMP,
        id: going.id,
      },
    ]);
    expect(askAnswered(going, next)).toBeNull();
    expect(setupOffer(A, PIP, JOB)).toBeNull();
    expect(data.size).toBe(0);
  });

  it("F-627: refused: nothing sent again by itself, the offer stays saying so, and the shell keeps nothing", async () => {
    offerSetup(A, PIP, JOB);
    const going = askGoing(offerAsk("pip", JOB))!;
    let tries = 0;
    const next = await sendSetup(going, "agent:pip:main", null, async () => {
      tries += 1;
      throw new Error("Sending to a bot needs write access, so it wasn't asked.");
    });
    expect(tries).toBe(1);
    expect(next).toMatchObject({ state: "unasked" });
    // The shell's own line (for New bot's empty conversation) isn't drawn for it: the offer is.
    expect(askAnswered(going, next)).toBeNull();
    expect(setupOffer(A, PIP, JOB)).toBe("failed");
    expect(stored()).toEqual([{ bot: "pip", job: jobDigest(JOB), id: going.id }]);
  });

  it("F-627: not taken under a new id (a withdrawn steer sent again): the offer's next press is that id", async () => {
    offerSetup(A, PIP, JOB);
    const going = askGoing(offerAsk("pip", JOB))!;
    const next = await sendSetup(going, "agent:pip:main", null, async () => ({
      messageId: "setup-2",
      sent: false,
    }));
    expect(next).toMatchObject({ state: "unasked", id: "setup-2" });
    expect(askAnswered(going, next)).toBeNull();
    expect(setupOffer(A, PIP, JOB)).toBe("failed");
    expect(stored()).toEqual([{ bot: "pip", job: jobDigest(JOB), id: "setup-2" }]);
    expect(askGoing(offerAsk("pip", JOB))!.id).toBe("setup-2");
  });

  it("F-627: an ask a task shows the gateway took goes, though the window that pressed it closed first", () => {
    const empty = { items: [], outbox: [] };
    const shows = [
      (id: string) => ({ ...empty, items: [{ idempotencyKey: `${id}:user` }] }),
      (id: string) => ({ ...empty, outbox: [{ id, status: "unconfirmed" }] }),
    ];
    offerSetup(A, { id: "otto" }, JOB);
    for (const task of shows) {
      offerSetup(A, PIP, JOB);
      const { id } = askGoing(offerAsk("pip", JOB))!;
      // Still held here: not taken yet.
      dropTakenOffers(A, {
        "agent:pip:main": { ...empty, outbox: [{ id, status: "held" }] } as never,
      });
      expect(setupOffer(A, PIP, JOB)).toBe("sending");
      dropTakenOffers(A, { "agent:pip:main": task(id!) as never });
      expect(setupOffer(A, PIP, JOB)).toBeNull();
      expect(setupOffer(A, { id: "otto" }, JOB)).toBe("offered");
    }
  });

  it("F-627: New bot's first message is kept by the shell as before", () => {
    const ask = setupAskFor("pip", JOB, STAMP)!;
    const unasked: SetupAsk = { ...ask, state: "unasked" };
    expect(askGoing(ask)).toBe(ask);
    expect(setupOffer(A, PIP, JOB)).toBeNull();
    expect(askAnswered(ask, unasked)).toBe(unasked);
    expect(askAnswered(ask, null)).toBeNull();
  });
});

describe("#1750: the offer in two windows, across a restart, after a reconnect, for one bot", () => {
  it("F-627: Ask in one window and then in another sends it once", async () => {
    const other = await anotherWindow();
    // The job was saved in the other window, which also kept what it wrote in its memory.
    other.offerSetup(A, PIP, JOB);
    const sent: unknown[] = [];
    const going = askGoing(offerAsk("pip", JOB))!;
    askAnswered(going, await taken(going, sent));
    // Taken out of storage here, so gone there too: its Ask, pressed on what it still showed,
    // sends nothing.
    expect(other.setupOffer(A, PIP, JOB)).toBeNull();
    expect(other.askGoing(offerAsk("pip", JOB))).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("F-627: pressed in two windows while it goes, it is one message id, which the host sends once", async () => {
    offerSetup(A, PIP, JOB);
    const other = await anotherWindow();
    const here = askGoing(offerAsk("pip", JOB))!;
    const there = other.askGoing(offerAsk("pip", JOB))!;
    expect(here.id).toEqual(expect.any(String));
    expect(there.id).toBe(here.id);
  });

  it("F-627: the app closed before the gateway took it: offered again after a restart, and the next press is the same message", async () => {
    offerSetup(A, PIP, JOB);
    const going = askGoing(offerAsk("pip", JOB))!;
    // The app quits while the message waits (its call never answered), and starts again.
    const restarted = await anotherWindow();
    expect(restarted.setupOffer(A, PIP, JOB)).toBe("offered");
    const again = restarted.askGoing(offerAsk("pip", JOB))!;
    expect(again.id).toBe(going.id);
    const sent: unknown[] = [];
    restarted.askAnswered(again, await taken(again, sent));
    expect(sent).toEqual([expect.objectContaining({ id: going.id })]);
    expect(restarted.setupOffer(A, PIP, JOB)).toBeNull();
  });

  it("F-627: after a reconnect the conversation takes the job read then, not one saved here before", () => {
    const before = jobSaves();
    noteJobSaved(A, "pip", JOB);
    offerSetup(A, PIP, JOB);
    // A read started before the save: the saved job stands, and is offered.
    expect(savedJobFor("pip", A, before)).toBe(JOB);
    // The job changed on another device; this window reconnects and reads it again.
    const since = jobSaves();
    expect(savedJobFor("pip", A, since)).toBeNull();
    expect(setupOffer(A, PIP, savedJobFor("pip", A, since) ?? "Plans my week.")).toBeNull();
    // Kept for that bot on that gateway only.
    expect(savedJobFor("otto", A, before)).toBeNull();
    expect(savedJobFor("pip", B, before)).toBeNull();
  });

  it("F-627: an offer is for the bot the gateway made: one remade under its id has none, and one deleted loses it", () => {
    const made = { id: "pip", createdAt: 1_000 };
    const remade = { id: "pip", createdAt: 2_000 };
    offerSetup(A, made, JOB);
    offerSetup(A, { id: "otto" }, JOB);
    expect(setupOffer(A, made, JOB)).toBe("offered");
    expect(setupOffer(A, remade, JOB)).toBeNull();
    // A list read on that gateway without Otto: deleted, here or elsewhere.
    keepSetupOffers(A, [made]);
    expect(setupOffer(A, made, JOB)).toBe("offered");
    expect(setupOffer(A, { id: "otto" }, JOB)).toBeNull();
    keepSetupOffers(A, [remade]);
    expect(setupOffer(A, made, JOB)).toBeNull();
    expect(data.size).toBe(0);
  });

  it("F-627: the Work pane closed and opened: the row drawn again reads the same offer, going or refused too", () => {
    offerSetup(A, PIP, JOB);
    // The row goes with the pane; drawn again, it reads the job and the gateway again.
    const drawnAgain = () => setupOffer(offerScope({ ...STAMP }), { id: "pip" }, JOB);
    expect(drawnAgain()).toBe("offered");
    const going = askGoing(offerAsk("pip", JOB))!;
    expect(drawnAgain()).toBe("sending");
    askAnswered(going, { ...going, state: "unasked" });
    expect(drawnAgain()).toBe("failed");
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

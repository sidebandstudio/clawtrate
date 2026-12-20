// New bot's optional first request (#3734), and first setup's: kept apart from the job and the
// subscription, sent only by Create and ask, exactly as written, once; and a Create whose answer
// was lost tried again under the same id, with what it sent kept as it was shown.
import {
  CHANGED_WHILE_CHOOSING,
  HostReplyLost,
  initialAccountsState,
  initialState,
  type AccountsState,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  askLabel,
  attemptAfter,
  attemptDone,
  attemptFor,
  CREATE,
  CREATE_AND_ASK,
  createOutcome,
  FILL_EXAMPLE,
  FIRST_REQUEST_EXAMPLE,
  firstRequestAsk,
  keptAttempt,
  listedSince,
  placeOnce,
  requestLine,
  unconfirmedWords,
  unsentDraft,
} from "../src/bots/first-request.ts";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

const STAMP = { gatewayId: "engine", target: 1 };
const READ = { ...STAMP, connectedAt: 9 };
const ELECTRON = "Error invoking remote method 'clawtrate:command': ";

const CODEX: GatewayAccount = {
  id: "codex:codex",
  provider: "codex",
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title: "Your ChatGPT plan",
  detail: "Through Codex on this Mac.",
};

const accounts: AccountsState = {
  ...initialAccountsState,
  status: "ready",
  modelsStatus: "ready",
  readOn: READ,
  labels: true,
  accounts: [CODEX],
  models: [
    {
      provider: "codex",
      id: "default",
      name: "Codex's default",
      available: true,
      levels: [],
      defaultLevel: null,
    },
  ],
};

const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: READ.gatewayId,
  target: READ.target,
  connectedAt: READ.connectedAt,
  canWrite: true,
  canAdmin: true,
  engine: true,
  computer: "this Mac",
};

/**
 * New bot drawn on its Runs on step, with Ada's job, the plan chosen and `request` typed; or, with
 * `first`, first setup with Juniper's job and the plan chosen.
 */
function draw(request: string | undefined, first = false) {
  const typed = request === undefined ? {} : { request };
  if (first)
    remember("first-bot", {
      target: READ.target,
      url: connection.gatewayUrl,
      gatewayId: READ.gatewayId,
      name: "Juniper",
      job: "Keeps my reading list.",
      account: CODEX.id,
      ...typed,
    });
  else
    remember("new-bot", {
      draft: {
        name: "Ada",
        job: "Keeps my reading list.",
        picture: null,
        account: CODEX.id,
        model: "default",
        effort: null,
        ...typed,
      },
      step: "account",
    });
  const state = { ...initialState, accounts, connection };
  const bridge = {
    send: () => Promise.resolve(),
    invoke: () => new Promise(() => {}),
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(NewBot, {
        state,
        first,
        onClose: () => {},
        onCreated: () => {},
      }),
    }),
  );
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");
const button = (html: string, testId: string) =>
  new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>([^<]*)</button>`).exec(html);

beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("navigator", { platform: "MacIntel" });
});
afterEach(() => {
  remember("new-bot", null);
  remember("first-bot", null);
  attemptDone();
  attemptDone(true);
});

describe("New bot's first request", () => {
  it("#3734: with no request, Create is the one button, and it says nothing is sent", () => {
    for (const request of [undefined, "", "  \n "]) {
      const html = draw(request);
      expect(button(html, "create")?.[1]).toBe(CREATE);
      expect(button(html, "create-only")).toBeNull();
      expect(text(html)).toContain(requestLine("Ada", ""));
      expect(text(html)).toContain("Optional. Leave it empty and Create just opens Ada's chat.");
      // The example is one press away; there is no ask to set up.
      expect(text(html)).toContain(FILL_EXAMPLE);
      expect(text(html)).not.toContain("Create and set up");
    }
  });

  it("#3734: with a request, Create and ask sends it and Create beside it sends nothing", () => {
    const html = draw(FIRST_REQUEST_EXAMPLE);
    expect(button(html, "create")?.[1]).toBe(CREATE_AND_ASK);
    expect(button(html, "create-only")?.[1]).toBe(CREATE);
    expect(html).toContain(`>${FIRST_REQUEST_EXAMPLE.replaceAll("'", "&#x27;")}</textarea>`);
    expect(text(html)).toContain("Create and ask sends this to Ada once. Create sends nothing.");
    // A filled field offers no example over what was written.
    expect(text(html)).not.toContain(FILL_EXAMPLE);
    // The job and the subscription are their own: the request is neither.
    expect(html).not.toContain("Keeps my reading list.</textarea>");
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"/);
  });

  it("#3734: the request is sent as shown, once per Create, and a blank one sends nothing", () => {
    expect(firstRequestAsk("ada", " \n", STAMP, { id: "c1" })).toBeUndefined();
    const ask = firstRequestAsk("ada", "\n  Plan my week.\nThen ask me.  \n", STAMP, { id: "c1" });
    expect(ask).toEqual({
      botId: "ada",
      text: "Plan my week.\nThen ask me.",
      stamp: STAMP,
      state: "send",
      id: "c1:ask",
      request: true,
    });
    // The same Create's ask is the same message: a second one is never sent.
    expect(firstRequestAsk("ada", "Plan my week.", STAMP, { id: "c1" })?.id).toBe(ask?.id);
    expect(firstRequestAsk("ada", "Plan my week.", STAMP, { id: "c2" })?.id).not.toBe(ask?.id);
  });

  it("#3734: a lost answer, or a Create still waiting, leaves the bot unconfirmed", () => {
    const lost = Object.assign(new Error("The engine didn't confirm it."), {
      name: "OutcomeUnknownError",
    });
    expect(createOutcome(lost)).toBe("unconfirmed");
    expect(
      createOutcome(new Error(`${ELECTRON}OutcomeUnknownError: The engine didn't confirm it.`)),
    ).toBe("unconfirmed");
    expect(createOutcome(new Error("The engine didn't confirm it."))).toBe("unconfirmed");
    expect(createOutcome(new HostReplyLost())).toBe("unconfirmed");
    expect(
      createOutcome(
        new Error(`${ELECTRON}Error: That is already waiting for the engine's answer.`),
      ),
    ).toBe("unconfirmed");
    expect(createOutcome(new Error(`${ELECTRON}Error: Not connected to the engine.`))).toBe(
      "not-sent",
    );
    expect(createOutcome(new Error("Not connected to the preview host"))).toBe("not-sent");
    expect(createOutcome(new Error(CHANGED_WHILE_CHOOSING))).toBe("not-sent");
    expect(createOutcome(new Error("A bot is already called Ada."))).toBe("refused");
    expect(createOutcome(new Error("The bot was not made (no folder)."))).toBe("refused");
  });

  it("#3734: every try of a Create goes under its id until the engine answers it", () => {
    const first = attemptFor(null, "Plan my week.", ["otto"]);
    expect(first).toMatchObject({ unconfirmed: false, request: "Plan my week.", listed: ["otto"] });
    expect(keptAttempt()).toEqual(first);
    // Its answer was lost: the next try is the same Create, now Create alone if so pressed.
    const lost = attemptAfter(first, new Error("The engine didn't confirm it."));
    expect(lost).toEqual({ ...first, unconfirmed: true });
    expect(attemptFor(lost, "", ["otto"])).toEqual({
      id: first.id,
      unconfirmed: true,
      request: "",
      listed: ["otto"],
    });
    // A try that never went says nothing new of the first: still the same Create, unconfirmed.
    const unsent = attemptAfter(lost!, new Error("Not connected to the engine."));
    expect(unsent).toEqual({ ...first, unconfirmed: true });
    expect(keptAttempt()).toEqual(unsent);
    // The engine answered: refused, the next press is a new Create.
    expect(attemptAfter(unsent!, new Error("A bot is already called Ada."))).toBeNull();
    expect(keptAttempt()).toBeNull();
    expect(attemptFor(null, "", []).id).not.toBe(first.id);
    // Made: the next New bot is a new Create.
    attemptDone();
    expect(keptAttempt()).toBeNull();
  });

  it("#3734: an unconfirmed Create is tried again by itself only once a bot is listed that wasn't when it went", () => {
    const went = attemptFor(null, "Plan my week.", ["otto"]);
    const lost = attemptAfter(went, new Error("The engine didn't confirm it."));
    // Nothing new listed, or a confirmed Create: nothing goes by itself.
    expect(listedSince(lost, [{ id: "otto" }])).toBe(false);
    expect(listedSince(went, [{ id: "otto" }, { id: "ada" }])).toBe(false);
    expect(listedSince(null, [{ id: "ada" }])).toBe(false);
    // A bot listed since, whatever its name: the engine is asked, under the Create's id.
    expect(listedSince(lost, [{ id: "otto" }, { id: "ada" }])).toBe(true);
    // Its try lists that bot as seen: it isn't tried again for the same bot.
    const again = attemptFor(lost, "Plan my week.", ["otto", "ada"]);
    expect(again.id).toBe(went.id);
    expect(listedSince(again, [{ id: "otto" }, { id: "ada" }])).toBe(false);
  });

  it("#3734: a Create that finishes by itself sends what its press sent, and an edit made since waits unsent", () => {
    // Create and ask sent the request; its answer was lost; the request was edited, unpressed.
    const pressed = attemptFor(null, "Plan my week.", ["otto"]);
    const lost = attemptAfter(pressed, new Error("The engine didn't confirm it."))!;
    const edit = "Plan my month instead.";
    // Once a bot is listed, the try that goes by itself sends what the press sent, under its id:
    // the edit goes to the bot's message field, to send with a press of its own.
    expect(firstRequestAsk("ada", lost.request, STAMP, lost)).toEqual({
      botId: "ada",
      text: "Plan my week.",
      stamp: STAMP,
      state: "send",
      id: `${pressed.id}:ask`,
      request: true,
    });
    expect(unsentDraft("ada", lost.request, ` ${edit}\n`)).toEqual({ botId: "ada", text: edit });
    // No edit, or none that changes what goes: nothing waits.
    expect(unsentDraft("ada", "Plan my week.", "Plan my week.")).toBeUndefined();
    expect(unsentDraft("ada", "Plan my week.", "\n Plan my week.  ")).toBeUndefined();
    expect(unsentDraft("ada", "Plan my week.", " \n")).toBeUndefined();
    // Pressed again with the edit: the edit is what that press sends, under the same id, and
    // nothing waits.
    const again = attemptFor(lost, edit, ["otto"]);
    expect(again).toEqual({ ...lost, request: edit });
    expect(firstRequestAsk("ada", again.request, STAMP, again)).toEqual({
      botId: "ada",
      text: edit,
      stamp: STAMP,
      state: "send",
      id: `${pressed.id}:ask`,
      request: true,
    });
    expect(unsentDraft("ada", again.request, edit)).toBeUndefined();
  });

  it("#3734: Create sends nothing, and words in the request wait unsent in the new bot's message field", () => {
    // A filled request with Create: nothing goes, the request waits.
    const pressed = attemptFor(null, "", ["otto"]);
    expect(firstRequestAsk("ada", pressed.request, STAMP, pressed)).toBeUndefined();
    expect(unsentDraft("ada", pressed.request, "\nPlan my week. ")).toEqual({
      botId: "ada",
      text: "Plan my week.",
    });
    // A Create whose answer was lost, and words typed while it waited: the try that goes by
    // itself sends nothing still, and the words wait.
    const lost = attemptAfter(pressed, new Error("The engine didn't confirm it."))!;
    expect(lost.request).toBe("");
    expect(firstRequestAsk("ada", lost.request, STAMP, lost)).toBeUndefined();
    expect(unsentDraft("ada", lost.request, "Plan my month.")).toEqual({
      botId: "ada",
      text: "Plan my month.",
    });
    // An empty field leaves nothing to wait.
    expect(unsentDraft("ada", "", "")).toBeUndefined();
    expect(unsentDraft("ada", "", " \n ")).toBeUndefined();
  });

  it("#3734: words left unsent are put in the message field once, however often the chat is drawn", () => {
    const draft = unsentDraft("ada", "", "Plan my week.")!;
    expect(placeOnce(draft)).toBe("Plan my week.");
    // Drawn again, or its effect run twice: nothing more is put there.
    expect(placeOnce(draft)).toBeNull();
    expect(placeOnce(draft)).toBeNull();
    // A later Create's words are their own, placed once too, even when they read the same.
    const next = unsentDraft("ada", "", "Plan my week.")!;
    expect(placeOnce(next)).toBe("Plan my week.");
    expect(placeOnce(next)).toBeNull();
  });

  it("#3734: first setup's Create goes under one id until it is answered, kept apart from New bot's", () => {
    const pressed = attemptFor(null, "Plan my week.", [], true);
    expect(keptAttempt(true)).toEqual(pressed);
    expect(keptAttempt()).toBeNull();
    const lost = attemptAfter(pressed, new Error("The engine didn't confirm it."), true);
    expect(keptAttempt(true)).toEqual({ ...pressed, unconfirmed: true });
    // The try after the bot is listed, by itself or pressed: the same Create.
    expect(attemptFor(lost, "Plan my week.", ["juniper"], true).id).toBe(pressed.id);
    expect(keptAttempt()).toBeNull();
    // A New bot opened meanwhile is a Create of its own.
    expect(attemptFor(null, "", []).id).not.toBe(pressed.id);
    attemptDone(true);
    expect(keptAttempt(true)).toBeNull();
    expect(keptAttempt()).not.toBeNull();
  });

  it("#3734: first setup found with its Create unconfirmed says so, and holds what it sent", () => {
    // New bot's Create is not first setup's.
    attemptFor(null, "Plan my week.", []);
    expect(draw("Plan my week.", true)).not.toContain('data-testid="create-unconfirmed"');
    attemptDone();
    attemptFor(null, "Plan my week.", [], true);
    const html = draw("Plan my week.", true);
    expect(text(html)).toContain(unconfirmedWords("Juniper"));
    expect(html).toContain('data-testid="create-unconfirmed"');
    expect(text(html)).not.toContain("Check the bot list before trying again");
    // The name, the job and the subscription stay as sent; the request can still change.
    expect(/<input[^>]*value="Juniper"[^>]*>/.exec(html)?.[0]).toContain('disabled=""');
    expect(/<textarea[^>]*id="b-job"[^>]*>/.exec(html)?.[0]).toContain('disabled=""');
    for (const [radio] of html.matchAll(/<button[^>]*role="radio"[^>]*>/g))
      expect(radio).toMatch(/disabled=""|aria-disabled="true"/);
    // The starters too: none is added or dropped by a try that goes by itself.
    const boxes = [...html.matchAll(/<input type="checkbox"[^>]*>/g)];
    expect(boxes.length).toBeGreaterThan(0);
    for (const [box] of boxes) expect(box).toContain('disabled=""');
    expect(html).not.toMatch(/<textarea[^>]*id="b-request"[^>]*disabled/);
    expect(button(html, "create")?.[1]).toBe(CREATE_AND_ASK);
  });

  it("#3734: a Create found waiting on opening is shown unconfirmed, with what it sent held", () => {
    const kept = attemptFor(null, "Plan my week.", []);
    const html = draw("Plan my week.");
    expect(keptAttempt()).toEqual(kept);
    expect(text(html)).toContain(unconfirmedWords("Ada"));
    expect(text(html)).toContain(
      "Couldn't confirm Ada was made. Try again: if it was, Ada opens and no second one is made.",
    );
    expect(html).toContain('data-testid="create-unconfirmed"');
    // What the Create sent stays as shown: no way back to the name and job, the plan held.
    expect(html).not.toContain('aria-label="Back to the picture"');
    for (const [radio] of html.matchAll(/<button[^>]*role="radio"[^>]*>/g))
      expect(radio).toMatch(/disabled=""|aria-disabled="true"/);
    // The request is not part of the Create: it can still be changed, and is still offered.
    expect(html).not.toMatch(/<textarea[^>]*id="b-request"[^>]*disabled/);
    expect(button(html, "create")?.[1]).toBe(CREATE_AND_ASK);
  });

  it("#3734: first setup has the same first request, and with a job it offers no ask to set up", () => {
    const blank = draw(undefined, true);
    expect(text(blank)).toContain("Make your first bot");
    expect(button(blank, "create")?.[1]).toBe("Create bot");
    expect(button(blank, "create-only")).toBeNull();
    expect(text(blank)).toContain(FILL_EXAMPLE);
    expect(text(blank)).toContain(requestLine("Juniper", "", "Create bot"));
    expect(text(blank)).toContain(
      "Optional. Leave it empty and Create bot just opens Juniper's chat.",
    );
    expect(text(blank)).not.toContain("Create and set up");
    const asked = draw("Plan my week.", true);
    expect(button(asked, "create")?.[1]).toBe(CREATE_AND_ASK);
    expect(button(asked, "create-only")?.[1]).toBe("Create bot");
    expect(text(asked)).toContain(
      "Create and ask sends this to Juniper once. Create bot sends nothing.",
    );
  });

  it("#3734: with starters ticked, the words name the bots made and the one bot asked", () => {
    expect(requestLine("Juniper", "", "Create 3 bots", 3)).toBe(
      "Optional. Leave it empty and nothing is sent.",
    );
    expect(requestLine("Juniper", "Plan my week.", "Create 3 bots", 3)).toBe(
      "Create 3 and ask sends this to Juniper once. The others get nothing.",
    );
    expect(askLabel(3, "Juniper")).toBe("Create 3 and ask Juniper");
    // With one bot, as before.
    expect(askLabel(1, "Juniper")).toBe(CREATE_AND_ASK);
    expect(requestLine("Juniper", "", "Create bot", 1)).toBe(
      "Optional. Leave it empty and Create bot just opens Juniper's chat.",
    );
  });
});

// New bot's optional first request (#3734), and first setup's: kept apart from the job and the
// subscription, sent only by Create and ask, exactly as written, once; and a Create whose answer
// was lost tried again under the same id, with what it sent kept as it was shown.
import {
  BOT_PROPOSAL_ANSWERED,
  CHANGED_WHILE_CHOOSING,
  CONNECTION_CHANGED,
  HostReplyLost,
  initialAccountsState,
  MADE_THEN_REMOVED,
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
  choiceGoneWords,
  CREATE,
  CREATE_AND_ASK,
  createCommand,
  createOutcome,
  createRefusedWords,
  FILL_EXAMPLE,
  FIRST_REQUEST_EXAMPLE,
  firstDraft,
  requestLine,
  unconfirmedWords,
  type CreateChoices,
} from "../src/bots/first-request.ts";
import {
  askBecame,
  askTaken,
  attemptAfter,
  attemptDone,
  attemptFor,
  attemptHeld,
  attemptOn,
  answeredAway,
  canFinish,
  comesDue,
  connectionKey,
  createFailed,
  createsAway,
  goAgain,
  holdCreate,
  openedDraft,
  choiceGoneAway,
  choicesUsable,
  draftHere,
  draftTaken,
  firstRequestAsk,
  heldAskFor,
  isSuggested,
  keptAttempt,
  madeAlready,
  madeAway,
  madeBotNow,
  notMadeStill,
  openFrom,
  openSuggested,
  type HeldAsk,
  type HeldDraft,
  type Listing,
  type MadeBot,
  type NotMade,
  listedSince,
  placeOnce,
  unsentDraft,
} from "../src/bots/first-request-window.ts";
import { requestIdOf } from "../src/bots/request-kept.ts";
import type { SetupAsk } from "../src/bots/setup-ask.ts";
import { sendSetup } from "../src/bots/send-setup.ts";
import { recall, remember } from "../src/bots/memory.ts";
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
/** The engine every attempt here is sent to, and what its press chose. */
const ON = STAMP.gatewayId;
const CHOSE: CreateChoices = {
  name: "Ada",
  account: "codex:codex",
  provider: "codex",
  model: "default",
  effort: null,
  job: "Keeps my reading list.",
  permissions: "ask",
};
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
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "this Mac",
};

/**
 * New bot drawn on its Runs on step, with Ada's job, the plan chosen and `request` typed; or, with
 * `first`, first setup with Juniper's job and the plan chosen.
 */
function draw(request: string | undefined, first = false, listed = accounts) {
  const typed = request === undefined ? {} : { request };
  if (first)
    remember(firstDraft(READ.gatewayId), {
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
  const state = { ...initialState, accounts: listed, connection };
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
  remember(firstDraft(ON), null);
  remember(firstDraft("another"), null);
  for (const on of [ON, "another"])
    for (const first of [false, true]) {
      const kept = keptAttempt(on, first);
      if (kept) attemptDone(kept, first);
    }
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

  it("#3734: with a request, Create and ask sends it and Create only sends nothing", () => {
    const html = draw(FIRST_REQUEST_EXAMPLE);
    expect(button(html, "create")?.[1]).toBe(CREATE_AND_ASK);
    expect(button(html, "create-only")?.[1]).toBe("Create only");
    expect(html).toContain(`>${FIRST_REQUEST_EXAMPLE.replaceAll("'", "&#x27;")}</textarea>`);
    expect(text(html)).toContain("Create and ask sends this to Ada once. Create only doesn't.");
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
      text: "  Plan my week.\nThen ask me.",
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
    const lost = Object.assign(
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
      {
        name: "OutcomeUnknownError",
      },
    );
    expect(createOutcome(lost)).toBe("unconfirmed");
    expect(
      createOutcome(
        new Error(
          `${ELECTRON}OutcomeUnknownError: Your bots' computer didn't confirm this. Check whether it changed before you try again.`,
        ),
      ),
    ).toBe("unconfirmed");
    expect(
      createOutcome(
        new Error(
          "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
        ),
      ),
    ).toBe("unconfirmed");
    expect(createOutcome(new HostReplyLost())).toBe("unconfirmed");
    expect(
      createOutcome(
        new Error(`${ELECTRON}Error: That is already waiting for the engine's answer.`),
      ),
    ).toBe("unconfirmed");
    expect(
      createOutcome(
        new Error(
          `${ELECTRON}Error: Clawtrate isn't connected to your bots' computer right now. Try again once it is.`,
        ),
      ),
    ).toBe("not-sent");
    expect(createOutcome(new Error("Not connected to the preview host"))).toBe("not-sent");
    expect(createOutcome(new Error(CHANGED_WHILE_CHOOSING))).toBe("not-sent");
    expect(createOutcome(new Error("A bot is already called Ada."))).toBe("refused");
    expect(createOutcome(new Error("The bot was not made (no folder)."))).toBe("refused");
  });

  it("#4268: a Create whose bot was made, then removed since, says so above Create instead of Couldn't create", () => {
    expect(createRefusedWords("Ada", `${ELECTRON}Error: ${MADE_THEN_REMOVED}`)).toBe(
      "Ada was made, then removed.",
    );
    expect(createRefusedWords("Ada", "The engine couldn't save the bot.")).toBe(
      "Couldn't create Ada. The engine couldn't save the bot.",
    );
    // Answered, so the next press is a new Create.
    expect(createOutcome(new Error(MADE_THEN_REMOVED))).toBe("refused");
  });

  it("#3734: every try of a Create goes under its id until the engine answers it", () => {
    const first = attemptFor(null, "Plan my week.", ["otto"], ON, CHOSE);
    expect(first).toMatchObject({ unconfirmed: false, request: "Plan my week.", listed: ["otto"] });
    expect(keptAttempt(ON)).toEqual(first);
    // Its answer was lost: the next try is the same Create, now Create alone if so pressed.
    const lost = attemptAfter(
      first,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    );
    expect(lost).toEqual({ ...first, unconfirmed: true });
    expect(attemptFor(lost, "", ["otto"], ON, CHOSE)).toEqual({
      id: first.id,
      unconfirmed: true,
      request: "",
      listed: ["otto"],
      on: ON,
      choices: CHOSE,
    });
    // A try that never went says nothing new of the first: still the same Create, unconfirmed.
    const unsent = attemptAfter(
      lost!,
      new Error(
        "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      ),
    );
    expect(unsent).toEqual({ ...first, unconfirmed: true });
    expect(keptAttempt(ON)).toEqual(unsent);
    // Nor does one the app held back as the connection changed (#7253): the first may have made it.
    expect(createOutcome(new Error(CONNECTION_CHANGED))).toBe("not-sent");
    expect(attemptAfter(lost!, new Error(CONNECTION_CHANGED))).toEqual(unsent);
    expect(keptAttempt(ON)).toEqual(unsent);
    // The engine answered: refused, the next press is a new Create.
    expect(attemptAfter(unsent!, new Error("A bot is already called Ada."))).toBeNull();
    expect(keptAttempt(ON)).toBeNull();
    const next = attemptFor(null, "", [], ON, CHOSE);
    expect(next.id).not.toBe(first.id);
    // Made: the next New bot is a new Create.
    attemptDone(next);
    expect(keptAttempt(ON)).toBeNull();
  });

  it("#3734: an unconfirmed Create is tried again by itself only once a bot is listed that wasn't when it went", () => {
    const went = attemptFor(null, "Plan my week.", ["otto"], ON, CHOSE);
    const lost = attemptAfter(
      went,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    );
    // Nothing new listed, or a confirmed Create: nothing goes by itself.
    expect(listedSince(lost, [{ id: "otto" }])).toBe(false);
    expect(listedSince(went, [{ id: "otto" }, { id: "ada" }])).toBe(false);
    expect(listedSince(null, [{ id: "ada" }])).toBe(false);
    // A bot listed since, whatever its name: the engine is asked, under the Create's id.
    expect(listedSince(lost, [{ id: "otto" }, { id: "ada" }])).toBe(true);
    // Its try lists that bot as seen: it isn't tried again for the same bot.
    const again = attemptFor(lost, "Plan my week.", ["otto", "ada"], ON, CHOSE);
    expect(again.id).toBe(went.id);
    expect(listedSince(again, [{ id: "otto" }, { id: "ada" }])).toBe(false);
  });

  it("#3734: a Create that finishes by itself sends what its press sent, and an edit made since waits unsent", () => {
    // Create and ask sent the request; its answer was lost; the request was edited, unpressed.
    const pressed = attemptFor(null, "Plan my week.", ["otto"], ON, CHOSE);
    const lost = attemptAfter(
      pressed,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    )!;
    const edit = "Plan my month instead.";
    // Once a bot is listed, the try that goes by itself sends what the press sent, under its id:
    // the edit goes to the bot's message field, to send with a press of its own.
    expect(firstRequestAsk("ada", lost.request, STAMP, lost)).toEqual({
      botId: "ada",
      text: "Plan my week.",
      stamp: STAMP,
      state: "send",
      id: requestIdOf(pressed.id),
      request: true,
    });
    expect(unsentDraft("ada", lost.request, ` ${edit}\n`)).toEqual({
      ...{ botId: "ada", text: edit, id: expect.any(String) },
    });
    // No edit, or none that changes what goes: nothing waits.
    expect(unsentDraft("ada", "Plan my week.", "Plan my week.")).toBeUndefined();
    expect(unsentDraft("ada", "Plan my week.", "\n Plan my week.  ")).toBeUndefined();
    expect(unsentDraft("ada", "Plan my week.", " \n")).toBeUndefined();
    // Pressed again with the edit: the edit is what that press sends, under the same id, and
    // nothing waits.
    const again = attemptFor(lost, edit, ["otto"], ON, CHOSE);
    expect(again).toEqual({ ...lost, request: edit });
    expect(firstRequestAsk("ada", again.request, STAMP, again)).toEqual({
      botId: "ada",
      text: edit,
      stamp: STAMP,
      state: "send",
      id: requestIdOf(pressed.id),
      request: true,
    });
    expect(unsentDraft("ada", again.request, edit)).toBeUndefined();
  });

  it("#3734: Create sends nothing, and words in the request wait unsent in the new bot's message field", () => {
    // A filled request with Create: nothing goes, the request waits.
    const pressed = attemptFor(null, "", ["otto"], ON, CHOSE);
    expect(firstRequestAsk("ada", pressed.request, STAMP, pressed)).toBeUndefined();
    expect(unsentDraft("ada", pressed.request, "\nPlan my week. ")).toEqual({
      ...{ botId: "ada", text: "Plan my week.", id: expect.any(String) },
    });
    // A Create whose answer was lost, and words typed while it waited: the try that goes by
    // itself sends nothing still, and the words wait.
    const lost = attemptAfter(
      pressed,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    )!;
    expect(lost.request).toBe("");
    expect(firstRequestAsk("ada", lost.request, STAMP, lost)).toBeUndefined();
    expect(unsentDraft("ada", lost.request, "Plan my month.")).toEqual({
      ...{ botId: "ada", text: "Plan my month.", id: expect.any(String) },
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
    const pressed = attemptFor(null, "Plan my week.", [], ON, CHOSE, true);
    expect(keptAttempt(ON, true)).toEqual(pressed);
    expect(keptAttempt(ON)).toBeNull();
    const lost = attemptAfter(
      pressed,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
      true,
    );
    expect(keptAttempt(ON, true)).toEqual({ ...pressed, unconfirmed: true });
    // The try after the bot is listed, by itself or pressed: the same Create.
    expect(attemptFor(lost, "Plan my week.", ["juniper"], ON, CHOSE, true).id).toBe(pressed.id);
    expect(keptAttempt(ON)).toBeNull();
    // A New bot opened meanwhile is a Create of its own.
    expect(attemptFor(null, "", [], ON, CHOSE).id).not.toBe(pressed.id);
    attemptDone(pressed, true);
    expect(keptAttempt(ON, true)).toBeNull();
    expect(keptAttempt(ON)).not.toBeNull();
  });

  it("#3734: first setup found with its Create unconfirmed says so, and holds what it sent", () => {
    // New bot's Create is not first setup's.
    const theirs = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    expect(draw("Plan my week.", true)).not.toContain('data-testid="create-unconfirmed"');
    attemptDone(theirs);
    attemptFor(null, "Plan my week.", [], ON, CHOSE, true);
    const html = draw("Plan my week.", true);
    // Shown as its press sent it, Ada, whatever the first setup draft found says.
    expect(text(html)).toContain(unconfirmedWords("Ada"));
    expect(html).toContain('data-testid="create-unconfirmed"');
    expect(text(html)).not.toContain("Check the bot list before trying again");
    // The name, the job and the subscription stay as sent; the request can still change.
    expect(/<input[^>]*value="Ada"[^>]*>/.exec(html)?.[0]).toContain('disabled=""');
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
    const kept = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    const html = draw("Plan my week.");
    expect(keptAttempt(ON)).toEqual(kept);
    expect(text(html)).toContain(unconfirmedWords("Ada"));
    expect(text(html)).toContain(
      "Couldn't confirm Ada was made. Try again: if it was, Ada opens and no second one is made. If you close this, Clawtrate tries again by itself.",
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

  it("#3734: a Create whose answer was lost goes with what its press chose, whatever a later press shows", () => {
    // Pressed on one plan and model; its answer lost.
    const lost = attemptAfter(
      attemptFor(null, "Plan my week.", ["otto"], ON, CHOSE),
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    )!;
    // A try after it, with the dialog showing another plan and model since (a reconnect, a plan
    // suggested): the same Create, with what its own press chose. Only the request is the try's.
    const shown: CreateChoices = {
      ...CHOSE,
      account: "codex:work",
      model: "gpt-6",
      effort: "high",
    };
    const again = attemptFor(lost, "Plan my month.", ["otto"], ON, shown);
    expect(again).toEqual({ ...lost, request: "Plan my month.", choices: CHOSE });
    expect(keptAttempt(ON)).toEqual(again);
    // One that never went and was never unconfirmed takes what the next press chooses.
    const unsent = attemptAfter(
      attemptFor(null, "", [], "elsewhere", CHOSE),
      new Error(
        "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      ),
    )!;
    expect(unsent.unconfirmed).toBe(false);
    expect(attemptFor(unsent, "", [], "elsewhere", shown).choices).toEqual(shown);
    attemptDone(unsent);
  });

  it("#6638: a Create that never went keeps its id for its own form alone, and one whose answer was lost always", () => {
    const press = (standing: ReturnType<typeof keptAttempt>, form: string) =>
      attemptFor(standing, "", [], ON, CHOSE, false, undefined, form);
    const made = { botId: "ada", missing: [] };
    const went = press(null, "moss");
    const unsent = attemptAfter(
      went,
      new Error(
        "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      ),
    )!;
    expect(press({ ...unsent, made }, "moss")).toEqual({ ...unsent, made });
    const other = press({ ...unsent, made }, "fern");
    expect(other).toEqual({ ...went, id: other.id, form: "fern" });
    expect(other.id).not.toBe(went.id);
    expect(keptAttempt(ON)).toEqual(other);
    const lost = attemptAfter(
      other,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    )!;
    expect(press({ ...lost, made }, "fern")).toEqual({ ...lost, made });
    expect(press({ ...lost, made }, "moss")).toMatchObject({
      id: lost.id,
      unconfirmed: true,
      made,
    });
  });

  it("#3734: a Create belongs to the engine it was sent to: another engine never tries it", () => {
    const lost = attemptAfter(
      attemptFor(null, "Plan my week.", ["otto"], ON, CHOSE),
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    )!;
    // Another engine has none of it: nothing kept for it, nothing standing on it.
    expect(keptAttempt("another")).toBeNull();
    expect(keptAttempt(null)).toBeNull();
    expect(attemptOn(lost, "another")).toBeNull();
    expect(attemptOn(lost, ON)).toBe(lost);
    // New bot opened on this engine shows its Create held.
    expect(draw("Plan my week.")).toContain('data-testid="create-unconfirmed"');
    attemptDone(lost);
    // One kept for another engine is never shown here.
    const there = attemptAfter(
      attemptFor(null, "Plan my week.", [], "another", CHOSE),
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    )!;
    expect(draw("Plan my week.")).not.toContain('data-testid="create-unconfirmed"');
    attemptDone(there);
  });

  it("#3931: a Create stays through a switch to another engine, New bot's and first setup's, and goes again once back", () => {
    const now = connectionKey(connection);
    const pressed = attemptFor(null, "Plan my week.", ["otto"], ON, CHOSE, false, now);
    const lost = attemptAfter(
      pressed,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    )!;
    const first = attemptHeld(attemptFor(null, "Plan my month.", [], ON, CHOSE, true, now), true);
    // On the connection it went on, with nothing listed since, a lost Create waits.
    const otto = [{ id: "otto" }];
    expect(comesDue(lost, otto, connection)).toBe(false);
    expect(comesDue(lost, otto, { ...connection, connectedAt: 10 })).toBe(true);
    // The other engine has none of them, and a Create pressed there is its own.
    createsAway("another");
    expect(keptAttempt("another")).toBeNull();
    const there = attemptFor(null, "", [], "another", { ...CHOSE, name: "Bo" });
    expect(there.id).not.toBe(lost.id);
    expect(keptAttempt(ON)).toMatchObject({ id: lost.id, request: "Plan my week." });
    expect(keptAttempt(ON, true)).toMatchObject({ id: first.id, request: "Plan my month." });
    // Back on the very same connection: it goes again, as it was sent, under its id.
    createsAway(ON);
    const back = keptAttempt(ON)!;
    expect(comesDue(back, otto, connection)).toBe(true);
    const again = goAgain(back, ["otto"], now, false);
    expect(again).toMatchObject({ id: lost.id, choices: CHOSE, request: "Plan my week." });
    expect(comesDue(again, otto, connection)).toBe(false);
  });

  it("#3931: a Create that failed with New bot closed is said once, only on its engine, and New bot opens with what was typed", () => {
    const typed = { draft: { name: "Ada", request: "Plan my week." }, step: "account" };
    remember("new-bot", typed);
    const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    const close = holdCreate(sent, false);
    close();
    // While it waits, New bot on another engine starts empty.
    expect(openedDraft()).toBeNull();
    const refusal = new Error("A bot is already called Ada.");
    const said: NotMade[] = [];
    // With no shell to say it, it is held to go again.
    answeredAway(sent, false, { error: refusal }, connection);
    expect(keptAttempt(ON)).toMatchObject({ id: sent.id, again: true });
    const leave = createFailed.set((failed) => said.push(failed) > 0);
    // Refused while the window is on another engine: nothing is said there, New bot stays empty
    // there, and it is held to go again on its own.
    answeredAway(sent, false, { error: refusal }, { gatewayId: "another", target: 2 });
    expect(said).toEqual([]);
    expect(openedDraft()).toBeNull();
    expect(keptAttempt(ON)).toMatchObject({ id: sent.id, unconfirmed: true, again: true });
    // Back on its engine, which refuses it again, it is said once, for that engine.
    answeredAway(sent, false, { error: refusal }, connection);
    answeredAway(sent, false, { error: refusal }, connection);
    leave();
    expect(said).toMatchObject([
      { why: "Couldn't create Ada. A bot is already called Ada.", on: ON, first: false },
    ]);
    expect(keptAttempt(ON)).toBeNull();
    expect(openedDraft()).toBe(typed);
  });

  it("#3931: New bot opened from what was said of a refused Create has what was typed for it, not a draft of another computer, which comes after it", () => {
    const typed = { draft: { name: "Ada", request: "Plan my week." }, step: "account" };
    remember("new-bot", typed);
    const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    holdCreate(sent, false)();
    // Another New bot, begun on another computer while it waited, and left.
    const there = { draft: { name: "Bo", request: "Plan my month." }, step: "account" };
    remember("new-bot", there);
    const said: NotMade[] = [];
    const leave = createFailed.set((failed) => said.push(failed) > 0);
    answeredAway(sent, false, { error: new Error("A bot is already called Ada.") }, connection);
    openFrom(said[0]!);
    expect(openedDraft()).toBe(typed);
    // Used, the other one is New bot's again, and Ada's words aren't put by twice.
    remember("new-bot", null);
    expect(openedDraft()).toBe(there);
    remember("new-bot", null);
    expect(openedDraft()).toBeNull();

    // First setup's says so, and what was typed is that computer's own.
    const theirs = { gatewayId: "another", name: "Cy" };
    remember(firstDraft("another"), theirs);
    const mine = { gatewayId: ON, name: "Ada", request: "Plan my week." };
    remember(firstDraft(ON), mine);
    const first = attemptFor(null, "Plan my week.", [], ON, CHOSE, true);
    holdCreate(first, true)();
    answeredAway(first, true, { error: new Error("A bot is already called Ada.") }, connection);
    leave();
    expect(said[1]).toMatchObject({ on: ON, first: true });
    openFrom(said[1]!);
    expect(recall(firstDraft(ON))).toBe(mine);
    expect(recall(firstDraft("another"))).toBe(theirs);
    expect(openedDraft()).toBeNull();
  });

  it("#5686: New bot opened from a bot's suggestion has its name and job, and the person's own draft comes back after", () => {
    const own = { draft: { name: "Ada", request: "Plan my week." }, step: "account" };
    remember("new-bot", own);
    const proposal = { messageId: "m1", proposalId: "p1" };
    const maple = { name: "Maple", job: "Plans the week.", proposal, on: ON };
    openSuggested(maple);
    expect(isSuggested(own)).toBe(false);
    expect(isSuggested(recall("new-bot"))).toBe(true);
    expect(openedDraft()).toEqual({
      draft: { name: "Maple", job: "Plans the week.", suggested: maple },
      step: "look",
    });
    // Another suggestion takes its place, and the card has the first one's words.
    openSuggested({ name: "Fern", job: "Waters.", proposal, on: ON });
    remember("new-bot", null);
    expect(openedDraft()).toBe(own);
    remember("new-bot", null);
    expect(openedDraft()).toBeNull();
  });

  it("#5686: a Create from a suggestion refused after New bot was closed leaves no draft of its words", () => {
    const own = { draft: { name: "Ada", request: "Plan my week." }, step: "account" };
    remember("new-bot", own);
    const proposal = { messageId: "m1", proposalId: "p1" };
    openSuggested({ name: "Maple", job: "Plans the week.", proposal, on: ON });
    const typed = openedDraft();
    const sent = attemptFor(null, "", [], ON, { ...CHOSE, name: "Maple", proposal });
    holdCreate(sent, false)();
    remember("new-bot", null);
    const said: NotMade[] = [];
    const leave = createFailed.set((failed) => said.push(failed) > 0);
    answeredAway(sent, false, { error: new Error(BOT_PROPOSAL_ANSWERED) }, connection);
    leave();
    expect(said).toMatchObject([{ on: ON, typed }]);
    expect(openedDraft()).toBe(own);
    remember("new-bot", null);
    expect(openedDraft()).toBeNull();
    expect(openedDraft(ON)).toBeNull();
  });

  it("#5686: a Create from a suggestion names its card on every try, and any other names none", () => {
    const proposal = { messageId: "m1", proposalId: "p1" };
    expect(createCommand({ ...CHOSE, proposal }, STAMP, "c1")).toMatchObject({ proposal });
    expect(createCommand(CHOSE, STAMP, "c1")).not.toHaveProperty("proposal");
  });

  it("#3931: what was said of a Create that couldn't be confirmed is dropped once it goes again or ends", () => {
    const said: NotMade[] = [];
    const leave = createFailed.set((failed) => said.push(failed) > 0);
    for (const first of [false, true]) {
      const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE, first);
      choiceGoneAway(attemptHeld(sent, first), first);
      const failed = said.at(-1)!;
      expect(failed).toMatchObject({ on: ON, first, waits: sent.id });
      expect(notMadeStill(failed)).toBe(true);
      // Its subscription can answer again: New bot sends it again, and it makes its bot.
      const again = attemptFor(keptAttempt(ON, first), "Plan my week.", [], ON, CHOSE, first);
      expect(again.id).toBe(sent.id);
      expect(notMadeStill(failed)).toBe(false);
      attemptDone(again, first);
      expect(notMadeStill(failed)).toBe(false);
      // Ended by a subscription picked in its place: another Create never brings it back.
      choiceGoneAway(attemptHeld(attemptFor(null, "", [], ON, CHOSE, first), first), first);
      const ended = said.at(-1)!;
      attemptDone(keptAttempt(ON, first)!, first);
      attemptFor(null, "", [], ON, CHOSE, first);
      expect(notMadeStill(ended)).toBe(false);
    }
    leave();
  });

  it("#3931: a Create answered with its bot while New bot, opened again, holds it keeps that bot, to finish without its subscription", () => {
    const gone = { ...accounts, accounts: [] };
    const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    expect(canFinish(sent, gone, "this Mac")).toBe(false);
    const close = holdCreate(sent, false);
    const made = { botId: "ada", missing: [], createdAt: 5 };
    answeredAway(sent, false, { made }, connection);
    const held = keptAttempt(ON)!;
    expect(held).toMatchObject({ id: sent.id, again: true, made });
    expect(canFinish(held, gone, "this Mac")).toBe(true);
    expect(madeAlready(held, gone, "this Mac")).toEqual(made);
    // While its subscription can answer, the engine is asked again.
    expect(madeAlready(held, accounts, "this Mac")).toBeNull();
    // A try whose answer is lost forgets nothing.
    const again = attemptFor(held, held.request, [], ON, CHOSE);
    expect(
      attemptAfter(
        again,
        new Error(
          "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
        ),
      ),
    ).toMatchObject({ made });
    close();
  });

  it("#3931: New bot leaves the subscriptions off while its Create is on its way, and offers them once its answer is lost", () => {
    const work: GatewayAccount = { ...CODEX, id: "codex:work", title: "Work" };
    const gone = { ...accounts, accounts: [work] };
    const row = (html: string) => /<button[^>]*data-value="codex:work"[^>]*>/.exec(html)![0];
    for (const first of [false, true]) {
      const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE, first);
      expect(row(draw("Plan my week.", first, gone))).toContain('aria-disabled="true"');
      attemptAfter(
        sent,
        new Error(
          "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
        ),
        first,
      );
      expect(row(draw("Plan my week.", first, gone))).not.toContain("aria-disabled");
    }
  });

  it("#3931: a Create whose bot was made, then removed since, is said by the shell in the words New bot has for it", () => {
    const typed = { draft: { name: "Ada", request: "Plan my week." }, step: "account" };
    remember("new-bot", typed);
    const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    holdCreate(sent, false)();
    const said: NotMade[] = [];
    const leave = createFailed.set((failed) => said.push(failed) > 0);
    // As Electron passes it on: the words, after its own prefix.
    const error = new Error(`${ELECTRON}Error: ${MADE_THEN_REMOVED}`);
    answeredAway(sent, false, { error }, connection);
    leave();
    expect(said).toMatchObject([{ why: "Ada was made, then removed.", on: ON }]);
    expect(keptAttempt(ON)).toBeNull();
    expect(openedDraft()).toBe(typed);
  });

  it("#3931: a lost Create whose subscription can't be used is said in short by the shell, and New bot opened from there says why, with what was typed", () => {
    const typed = { draft: { name: "Ada", request: "Plan my week." }, step: "account" };
    remember("new-bot", typed);
    const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    holdCreate(sent, false)();
    const lost = attemptHeld(keptAttempt(ON)!);
    // With no shell to say it, it stays due.
    choiceGoneAway(lost, false);
    expect(keptAttempt(ON)).toEqual(lost);
    const said: NotMade[] = [];
    const leave = createFailed.set((failed) => said.push(failed) > 0);
    choiceGoneAway(lost, false);
    leave();
    expect(said).toMatchObject([
      { why: "Couldn't confirm Ada was made. Check your bots before you make it again.", on: ON },
    ]);
    expect(keptAttempt(ON)).toMatchObject({ id: sent.id, told: true, typed });
    const html = draw("Plan my week.", false, { ...accounts, accounts: [] });
    expect(text(html)).toContain(choiceGoneWords("Ada"));
    // Left before the subscriptions were read there, it is looked at again.
    expect(attemptHeld(keptAttempt(ON)!)).not.toHaveProperty("told");
  });

  it("#3931: a bot made while the window is on another engine is finished once back, never from there", () => {
    const sent = attemptFor(null, "Plan my week.", [], ON, CHOSE);
    const given: string[] = [];
    const leave = madeAway.set(({ bot }) => given.push(bot.botId) > 0);
    const made = { botId: "ada", missing: [], createdAt: 5 };
    answeredAway(sent, false, { made }, { gatewayId: "another", target: 2 });
    expect(given).toEqual([]);
    expect(keptAttempt(ON)).toMatchObject({ id: sent.id, again: true });
    answeredAway(sent, false, { made }, connection);
    // Answered again, late: nothing more goes.
    answeredAway(sent, false, { made }, connection);
    leave();
    expect(given).toEqual(["ada"]);
    expect(keptAttempt(ON)).toBeNull();
  });

  it("#3734: a held Create's choices can be sent only while its plan and model still can", () => {
    expect(choicesUsable(CHOSE, accounts, "this Mac")).toBe(true);
    // Its subscription gone, or of another agent, or unable to answer: none goes.
    expect(choicesUsable(CHOSE, { ...accounts, accounts: [] }, "this Mac")).toBe(false);
    expect(choicesUsable({ ...CHOSE, provider: "claude" }, accounts, "this Mac")).toBe(false);
    const out = { ...accounts, accounts: [{ ...CODEX, status: "missing" as const }] };
    expect(choicesUsable(CHOSE, out, "this Mac")).toBe(false);
    // Its model no longer offered by an agent that lists models; one that lists none says nothing.
    expect(choicesUsable({ ...CHOSE, model: "gone" }, accounts, "this Mac")).toBe(false);
    expect(
      choicesUsable({ ...CHOSE, model: "gone" }, { ...accounts, models: [] }, "this Mac"),
    ).toBe(true);
    // Before the list is read, nothing is known: none goes.
    expect(choicesUsable(CHOSE, { ...accounts, status: "loading" }, "this Mac")).toBe(false);
  });

  it("#3734: a Create found waiting whose plan can't be used says so, and offers no Create", () => {
    attemptFor(null, "Plan my week.", [], ON, CHOSE);
    const html = draw("Plan my week.", false, { ...accounts, accounts: [] });
    expect(text(html)).toContain(choiceGoneWords("Ada"));
    expect(text(html)).toContain(
      "Couldn't confirm Ada was made, and the subscription it was sent with can't be used now. Nothing more was sent. Close this, and check your bots for Ada before you make it again.",
    );
    expect(text(html)).not.toContain(unconfirmedWords("Ada"));
    // Closing it tries nothing again, so it doesn't say so.
    expect(text(html)).not.toContain("tries again by itself");
    expect(/<button[^>]*data-testid="create"[^>]*>/.exec(html)?.[0]).toContain('disabled=""');
    expect(/<button[^>]*data-testid="create-only"[^>]*>/.exec(html)?.[0]).toContain('disabled=""');
    // What it was sent with stays as the draft holds it.
    expect(html).not.toContain('aria-label="Back to the picture"');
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
    expect(button(asked, "create-only")?.[1]).toBe("Create only");
    expect(text(asked)).toContain(
      "Create and ask sends this to Juniper once. Create only doesn't.",
    );
  });

  it("#6764: both forms make Create and ask primary and Create only quiet for a question", () => {
    for (const first of [true, false]) {
      const filled = draw("What needs my attention?", first);
      expect(button(filled, "create")?.[0]).toContain('data-variant="primary"');
      expect(button(filled, "create")?.[1]).toBe("Create and ask");
      expect(button(filled, "create-only")?.[0]).toContain('data-variant="quiet"');
      expect(button(filled, "create-only")?.[1]).toBe("Create only");
      const blank = draw("  ", first);
      expect(button(blank, "create-only")).toBeNull();
      expect(button(blank, "create")?.[1]).toBe(first ? "Create bot" : "Create");
    }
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

  it("#3734: a Create answered on its engine on a connection the dialog can't finish it on is held there, under its id", () => {
    const going = attemptFor(null, "Plan my week.", ["otto"], ON, CHOSE);
    const held = attemptHeld(going);
    expect(held).toEqual({ ...going, unconfirmed: true, again: true });
    expect(keptAttempt(ON)).toEqual(held);
    expect(keptAttempt("another")).toBeNull();
    // The next try there goes under the same id, with what its press chose and sent.
    const again = attemptFor(held, held.request, ["otto", "ada"], ON, { ...CHOSE, name: "Other" });
    expect(again).toMatchObject({ id: going.id, request: "Plan my week.", choices: CHOSE });
    attemptDone(again);
  });
});

describe("A held Create's bot and a kept ask's bot: one bot on one engine", () => {
  const bot: MadeBot = { on: ON, botId: "ada", made: 5 };
  const listing = (
    bots: Listing["bots"],
    gatewayId: string | null = ON,
    read: string | null = gatewayId,
  ): Listing => ({
    connection: { gatewayId },
    bots,
    discovery: { botsRead: read === null ? null : { ...READ, gatewayId: read } },
  });

  it("#3734: only the bot listed on its engine as it was made is here", () => {
    expect(madeBotNow(bot, listing([{ id: "ada", createdAt: 5 }]))).toBe("here");
    // Removed, or made again under its id.
    expect(madeBotNow(bot, listing([]))).toBe("other");
    expect(madeBotNow(bot, listing([{ id: "ada", createdAt: 9 }]))).toBe("other");
    expect(madeBotNow(bot, listing([{ id: "ada" }]))).toBe("other");
    // On another engine, or with another engine's list still shown: nothing is known of it.
    expect(madeBotNow(bot, listing([{ id: "ada", createdAt: 5 }], "another"))).toBe("unknown");
    expect(madeBotNow(bot, listing([{ id: "ada", createdAt: 5 }], ON, "another"))).toBe("unknown");
    // With no list read, the connection's engine is the list's.
    expect(madeBotNow(bot, listing([{ id: "ada", createdAt: 5 }], ON, null))).toBe("here");
  });

  it("#3734: words a press didn't send go only to the bot they were typed for: one made again under its id gets an empty message field", () => {
    const held: HeldDraft = { draft: unsentDraft("ada", "", "Plan my week.")!, bot };
    expect(draftHere([held], "ada", listing([{ id: "ada", createdAt: 5 }]))).toBe(held.draft);
    // Made again under its id, or removed: its message field stays empty.
    expect(draftHere([held], "ada", listing([{ id: "ada", createdAt: 9 }]))).toBeNull();
    expect(draftHere([held], "ada", listing([]))).toBeNull();
    // Another bot's conversation, another engine's list, or nothing held.
    const both = [
      { id: "ada", createdAt: 5 },
      { id: "bo", createdAt: 6 },
    ];
    expect(draftHere([held], "bo", listing(both))).toBeNull();
    expect(draftHere([held], "ada", listing(both, "another"))).toBeNull();
    expect(draftHere([], "ada", listing(both))).toBeNull();
  });

  it("#4096: one bot's unsent words stay through another bot's Create, and each message field gets only its own", () => {
    const now = listing([
      { id: "ada", createdAt: 5 },
      { id: "bo", createdAt: 6 },
    ]);
    const ada = unsentDraft("ada", "", "Plan my week.")!;
    const bo = unsentDraft("bo", "", "Sort my notes.")!;
    let held = draftTaken([], ada, bot);
    held = draftTaken(held, bo, { on: ON, botId: "bo", made: 6 });
    // Ada's conversation is read only now: its field gets its own words, and Bo's gets Bo's.
    expect(placeOnce(draftHere(held, "ada", now)!)).toBe("Plan my week.");
    expect(placeOnce(draftHere(held, "bo", now)!)).toBe("Sort my notes.");
    // Placed words are let go with the next bot's, and the same id on another engine is another bot.
    const there = unsentDraft("ada", "", "Plan my month.")!;
    held = draftTaken(held, there, { on: "another", botId: "ada", made: 5 });
    expect(held.map((each) => each.draft)).toEqual([there]);
    expect(draftHere(held, "ada", now)).toBeNull();
  });

  it("#3734: where a gateway keeps no record of when it made a bot, its id alone is matched", () => {
    const unrecorded: MadeBot = { ...bot, made: undefined };
    expect(madeBotNow(unrecorded, listing([{ id: "ada" }]))).toBe("here");
    expect(madeBotNow(unrecorded, listing([{ id: "ada", createdAt: 9 }]))).toBe("here");
    expect(madeBotNow(unrecorded, listing([]))).toBe("other");
  });
});

describe("Refused first requests, kept per engine and bot", () => {
  const request = (botId: string, refused?: string): SetupAsk => ({
    botId,
    text: `Something for ${botId}.`,
    stamp: STAMP,
    state: refused ? "unasked" : "send",
    request: true,
    ...(refused ? { refused } : {}),
  });
  const setUp = (botId: string): SetupAsk => ({
    botId,
    text: "Set yourself up.",
    stamp: STAMP,
    state: "unasked",
  });
  const madeOn = (on: string, botId: string, made = 5): MadeBot => ({ on, botId, made });
  const here = (on: string, ...bots: { id: string; createdAt?: number }[]): Listing => ({
    connection: { gatewayId: on },
    bots,
    discovery: { botsRead: { ...READ, gatewayId: on } },
  });
  const listed = here(ON, { id: "ada", createdAt: 5 }, { id: "otto", createdAt: 5 });

  it("#3734: another bot made, with or without a request, never clears a request not sent yet", () => {
    const ada = request("ada", "Refused.");
    let held = askTaken([], ada, madeOn(ON, "ada"));
    held = askTaken(held, null, madeOn(ON, "otto"));
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(ada);
    const otto = request("otto");
    held = askTaken(held, otto, madeOn(ON, "otto"));
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(ada);
    expect(heldAskFor(held, listed, "otto")?.ask).toBe(otto);
    // Only on its own engine.
    expect(heldAskFor(held, here("another", { id: "ada", createdAt: 5 }), "ada")).toBeNull();
  });

  it("#3734: an ask for the same bot on the same engine takes its place, and another engine's stays", () => {
    const there = request("ada", "Refused there.");
    const ask = request("ada", "Refused here.");
    let held = askTaken([], there, madeOn("another", "ada"));
    held = askTaken(held, ask, madeOn(ON, "ada"));
    const newer = request("ada");
    held = askTaken(held, newer, madeOn(ON, "ada"));
    expect(held.map((each) => [each.bot.on, each.ask])).toEqual([
      ["another", there],
      [ON, newer],
    ]);
  });

  it("#3734: an ask to set up gives way to the next ask, as the one ask held always did", () => {
    let held = askTaken([], setUp("ada"), madeOn(ON, "ada"));
    held = askTaken(held, null, madeOn(ON, "otto"));
    expect(heldAskFor(held, listed, "ada")).toBeNull();
    held = askTaken(
      askTaken([], setUp("ada"), madeOn(ON, "ada")),
      request("otto"),
      madeOn(ON, "otto"),
    );
    expect(heldAskFor(held, listed, "ada")).toBeNull();
  });

  it("#4436: a request not sent yet stays through an ask to set its own bot up, sent or refused, until it goes", () => {
    const ada = request("ada", "Refused.");
    const ask: SetupAsk = { ...setUp("ada"), state: "send" };
    let held = askTaken([], ada, madeOn(ON, "ada"));
    held = askTaken(held, ask, madeOn(ON, "ada"));
    // The ask to set up goes by itself, and the request is offered while it is on its way.
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(ask);
    const sending: SetupAsk = { ...ask, state: "sending" };
    held = askBecame(held, ask, sending);
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(ada);
    // Sent, or refused with its own line: either way the request is still the one offered.
    const refused: SetupAsk = { ...ask, state: "unasked" };
    expect(heldAskFor(askBecame(held, sending, refused), listed, "ada")?.ask).toBe(ada);
    held = askBecame(held, sending, null);
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(ada);
    expect(askBecame(held, ada, null)).toEqual([]);
  });

  it("#4436: a request and an ask to set its bot up, both still to send, go one after the other", () => {
    const ada = request("ada");
    const ask: SetupAsk = { ...setUp("ada"), state: "send" };
    let held = askTaken(askTaken([], ada, madeOn(ON, "ada")), ask, madeOn(ON, "ada"));
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(ada);
    const sending: SetupAsk = { ...ada, state: "sending" };
    held = askBecame(held, ada, sending);
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(sending);
    expect(heldAskFor(askBecame(held, sending, null), listed, "ada")?.ask).toBe(ask);
  });

  it("#4436: a first request that went and whose answer was lost is never offered as unsent", async () => {
    const lost = async () => {
      throw Object.assign(new Error("The connection was lost."), { unanswered: true });
    };
    expect(await sendSetup(request("ada"), "ada-main", STAMP, lost, true)).toBeNull();
  });

  it("#3734: a request goes once it is sent, and a refusal is kept in its place", () => {
    const ada = request("ada");
    const otto = request("otto", "Refused.");
    const held = askTaken(askTaken([], otto, madeOn(ON, "otto")), ada, madeOn(ON, "ada"));
    const sending: SetupAsk = { ...ada, state: "sending" };
    const going = askBecame(held, ada, sending);
    expect(heldAskFor(going, listed, "ada")?.ask).toBe(sending);
    const refused: SetupAsk = { ...ada, state: "unasked", refused: "No." };
    expect(heldAskFor(askBecame(going, sending, refused), listed, "ada")?.ask).toBe(refused);
    const sent = askBecame(going, sending, null);
    expect(heldAskFor(sent, listed, "ada")).toBeNull();
    expect(heldAskFor(sent, listed, "otto")?.ask).toBe(otto);
  });

  it("#3932: a bot made with New bot closed goes to the shell while there is one, and its refused request stays its own", () => {
    const ada = request("ada");
    const made = { bot: madeOn(ON, "ada"), ask: ada, draft: undefined };
    expect(madeAway.give(made)).toBe(false);
    let held: HeldAsk[] = [];
    const leave = madeAway.set(({ bot, ask }) => {
      held = [...held, { ask: ask!, bot, away: true }];
      return true;
    });
    expect(madeAway.give(made)).toBe(true);
    leave();
    expect(madeAway.give(made)).toBe(false);
    // Refused, it is offered in its bot's chat, and another bot made since leaves it there.
    const refused: SetupAsk = { ...ada, state: "unasked", refused: "No." };
    held = askTaken(askBecame(held, ada, refused), request("otto"), madeOn(ON, "otto"));
    expect(heldAskFor(held, listed, "ada")?.ask).toBe(refused);
  });

  it("#3734: a request is never offered to a bot made again under its id, or once its bot is removed", () => {
    const ada = request("ada", "Refused.");
    const held = askTaken([], ada, madeOn(ON, "ada", 5));
    expect(heldAskFor(held, here(ON, { id: "ada", createdAt: 5 }), "ada")?.ask).toBe(ada);
    expect(heldAskFor(held, here(ON, { id: "ada", createdAt: 9 }), "ada")).toBeNull();
    expect(heldAskFor(held, here(ON), "ada")).toBeNull();
  });
});

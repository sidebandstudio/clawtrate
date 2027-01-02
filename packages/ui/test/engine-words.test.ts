// On the engine no line says "gateway": the not-run line, the bot dialogs, cards, routines and
// the connection screen name the machine the bots live on ("this Mac", or its name) instead. On a
// gateway every line keeps its gateway words.
import {
  emptyActivity,
  initialState,
  newRun,
  type BotDeleteOutcome,
  type ClawtrateBridge,
  type ConnectionError,
  type ConnectionState,
  type HostInfo,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { copyUnavailable, elsewhereLine, unconfirmedLine } from "../src/bots/copy-words.ts";
import {
  changedLine,
  deleteLines,
  finalLine,
  folderOption,
  keepsHeading,
  removesHeading,
  resultView,
} from "../src/bots/delete-words.ts";
import { approvalView, resolvedView } from "../src/cards/model.ts";
import { rawPlace } from "../src/cards/raw-format.ts";
import { settlingRaw } from "../src/cards/raw.ts";
import { ConnectScreen } from "../src/ConnectScreen.tsx";
import { homeInside, inside } from "../src/computer-title.ts";
import { atStart, engineMachine, machineName } from "../src/format.ts";
import { endingOf, notRunWords, turnErrorOf, type RunEnding } from "../src/live.ts";
import { RunEnding as RunEndingCard } from "../src/LiveTurn.tsx";
import { CUT_WORDS, cutWords, wholeMessageText } from "../src/message-words.ts";
import { problems, type Draft } from "../src/routines/draft.ts";
import { FIRST_RUN_WORDS } from "../src/setup/first-run-words.ts";
import { MACHINE_WORDS } from "../src/setup/machine-words.ts";
import { zoneWords } from "../src/routines/schedule.ts";
import { nextRunZoneWords, omittedWords } from "../src/routines/words.ts";
import { Deadline, SEARCH_WORDS, searchStatus } from "../src/search/rules.ts";
import { deleteQuestion } from "../src/task-menu.ts";
import { unconfirmed, UNCONFIRMED } from "../src/task-model.ts";
import { restartWaitingMessages } from "../src/update-restart.ts";
import { ENGINE_USAGE_COUNTING, limitsErrorOn, USAGE_COUNTING } from "../src/usage/words.ts";

const MAC = { engine: true as const, computer: "this Mac" };
const NOW = 1_795_000_000_000;

/** A run that failed before it was handed to the agent, with `message` as its failure. */
const notRun = (message: string): Run => ({
  ...newRun("run-1", { state: "running", origin: "local", bound: true }, NOW),
  state: "failed",
  outcomeKnown: true,
  endedAt: NOW + 300,
  error: { message, kind: null },
});

type NotRunEnding = Extract<RunEnding, { kind: "not-run" | "not-started" }>;
const endingFor = (message: string) => endingOf(notRun(message)) as NotRunEnding;
const cause = (kind: string, words: string | null = null) =>
  ({ kind: "not-run", cause: { kind, words } }) as NotRunEnding;

describe("the not-run line on the engine", () => {
  it("names no gateway: its titles, and each reason the desk worded", () => {
    const on = (ending: NotRunEnding, earlier = false) => notRunWords(ending, "Otto", earlier, MAC);
    expect(on({ kind: "not-started" }).title).toBe("This message didn't run");
    expect(on({ kind: "not-started" }, true).title).toBe("An earlier message didn't run");
    expect(on({ kind: "not-run", cause: null }).title).toBe("This message didn't run");
    expect(on({ kind: "not-started" }).reason).toBe("No reason was given.");
    expect(on({ kind: "not-run", cause: null }).reason).toBe("No reason was given.");
    expect(on(cause("unsaid")).reason).toBe("No reason was given.");
    expect(on(cause("still-setting-up")).reason).toBe("The task was still being set up.");
    expect(on(cause("passing-fault")).reason).toBe("A passing fault on this Mac stopped it.");
    expect(
      notRunWords(cause("passing-fault"), "Otto", false, { engine: true, computer: "studio" })
        .reason,
    ).toBe("A passing fault on studio stopped it.");
    expect(on(cause("other", "This bot no longer exists."))).toEqual({
      title: "This message didn't run",
      reason: "The reason is under Details.",
      ways: [],
    });
    // The model way and the Computer Use timeout don't name the gateway: as they are.
    expect(on(cause("other", "The model refused this turn."))).toEqual({
      title: "This message didn't run",
      reason: "Try again, or choose another model for this bot.",
      ways: ["model"],
    });
    expect(on(cause("computer-use-timeout")).reason).toBe(
      notRunWords(cause("computer-use-timeout"), "Otto").reason,
    );
  });

  it("asks for Try again on the card where one is offered", () => {
    const transcript = {
      ...emptyActivity,
      sessionKey: "agent:otto:task",
      status: "ready",
      items: [],
      runs: [],
      outbox: [],
      error: null,
      hasMore: false,
    } as unknown as Transcript;
    const run = notRun("session changed before sessions.create");
    const ending = endingOf(run)!;
    const turn = turnErrorOf(run, ending as never, transcript, "agent:otto:task", "Otto", MAC);
    expect(turn.title).not.toMatch(/gateway/i);
    expect(turn.reason ?? "").not.toMatch(/gateway/i);
  });

  it("keeps the gateway's words on a gateway", () => {
    expect(notRunWords(endingFor(""), "Otto").title).toBe("The gateway couldn't run this message");
    expect(notRunWords(endingFor(""), "Otto", true).title).toBe(
      "The gateway couldn't run an earlier message",
    );
    expect(notRunWords(endingFor(""), "Otto").reason).toBe("The gateway didn't say why.");
    expect(notRunWords(cause("other", "Something odd."), "Otto").reason).toBe(
      "The gateway's reason is under Details.",
    );
    expect(notRunWords({ kind: "not-started" }, "Otto").title).toBe(
      "The gateway didn't start a run for this message",
    );
  });
});

describe("F-102: a failed turn's card on the engine words what its record says", () => {
  const transcript = {
    ...emptyActivity,
    sessionKey: "agent:otto:task",
    status: "ready",
    items: [],
    runs: [],
    outbox: [],
    error: null,
    hasMore: false,
  } as unknown as Transcript;
  /** The card's reason for a turn handed to the agent that failed with `kind` and `message`. */
  const reason = (
    kind: string | null,
    message: string,
    /** Null: on a gateway. */
    connection: { engine: true; computer: string } | null = MAC,
  ) => {
    const run: Run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, NOW),
      state: "failed",
      outcomeKnown: true,
      reportedStartAt: NOW,
      endedAt: NOW + 300,
      error: { message, kind },
    };
    const on = connection ?? undefined;
    const ending = endingOf(run, transcript, on)!;
    expect(ending.kind).toBe("failed");
    return turnErrorOf(run, ending as never, transcript, "agent:otto:task", "Otto", on).reason;
  };

  it("says each kind as the record types it, never a refusal", () => {
    expect(reason("process-ended", "claude exited with code 1")).toBe(
      "The agent program stopped before the turn finished.",
    );
    expect(reason("usage-limit", "You've hit your limit")).toBe("This turn hit a usage limit.");
    expect(reason("not-found", "spawn claude ENOENT")).toBe("The agent program isn't on this Mac.");
    expect(reason("not-signed-in", "Invalid API key", { engine: true, computer: "studio" })).toBe(
      "The agent program isn't signed in on studio.",
    );
    expect(reason("auth-required", "Authentication required")).toBe(
      "This model needs a sign-in with its provider.",
    );
  });

  it("says the reason is under Details for another failure, and none was given with no words", () => {
    expect(reason("other", "Codex ended the turn early (max_tokens)")).toBe(
      "The reason is under Details.",
    );
    expect(reason(null, "The agent's program ended.")).toBe("The reason is under Details.");
    expect(reason("other", "")).toBe("No reason was given.");
    // Words that say more still say it.
    expect(reason("other", "Connection error: socket hang up")).toBe(
      "The connection to the model's provider dropped.",
    );
  });

  it.each([
    "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    "API Error: Unable to connect to API (EAI_AGAIN)",
    "connect ENETUNREACH 203.0.113.7:443",
    "Connection failed: error sending request",
  ])("#9540: a run that never reached the provider says to check the internet: %s", (words) => {
    const line = "Couldn't reach the model's provider. Check the internet connection on studio.";
    const connection = { engine: true as const, computer: "studio" };
    expect(reason("other", words, connection)).toBe(line);
    // What the engine's record says by its kind comes first, and a gateway's words stay.
    expect(reason("busy", words, connection)).toBe("Try again in a moment.");
    expect(reason("other", words, null)).not.toBe(line);
  });

  it("#9540: a connection that was answered, or words about one, aren't taken for no internet", () => {
    for (const words of [
      "connect ECONNREFUSED 127.0.0.1:4000",
      "read ECONNRESET",
      "The check said: Connection failed: no such table",
    ])
      expect(reason("other", words), words).toBe("The reason is under Details.");
  });

  it.each([
    "This conversation got too long for Codex. Your next message carries on from what was said so far.",
    "This conversation is too long for Codex to go on. Start a new task; this one stays as it is.",
  ])(
    "#4332: shows the engine's sentence, the program's words under Details, with Try again not leading: %s",
    (line) => {
      const said = "Codex ran out of room in the model's context window.";
      const card = (error: Partial<NonNullable<Run["error"]>>) => {
        const run: Run = {
          ...notRun(line),
          reportedStartAt: NOW,
          error: { message: line, kind: "other", ...error },
        };
        const ending = endingOf(run, transcript, MAC)!;
        return turnErrorOf(run, ending as never, transcript, "agent:otto:task", "Otto", MAC);
      };
      expect(card({ detail: said })).toMatchObject({
        reason: line,
        details: said,
        retryLeads: false,
      });
      // As an app from before this reads it, with no words beside the line: today's card, which says
      // the same under Details.
      expect(card({})).toMatchObject({
        reason: "The reason is under Details.",
        details: line,
        retryLeads: true,
      });
    },
  );

  it("keeps a gateway's words", () => {
    expect(reason("process-ended", "claude exited with code 1", null)).toBe(
      "The model's provider refused the request.",
    );
  });
});

describe("#4320: a turn stopped for a rule its agent can't be held to", () => {
  const RULES_LINE =
    "This bot's rules are not enforced on Codex: using docs. Change its rules or what it runs on.";
  const transcriptOf = (run: Run) =>
    ({
      ...emptyActivity,
      sessionKey: "agent:otto:task",
      status: "ready",
      items: [{ id: "m1", role: "user", blocks: [] }],
      runs: [run],
      outbox: [],
      error: null,
      hasMore: false,
    }) as unknown as Transcript;
  /** What the card says, and the card as drawn, for a turn that failed so. */
  const card = (error: NonNullable<Run["error"]>, change: Partial<Run> = {}, canManage = false) => {
    const run: Run = { ...notRun(error.message), error, ...change };
    const transcript = transcriptOf(run);
    const connection = {
      ...initialState.connection,
      status: "connected" as const,
      canManage,
      retryTargets: true,
      ...MAC,
    };
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: {
          info: { kind: "desktop", version: "test", engine: true },
          getState: () => ({
            ...initialState,
            connection,
            workMachines: [],
            accounts: {
              ...initialState.accounts,
              bindings: [{ botId: "otto", provider: "codex", account: "codex:codex" }],
            },
          }),
          subscribe: () => () => {},
          send: async () => {},
          invoke: async () => undefined,
        } as unknown as ClawtrateBridge,
        children: createElement(RunEndingCard, {
          run,
          bot: { id: "otto", name: "Otto" },
          transcript,
          taskKey: "agent:otto:task",
          connection,
        } as never),
      }),
    );
    const ending = endingOf(run, transcript, MAC)!;
    const said = turnErrorOf(run, ending as never, transcript, "agent:otto:task", "Otto", MAC);
    return { ending: ending.kind, said, html: html.replaceAll("&#x27;", "'") };
  };
  /** The failure as the engine records it: its line, the line again as its detail, and its mark. */
  const ruled = (line: string) => ({
    message: line,
    kind: "other",
    detail: line,
    rules: true as const,
  });
  const shown = (line: string) => `<p class="turn-error-reason">${line}</p>`;

  it("shows the engine's line on the card, whether it stopped before the run or during it", () => {
    for (const [ending, change] of [
      ["not-run", {}],
      ["failed", { reportedStartAt: NOW }],
    ] as const) {
      const { said, html, ...drawn } = card(ruled(RULES_LINE), change);
      expect(drawn.ending).toBe(ending);
      expect(said).toMatchObject({
        reason: RULES_LINE,
        details: null,
        retryLeads: false,
      });
      expect(html).toContain('role="alert"');
      expect(html).toContain(shown(RULES_LINE));
      expect(html).not.toContain("The reason is under Details.");
    }
  });

  it("#5957: words the bot may already have say so on the card, with Try again to send them once more", () => {
    const line =
      "Clawtrate restarted before it could tell whether Otto got this. " +
      "Check what Otto did before you send it again.";
    const { ending, said, html } = card(
      { message: line, kind: "other", detail: line },
      { reportedStartAt: NOW, anchorItemId: "m1" },
    );
    expect(ending).toBe("failed");
    // Not the way it leads: sending twice is what the line warns of.
    expect(said).toMatchObject({ reason: line, details: null, retryLeads: false });
    expect(html).toContain(shown(line));
    expect(html).toContain(">Try again</button>");
  });

  it("#6186: so does one whose program ended before it showed that it had them", () => {
    const line =
      "Claude Code stopped before Clawtrate could tell whether Otto got this. " +
      "Check what Otto did before you send it again.";
    const { said, html } = card(
      { message: line, kind: "process-ended", detail: line },
      { reportedStartAt: NOW, anchorItemId: "m1" },
    );
    expect(said).toMatchObject({ reason: line, details: null, retryLeads: false });
    expect(html).toContain(shown(line));
    expect(html).toContain(">Try again</button>");
  });

  it("#6093: once the message went again, its card says why and no longer offers Try again", () => {
    const line = "Codex hasn't said whether Otto got this. Check what Otto does.";
    for (const [ending, change] of [
      ["failed", { reportedStartAt: NOW }],
      ["not-run", {}],
    ] as const) {
      const at = { ...change, anchorItemId: "m1" };
      const error = { message: line, kind: "other", detail: line };
      const { ending: drawn, said, html } = card(error, { ...at, sentAgain: true });
      expect(drawn).toBe(ending);
      expect(said.resend).toBeNull();
      expect(html).toContain(shown(line));
      expect(html).not.toContain(">Try again</button>");
      expect(card(error, at).html).toContain(">Try again</button>");
    }
  });

  it("shows the line whole where a server is named for a model, and offers no other model", () => {
    const line =
      "This bot's rules are not enforced on Codex: using model. Change its rules or what it runs on.";
    const { html } = card(ruled(line));
    expect(html).toContain(shown(line));
    expect(html).not.toContain("Change model");
  });

  it("shows the line that its rules couldn't be checked, and still offers Try again", () => {
    const line =
      "This bot's rules can't be checked on Codex: using docs. Try again, or change its rules or what it runs on.";
    const { html } = card(ruled(line), { anchorItemId: "m1" });
    expect(html).toContain(shown(line));
    expect(html).toContain(">Try again</button>");
  });

  it("#4320: offers no Details that say the card's line again, and keeps any that say more", () => {
    for (const change of [{}, { reportedStartAt: NOW }]) {
      expect(card(ruled(RULES_LINE), change).html).not.toContain(">Details");
      const said = "Codex can't hold a rule about docs.";
      const more = card({ ...ruled(RULES_LINE), detail: said }, change);
      expect(more.said).toMatchObject({ reason: RULES_LINE, details: said });
      expect(more.html).toContain(">Details");
    }
  });

  it("#4320: offers Open Rules to a person who may change the bot's rules, and to no one else", () => {
    for (const change of [{}, { reportedStartAt: NOW }]) {
      expect(card(ruled(RULES_LINE), change, true).html).toContain(">Open Rules</button>");
      expect(card(ruled(RULES_LINE), change, false).html).not.toContain("Open Rules");
    }
    // A failure the engine doesn't mark as a rule's, though its words are its detail.
    const { rules: _rules, ...unmarked } = ruled(RULES_LINE);
    expect(card(unmarked, {}, true).html).not.toContain("Open Rules");
  });

  it("#4320: keeps Try again first where the rules couldn't be checked, then Open Rules", () => {
    const line =
      "This bot's rules can't be checked on Codex: using docs. Try again, or change its rules or what it runs on.";
    for (const change of [{}, { reportedStartAt: NOW }]) {
      const { html } = card(ruled(line), { ...change, anchorItemId: "m1" }, true);
      const again = html.indexOf(">Try again</button>");
      expect(again).toBeGreaterThan(-1);
      expect(html.indexOf(">Open Rules</button>")).toBeGreaterThan(again);
    }
  });

  it("never takes the reason of any other failure, or of a kind it doesn't know, as the engine's own", () => {
    for (const change of [{}, { reportedStartAt: NOW }])
      for (const kind of ["other", "later-kind"]) {
        const { said, html } = card({ message: RULES_LINE, kind }, change);
        expect(said).toMatchObject({ reason: "The reason is under Details.", details: RULES_LINE });
        expect(html).toContain(shown(RULES_LINE));
      }
  });

  it("#5276: a failed run's card says its short reason, once, instead of where to find it", () => {
    // The second is one of those the app has its own words for, the same ones here.
    for (const why of [
      "The model didn't answer within 120 seconds.",
      "The model provider is overloaded.",
    ]) {
      const { html } = card({ message: why, kind: "other" }, { reportedStartAt: NOW });
      expect(html).toContain(shown(why));
      expect(html.split(why)).toHaveLength(2);
      expect(html).not.toContain("under Details");
      expect(html).not.toContain(">Details<");
    }
    // The provider said more than the card does.
    const more = "The model provider is overloaded. Code 529.";
    const { html } = card({ message: more, kind: "other" }, { reportedStartAt: NOW });
    expect(html).toContain(shown("The model provider is overloaded."));
    expect(html).toContain(">Details<");
  });

  it("#5276: a long reason, or a program's data or markup, stays under Details", () => {
    for (const why of [
      "The model stopped. ".repeat(12),
      'API error {"type":"overloaded"}',
      "API Error: 502 <html><head><title>Bad gateway</title>",
      "Closed: </body>",
    ]) {
      const { html } = card({ message: why, kind: "other" }, { reportedStartAt: NOW });
      expect(html).toContain(shown("The reason is under Details."));
      expect(html).toContain(">Details<");
    }
  });
});

describe("the machine's name", () => {
  it("is this Mac, its name, or your computer; at a sentence's head, capitalised only as words", () => {
    expect(machineName({ computer: "this Mac" })).toBe("this Mac");
    expect(machineName({ computer: "studio" })).toBe("studio");
    expect(machineName({ computer: "this computer" })).toBe("your computer");
    expect(machineName({})).toBe("your computer");
    expect(atStart("this Mac")).toBe("This Mac");
    expect(atStart("your computer")).toBe("Your computer");
    expect(atStart("studio")).toBe("studio");
  });

  it("#5163: inside a sentence only this computer's own name turns small, never another's or a given one", () => {
    const name = "This Mac";
    expect(homeInside({ kind: "here", name: "This Mac, while Clawtrate is open" })).toBe(
      "this Mac",
    );
    expect(homeInside({ kind: "code", thisMac: true, name })).toBe("this Mac");
    expect(homeInside({ kind: "code", thisMac: true, name, called: name })).toBe(name);
    expect(homeInside({ kind: "code", name })).toBe(name);
    expect(homeInside({ kind: "ssh", name })).toBe(name);
  });

  it("#5163: only the app's own names change, whole; a name a person gave stays as it is", () => {
    for (const own of ["Mac", "PC", "computer"]) {
      expect(atStart(`this ${own}`)).toBe(`This ${own}`);
      expect(inside(`This ${own}`)).toBe(`this ${own}`);
      expect(inside(`this ${own}`)).toBe(`this ${own}`);
    }
    // The phone app's own name for itself.
    expect(atStart("this iPhone")).toBe("This iPhone");
    expect(inside("This Mac, while Clawtrate is open")).toBe("this Mac");
    for (const given of ["this old Mac", "This old Mac", "This Mac mini", "this Mac, upstairs"]) {
      expect(atStart(given)).toBe(given);
      expect(inside(given)).toBe(given);
    }
  });
});

describe("each changed line, on the engine and on a gateway", () => {
  it("deleting a bot", () => {
    const read = { folder: "own" as const, createdAt: 1, sharedWith: [], sharedOmitted: 0 };
    // The box has no line on the engine: where the folder goes is said after the delete.
    expect(folderOption("Otto", read, "this Mac").line).toBeNull();
    expect(folderOption("Otto", read).line).toMatch(/gateway's machine/);
    expect(removesHeading("this Mac")).toBe("This Mac removes");
    expect(removesHeading()).toBe("The gateway removes");
    expect(keepsHeading("this Mac")).toBe("Clawtrate asks this Mac to keep");
    // Nothing goes to a Trash on the engine: the line says only what doesn't come back.
    expect(finalLine("Otto", true, "this Mac")).toBe("Otto and its tasks won't come back.");
    expect(finalLine("Otto", true)).toMatch(/folders the gateway removes/);
    // Kept on disk, and still gone for the app: the keep list doesn't contradict the line above.
    const own = { ...read, workspace: null };
    expect(deleteLines("Otto", own, false, "this Mac").stays[0]).toBe(
      "Its tasks, with the files sent in them, and its routines; the app can't bring them back",
    );
    expect(deleteLines("Otto", own, false).stays[0]).toBe(
      "Its workspace folder, with its files and memory",
    );
    const gone = { kind: "changed", reason: "gone", read: {} } as unknown as BotDeleteOutcome;
    expect(changedLine("Otto", gone, "this Mac")).toBe(
      "Otto is no longer on this Mac. Nothing was sent.",
    );
    expect(changedLine("Otto", gone)).toBe(
      "Otto is no longer listed on the gateway. Nothing was sent.",
    );
    const answered = {
      kind: "answered",
      deleteFiles: true,
      removedBindings: 0,
      removed: [],
      removedOmitted: 0,
      missingOmitted: 0,
      failed: [],
      failedOmitted: 0,
      purgeFailed: true,
      listed: false,
    } as BotDeleteOutcome;
    const lines = resultView("Otto", answered, "this Mac")!.lines.map((line) => line.text);
    expect(lines).toEqual([
      "Otto is no longer listed on this Mac.",
      "This Mac couldn't clear its task records.",
      "What is left has to be handled on this Mac.",
    ]);
    // Deleted for good, the notice says where the folder went: the engine's answer to Delete,
    // as its client makes it, with `folder` from the engine's `bot.purged`.
    const forGood = (folder?: "trash" | "deleted"): BotDeleteOutcome => ({
      kind: "answered",
      deleteFiles: true,
      removedBindings: 0,
      removed: [],
      removedOmitted: 0,
      missingOmitted: 0,
      failed: [],
      failedOmitted: 0,
      purgeFailed: false,
      ...(folder !== undefined && { folder }),
      listed: false,
    });
    const notice = (outcome: BotDeleteOutcome, on: string) => {
      const view = resultView("Otto", outcome, on)!;
      return [view.title, ...view.lines.map((line) => line.text)];
    };
    expect(notice(forGood("trash"), "this Mac")).toEqual([
      "Otto is deleted",
      "Its folder is in the Trash on this Mac.",
    ]);
    expect(notice(forGood("deleted"), "this Mac")).toEqual(["Otto is deleted, with its folder"]);
    expect(notice(forGood(), "this Mac")).toEqual(["Otto is deleted"]);
    // On another machine, the Trash is that machine's: the one the dialog's connection is on.
    const studio = engineMachine({ engine: true, computer: "studio" })!;
    expect(notice(forGood("trash"), studio)).toEqual([
      "Otto is deleted",
      "Its folder is in the Trash on studio.",
    ]);
    // A gateway's answer keeps its words.
    expect(
      resultView("Otto", { ...answered, purgeFailed: false } as BotDeleteOutcome)!.lines,
    ).toEqual([
      { text: "The gateway no longer lists Otto." },
      { text: "The gateway didn't report moving any folder." },
    ]);
    const unconfirmedDelete = {
      kind: "unconfirmed",
      message: "lost",
      deleteFiles: false,
      listed: null,
    } as BotDeleteOutcome;
    expect(resultView("Otto", unconfirmedDelete, "this Mac")!.title).toBe(
      "This Mac didn't confirm the delete",
    );
  });

  it("first run names the machine the bots run on, and a computer is what a machine can be", () => {
    expect(MACHINE_WORDS.anotherLine).toBe(
      "A server or another computer, over SSH or with a setup code",
    );
    expect(FIRST_RUN_WORDS.unreachable("Claude Code", "this Mac")).toBe(
      "This Mac won't let Clawtrate reach Claude Code's sign-in.",
    );
    expect(FIRST_RUN_WORDS.unreachable("Codex", "studio")).toBe(
      "studio won't let Clawtrate reach Codex's sign-in.",
    );
  });

  it("duplicating and adding a bot", () => {
    expect(copyUnavailable("Otto", "offline", "this Mac")).toBe(
      "Not connected to this Mac. Duplicating Otto needs the connection.",
    );
    expect(copyUnavailable("Otto", "offline")).toMatch(/the gateway/);
    expect(unconfirmedLine("Otto", true, "this Mac")).toBe(
      "Couldn't confirm creation. This Mac lists a bot called Otto. Open it to review it.",
    );
    expect(elsewhereLine("gateway")).toMatch(/another computer/);
  });

  it("a message read whole", async () => {
    expect(cutWords(true)).toMatchObject({
      gone: "This message is no longer there.",
      gatewayCut: "Only the start of this message came through.",
      changed: "This conversation changed first. Try again.",
    });
    expect(cutWords(false)).toBe(CUT_WORDS);
    const cut = { itemId: "i", messageId: "m", clipped: false, part: 0 };
    const message = { role: "assistant" as const, text: "a", cut };
    await expect(
      wholeMessageText(message, { read: async () => null, engine: true }),
    ).rejects.toThrow("This message is no longer there.");
    await expect(wholeMessageText(message, { read: async () => null })).rejects.toThrow(
      CUT_WORDS.gone,
    );
  });

  it("a task's delete and model lines", () => {
    expect(deleteQuestion("Disk", "Otto", false, "this Mac").body[0]).toBe(
      "This removes the task, its conversation and Otto's notes on it from this Mac, with Clawtrate's copies of the files sent in it. It can't be undone. Anything else Otto saved to its memory or folder stays.",
    );
    // Only the engine keeps copies of a chat's files.
    expect(deleteQuestion("Disk", "Otto", false).body[0]).toBe(
      "This removes the task and its conversation from the gateway. It can't be undone. What Otto saved to memory during it stays.",
    );
    expect(unconfirmed("this Mac")).toBe("Couldn't confirm the change. Showing what this Mac has.");
    expect(unconfirmed()).toBe(UNCONFIRMED);
  });

  it("#7291: an answered engine card draws no conclusion about the sending device from missing gateway events", () => {
    for (const on of ["this Mac", "Studio"])
      expect(settlingRaw(true, [], [], on)).toEqual({ events: [], notes: [] });
    expect(settlingRaw(true, [], []).notes).toEqual([
      "This app did not receive the gateway's record of how it was settled.",
      "This app sent nothing to settle it.",
    ]);
  });

  it("approvals and their Raw", () => {
    const card = {
      kind: "plugin",
      status: "pending",
      agentId: null,
      relation: null,
      plugin: { title: "Write", detail: null, pluginId: null, toolName: null, severity: null },
      systemAgent: null,
      exec: null,
      allowedDecisions: ["allow-once", "allow-always"],
    } as never;
    expect(approvalView(card, [], undefined, "this Mac").form.sentence).toBe(
      "Clawtrate remembers this for the same kind of request.",
    );
    expect(approvalView(card, [], undefined).form.sentence).toBe(
      "The gateway will remember this decision for requests it treats as the same.",
    );
    const closed = { ...(card as object), status: "closed", decision: null } as never;
    expect(resolvedView(closed, [], undefined, undefined, "this Mac").sentence).toBe(
      "This request was settled while this app was not watching. How it was settled wasn't recorded.",
    );
    expect(rawPlace("this Mac")).toEqual({
      region: "What this Mac sent",
      loading: "Loading what this Mac sent…",
      failed: "Couldn't load what this Mac sent.",
    });
  });

  it("routines", () => {
    expect(omittedWords(2, "this Mac")).toBe("This Mac has 2 more routines than Clawtrate keeps.");
    expect(omittedWords(2)).toMatch(/^The gateway has/);
    const cron = { kind: "cron", expr: "0 8 * * *", tz: null } as never;
    expect(zoneWords(cron, "this Mac")).toBe("this Mac's time");
    expect(zoneWords(cron)).toBe("gateway's time");
    const routine = { enabled: true, nextRunAt: NOW, schedule: cron } as never;
    expect(nextRunZoneWords(routine, NOW, "this Mac")).toBe(
      "Your time. The schedule itself runs in this Mac's time zone.",
    );
  });

  it("a routine's instruction takes the engine's limit, and says so past it", () => {
    const draft = {
      name: "Morning",
      text: "x".repeat(64 * 1024 + 1),
      when: "every",
      count: "1",
      unit: "hours",
      cron: "",
      locked: true,
    } as unknown as Draft;
    expect(problems(draft, NOW).text).toBe(
      "This instruction is longer than a routine can hold. Shorten it to save a change.",
    );
    expect(problems({ ...draft, text: "x".repeat(5_000) }, NOW).text).toBe(undefined);
  });

  it("search, usage and an update's restart", () => {
    expect(new Deadline("this Mac").message).toBe("this Mac didn't answer in 8 seconds");
    expect(new Deadline().message).toBe("the gateway didn't answer in 8 seconds");
    expect(SEARCH_WORDS.botsStaleOn("this Mac")).toBe(
      "Couldn't load the bots on this Mac. Showing the ones loaded before.",
    );
    expect(limitsErrorOn("this Mac")).toBe("Couldn't read the limits from this Mac.");
    expect(ENGINE_USAGE_COUNTING).not.toBe(USAGE_COUNTING);
    const waiting = (connection: Partial<ConnectionState>) => ({
      connection: { ...initialState.connection, ...connection },
      bots: [{ id: "otto", name: "Otto" }],
      tasksByBot: { otto: [{ key: "task" }] },
      transcripts: { task: { outbox: [{ status: "queued", onItsWay: true }] } },
    });
    expect(restartWaitingMessages(waiting(MAC) as never)).toBe(
      "1 message to Otto hasn't been sent yet. Restarting discards it: it isn't kept as a draft. Runs on this Mac keep going.",
    );
    expect(restartWaitingMessages(waiting({}) as never)).toMatch(/Runs on the gateway keep going/);
  });
});

/** The engine's screens as drawn: none says "gateway". */
describe("no engine screen says gateway", () => {
  const info: HostInfo = { kind: "desktop", version: "test", engine: true };
  const bridgeOf = (connection: ConnectionState) =>
    ({
      info,
      getState: () => ({ ...initialState, connection }),
      subscribe: () => () => {},
      send: async () => {},
      invoke: async () => undefined,
    }) as unknown as ClawtrateBridge;
  const connectScreen = (change: Partial<ConnectionState>, mismatch: ConnectionError | null) => {
    const connection = { ...initialState.connection, ...change };
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: bridgeOf(connection),
        children: createElement(ConnectScreen, {
          connection,
          mismatch,
        }),
      }),
    );
  };
  const version: ConnectionError = {
    code: "PROTOCOL_MISMATCH",
    message: "This engine does not speak protocol 1.",
    hint: null,
    protocol: { gateway: null, client: 1 },
  };
  const other = {
    engine: true as const,
    computer: "studio",
    otherComputer: { name: "studio", host: "studio.example.net", current: true, here: "this Mac" },
  };
  const notRunCard = (message: string) => {
    const run = notRun(message);
    const transcript = {
      ...emptyActivity,
      sessionKey: "agent:otto:task",
      status: "ready",
      items: [],
      runs: [run],
      outbox: [],
      error: null,
      hasMore: false,
    } as unknown as Transcript;
    const connection = { ...initialState.connection, status: "connected" as const, ...MAC };
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: bridgeOf(connection),
        children: createElement(RunEndingCard, {
          run,
          bot: { id: "otto", name: "Otto" },
          transcript,
          taskKey: "agent:otto:task",
          connection,
        } as never),
      }),
    );
  };

  /** Search's status lines when the bot list couldn't be read and no bot matched. */
  const staleSearch = (where?: string) =>
    searchStatus({
      query: "disk",
      pending: false,
      groups: [{ id: "bots", count: 0 }],
      firstReply: null,
      discoveryFailed: true,
      connected: true,
      notSearched: null,
      gatewayName: "this Mac",
      ...(where === undefined ? {} : { where }),
    }).join(" ");
  // The engine's delete read: always the bot's own folder, with its creation time, so the lines
  // for no creation record and an unknown folder are never drawn there.
  const ownFolder = { folder: "own" as const, createdAt: 1, sharedWith: [], sharedOmitted: 0 };

  const screens: Array<[string, string]> = [
    ["search, a bot list that couldn't be read", staleSearch("this Mac")],
    ["the delete dialog's folder box", folderOption("Otto", ownFolder, "this Mac").line ?? ""],
    ["starting", connectScreen({ status: "connecting", gatewayUrl: "ws://127.0.0.1:1/ws" }, null)],
    ["loading", connectScreen({ status: "connected", ...MAC }, null)],
    [
      "didn't start",
      connectScreen(
        { status: "error", error: { code: "AUTH_TOKEN_MISMATCH", message: "", hint: null } },
        null,
      ),
    ],
    ["stopped", connectScreen({ status: "disconnected" }, null)],
    ["this Mac's version", connectScreen({ status: "error", error: version, ...MAC }, version)],
    [
      "another machine's version",
      connectScreen({ status: "error", error: version, ...other }, version),
    ],
    ["not run, no reason", notRunCard("")],
    ["not run, the engine's reason", notRunCard("This bot no longer exists.")],
    ["not run, still setting up", notRunCard("session changed before sessions.create")],
  ];

  it("keeps the gateway's search line on a gateway", () => {
    expect(staleSearch()).toContain(SEARCH_WORDS.botsStaleStatus);
    expect(staleSearch("this Mac")).toContain(
      "Couldn't load the bots on this Mac. Searched the ones loaded before.",
    );
  });

  it.each(screens)("%s", (_, html) => {
    expect(html).not.toMatch(/gateway/i);
  });

  it("draws the connecting screen's words, with no form, address or token", () => {
    const drawn = (name: string) => screens.find(([each]) => each === name)![1];
    const starting = drawn("starting");
    const failed = drawn("didn't start");
    const version = drawn("this Mac's version");
    const otherVersion = drawn("another machine's version");
    const title = (html: string) => /<h2[^>]*>([^<]*)<\/h2>/.exec(html)?.[1];
    const lede = (html: string) => /<p class="panel-lede"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
    expect(title(starting)).toBe("Starting Clawtrate on this Mac…");
    expect(title(failed)).toBe("Couldn&#x27;t start Clawtrate");
    expect(lede(failed)).toBe("Press Try again.");
    expect(title(otherVersion)).toBe("studio runs another version");
    expect(lede(otherVersion)).toBe("Update Clawtrate on both computers, then press Try again.");
    expect(title(version)).toBe("Clawtrate&#x27;s engine is from another version");
    expect(lede(version)).toBe("Quit Clawtrate and open it again.");
    expect(version).not.toContain("<button");
    // Try again is the screen's main button, wherever it is offered.
    for (const html of [failed, otherVersion])
      expect(html).toMatch(/<button[^>]*data-variant="primary"[^>]*>Try again<\/button>/);
    for (const html of [starting, failed, version, otherVersion]) {
      expect(html).not.toMatch(/<input|<form|token/i);
      // The logo, the name and the tagline, as on the phone.
      expect(html).toContain("<h1>Clawtrate</h1>");
      expect(html).toContain("<p>Your agents, orchestrated.</p>");
      expect(html).not.toContain("OpenClaw");
    }
  });
});

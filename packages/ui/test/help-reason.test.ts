// Why a run failed, in the Mac's Get help (#6495): the reason the engine recorded for the run the
// panel was opened about, what it says with none, and what of it Ask sends. A screen that doesn't
// ask for the reason, as the iPhone's, keeps the words and the message it had.
import {
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type HelpCheck,
  type Run,
  type RunError,
} from "@clawtrate/core";
import type { FailureKind } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { engineHelpChecks, helpViewer } from "../../engine-client/src/commands/help.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { untilWords } from "../src/bots/runs-on-words.ts";
import { HelpSheet } from "../src/GetHelp.tsx";
import { helpAsk } from "../src/help-ask.ts";
import { helpCause, withReason } from "../src/help-reason.ts";

const NOW = Date.parse("2026-12-24T09:00:00Z");
const PRIVATE = "cat /work/private.txt: raw error, private answer";
const TODAY = `Get help found a problem with "Otto". Find out what's wrong, fix what you can and check that it worked.`;
const NO_REASON = "Get help couldn't determine why this run failed.";

const failed = (id: string, error: Partial<RunError>): Run =>
  ({
    ...{ id, state: "failed", text: PRIVATE },
    steps: [{ status: "failed", title: PRIVATE, result: PRIVATE }],
    error: { message: PRIVATE, kind: "other", ...error },
  }) as unknown as Run;

/** Otto's chat with `runs`, and Get help's checks of its run `runId`, as the engine client says them. */
function stateOf(runs: Run[], runId = "r", { manage = true, name = "Otto" } = {}): ClawtrateState {
  // The run may carry a failure kind introduced by a newer engine.
  const kind = runs.find((each) => each.id === runId)?.error?.kind;
  const failureKind = (kind ?? null) as FailureKind | null;
  const connection = {
    ...initialState.connection,
    ...{ status: "connected" as const, engine: true, target: 1, checksBots: true },
    ...{ canManage: manage, computer: "this Mac" },
  };
  const checks = engineHelpChecks(
    {
      agents: [{ agent: "codex", state: "ready", signInCommand: null }],
      turn: { id: runId, status: "failed", failureKind, resetsAt: null },
    },
    helpViewer(connection),
  );
  return {
    ...initialState,
    connection,
    bots: ["otto", "pip"].map((id) => ({
      ...{ id, name: id === "otto" ? "Otto" : name, emoji: null, avatarUrl: null, theme: null },
      ...{ model: null, isDefault: false },
    })),
    accounts: {
      ...initialState.accounts,
      accounts: [{ id: "codex:codex", provider: "codex", subscription: "codex", status: "ok" }],
      bindings: ["otto", "pip"].map((botId) => ({
        ...{ botId, provider: "codex", account: "codex:codex", model: "default" },
      })),
    },
    transcripts: {
      chat: { sessionKey: "chat", runs },
      other: { sessionKey: "other", runs: [failed("elsewhere", { rules: true })] },
    },
    help: {
      ...{ status: "ready", origin: { gatewayId: null, target: 1 }, checks, repair: null },
      ...{ checkedAt: NOW, attempts: [] },
      subject: { botId: "otto", run: { key: "chat", runId } },
    },
  } as unknown as ClawtrateState;
}

const attemptOf = (state: ClawtrateState): HelpCheck =>
  state.help!.checks.find((each) => each.id === "attempt")!;
const saidOf = (state: ClawtrateState) => withReason(attemptOf(state), state);
const textOf = (found: ReturnType<typeof helpAsk>) =>
  found === null || found === "none" ? found : found.text;

function sheet(state: ClawtrateState): string {
  const bridge = {
    ...{ info: { kind: "desktop", version: "test", engine: true }, getState: () => state },
    ...{ subscribe: () => () => {}, send: async () => {}, invoke: async () => undefined },
  } as unknown as ClawtrateBridge;
  const children = createElement(HelpSheet, { onClose: () => {}, onOpenTask: () => {} });
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children })).replaceAll(
    "&#x27;",
    "'",
  );
}

it("#6495: the panel says the reason the engine recorded, and what to do next", () => {
  const rules = saidOf(stateOf([failed("r", { rules: true, detail: PRIVATE })]));
  expect(rules.line).toBe("The agent couldn't enforce the bot's rules for this run.");
  expect(rules.instead).toBeUndefined();
  const free = (error: Partial<RunError>, manage = true) =>
    saidOf(stateOf([failed("r", { kind: "usage-limit", free: true, ...error })], "r", { manage }));
  expect(free({}).line).toBe("This run reached the limit for free models.");
  expect(free({}).fix).toBe("model");
  const until = NOW + 60 * 60_000;
  expect(free({ resetsAt: until }, false).line).toContain(
    `The limit lasts until ${untilWords(until, NOW)}.`,
  );
  // A reset that has passed is no limit any more.
  expect(free({ resetsAt: NOW }, false).line).toBe(free({}).line);
  // Someone who can't change the bot is told who can.
  const theirs = stateOf([failed("r", { rules: true })], "r", { manage: false });
  expect(sheet(theirs)).not.toContain(">Open Rules</button>");
  expect(saidOf(theirs).instead).toBe(
    "Someone who can change this bot's settings needs to review its rules.",
  );
  // The engine's own line of what to do instead is said as the chat says it.
  const long = "This conversation is too long to go on. Start a new task.";
  expect(saidOf(stateOf([failed("r", { message: long, detail: PRIVATE })])).line).toBe(long);
});

it("#6495: with no recorded reason the panel says so, whatever the run's last step or error says", () => {
  const none = saidOf(stateOf([failed("r", {})]));
  expect(none.line).toBe(NO_REASON);
  expect(none.instead).toBeUndefined();
  expect(JSON.stringify(none)).not.toContain("private");
  // A mark that doesn't belong to its kind of failure proves nothing.
  expect(saidOf(stateOf([failed("r", { free: true })])).line).toBe(NO_REASON);
  expect(saidOf(stateOf([failed("r", { kind: null })])).line).toBe(NO_REASON);
  // A kind from a newer engine has no words here.
  expect(saidOf(stateOf([failed("r", { kind: "new-kind" })])).line).toBe(NO_REASON);
  // One the checks have words for keeps them.
  const limit = stateOf([failed("r", { kind: "usage-limit" })]);
  expect(saidOf(limit)).toEqual(attemptOf(limit));
});

it("#6495: the reason is the opened run's, not a retry's, another failure's or another chat's", () => {
  const runs = [
    failed("first", { rules: true }),
    { ...failed("retry", {}), state: "completed", error: null } as Run,
    failed("last", { kind: "usage-limit", free: true }),
    failed("bare", {}),
  ];
  const cause = (runId: string) => helpCause(stateOf(runs, runId));
  expect(["first", "last"].map(cause)).toEqual(["rules", "free-models"]);
  // `elsewhere` is in another chat alone.
  expect(["retry", "bare", "elsewhere", "gone"].map(cause)).toEqual([null, null, null, null]);
  // Check again asks about the same run, and says the same.
  const state = stateOf(runs, "first");
  const again = { ...state, help: { ...state.help!, checkedAt: NOW + 5 } };
  expect(saidOf(again)).toEqual(saidOf(state));
});

it("#6495: the panel says that the reason goes along, and sends it in fixed words alone", () => {
  const send = (state: ClawtrateState) => textOf(helpAsk(state, helpCause(state)));
  const start = 'Get help found a problem with "Otto".';
  const end = "Find out what's wrong, fix what you can and check that it worked.";
  const rules = stateOf([failed("r", { rules: true, detail: PRIVATE })]);
  const free = stateOf([failed("r", { kind: "usage-limit", free: true })]);
  const opens = "Asking opens a new chat with Otto, without attaching the error.";
  for (const [state, reason] of [
    [rules, "The agent couldn't enforce the bot's rules for that run."],
    [free, "That run reached the limit for free models."],
  ] as const) {
    const preview = sheet(state);
    expect(preview).toContain(`${opens} The message includes “${reason}”`);
    expect(preview).not.toContain(PRIVATE);
    attemptOf(state).line = PRIVATE;
    attemptOf(state).reason = PRIVATE;
    expect(send(state)).toBe(`${start} ${reason} ${end}`);
  }
  expect(sheet(rules)).toContain(">Open Rules</button>");
  expect(sheet(rules)).toMatch(/aria-describedby="help-ask-opens"[^>]*>Ask Otto to fix this/);

  // With none to send, the message is as it was, and the panel says that nothing goes along.
  const none = stateOf([failed("r", {})]);
  expect(send(none)).toBe(TODAY);
  expect(sheet(none)).toContain(`${opens}</p>`);
  // Nor does the engine's own line, shown here, go in the message.
  expect(send(stateOf([failed("r", { message: PRIVATE, detail: PRIVATE })]))).toBe(TODAY);
});

it("#6495: an older engine without bot checks offers no request or sharing preview", () => {
  const state = stateOf([failed("r", { rules: true })]);
  state.connection.checksBots = false;
  expect(saidOf(state).line).toBe("The agent couldn't enforce the bot's rules for this run.");
  expect(helpAsk(state, helpCause(state))).toBeNull();
  expect(sheet(state)).not.toContain("help-ask");
});

it("#6495: a different bot gets the previewed reason about the original bot only", () => {
  const state = stateOf([failed("r", { rules: true }), failed("later", {})], "r", { name: "Pip" });
  state.bots[0] = { ...state.bots[0]!, missingFolder: "/work/otto" };
  const reason = "The agent couldn't enforce the bot's rules for that run.";
  expect(sheet(state)).toContain(
    `Asking opens a new chat with Pip, without attaching the error. The message includes “${reason}”`,
  );
  expect(helpAsk(state, helpCause(state))).toMatchObject({
    bot: { id: "pip" },
    text: `Get help found a problem with "Otto". ${reason} Find out what's wrong, fix what you can and check that it worked.`,
  });
});

it("#6495: another bot of the failed one's name is told apart under Ask", () => {
  const state = stateOf([failed("r", {})], "r", { name: "Otto" });
  state.bots[0] = { ...state.bots[0]!, missingFolder: "/work/otto" };
  expect(sheet(state)).toContain(
    "Asking opens a new chat with another bot named Otto, without attaching the error.",
  );
});

it("#6495: a screen that doesn't ask for the reason keeps the words and the message it had", () => {
  for (const error of [{ rules: true as const }, {}]) {
    const state = stateOf([failed("r", error)]);
    expect(attemptOf(state).line).toBe("This run failed, and Codex didn't say why.");
    expect(attemptOf(state).instead).toBeUndefined();
    expect(textOf(helpAsk(state))).toBe(TODAY);
  }
  const free = stateOf([failed("r", { kind: "usage-limit", free: true })]);
  expect(attemptOf(free).line).toBe("This run stopped at a usage limit.");
  expect(textOf(helpAsk(free))).toBe(TODAY);
});

it("#6495: an incomplete chat record cannot replace a confirmed sign-in or model failure", () => {
  for (const kind of ["not-signed-in", "model-refused"] as const) {
    const state = stateOf([failed("r", { kind })]);
    const confirmed = attemptOf(state);
    state.transcripts.chat!.runs = [failed("r", { kind: null })];
    expect(saidOf(state)).toEqual(confirmed);
  }
});

it("#8618: Get help offers Change model at a free model limit only while this person can act", () => {
  const run = failed("r", { kind: "usage-limit", free: true, resetsAt: NOW + 60_000 });
  const state = stateOf([run]);
  expect(sheet(state)).toContain('data-testid="help-attempt-fix"');
  expect(sheet(state)).toContain("Change model");
  expect(sheet(state)).toContain("The limit lasts until");
  expect(sheet(stateOf([run], "r", { manage: false }))).not.toContain(
    'data-testid="help-attempt-fix"',
  );
  const readOnly = { ...state, connection: { ...state.connection, onlyReads: true as const } };
  expect(sheet(readOnly)).not.toContain('data-testid="help-attempt-fix"');
  expect(saidOf(readOnly).line).toContain("The limit lasts until");
  expect(saidOf({ ...state, bots: [] }).fix).toBeUndefined();
});

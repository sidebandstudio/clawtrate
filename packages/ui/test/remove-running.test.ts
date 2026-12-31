// Removing a subscription while a job of a bot runs on it, on Settings › Providers and the bot's
// Runs on row, from the shell as the engine's client folds it. Names are made up.
import {
  initialAccountsState,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { foldShell } from "../../engine-client/src/fold/shell.ts";
import { useProvidersSection } from "../src/bots/ProvidersSection.tsx";
import { SubscriptionRow } from "../src/bots/RunsOnSubscription.tsx";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { forgetRemovedSheets, forgetSheets, keepSheet, sheetKey } from "../src/kept-sheets.ts";
import { followUnsent } from "../src/unsent-here.ts";
import { act, create, setUpRailWorld, type Instance, type Renderer } from "./rail-harness.ts";

vi.mock("../src/bots/Dialog.tsx", async (actual) => {
  const react = await import("react");
  type Asked = Record<"title" | "text" | "action", string> &
    Record<"onAction" | "onCancel", () => void>;
  return {
    ...(await actual<object>()),
    Confirm: ({ title, text, action, onAction, onCancel }: Asked) =>
      react.createElement(
        "dialog",
        null,
        react.createElement("p", null, `${title} ${text}`),
        react.createElement("button", { onClick: onCancel }, "Cancel"),
        react.createElement("button", { onClick: onAction }, action),
      ),
  };
});
setUpRailWorld();

/** What each subscription is called; any other is a "Desk". */
const NAMES: Record<string, string> = { codex: "Default", spare: "Spare" };
type RunsOn = { id: string; removed?: { agent: string; name: string } };
type Facts = {
  /** What Moss runs on; Lark is always on Codex's own. */
  moss: string;
  listed: string[];
  main?: RunsOn | undefined;
  other?: RunsOn | undefined;
  /** Whether the engine keeps a waiting message as it was sent; left out by one from before. */
  waitsAsSent?: boolean | undefined;
  /** Whether a message in the other task waits for its plan's reset. */
  tries?: boolean;
  /** Codex's own is signed out. */
  signedOut?: boolean | undefined;
};

function stateOf({
  moss,
  listed,
  main,
  other,
  waitsAsSent,
  tries,
  signedOut,
}: Facts): ClawtrateState {
  const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
  const connection = {
    ...initialState.connection,
    ...{ status: "connected", ...read, hello: 1, engine: true },
    ...{ computer: "studio", canOperate: true, canManage: true },
    scopes: ["read", "operate", "manage", "owner"],
    ...(waitsAsSent !== undefined && { waitsAsSent }),
  };
  const bot = (id: string, name: string, subscription: string) => ({
    ...{ id, name, label: null, createdAt: 1, checkIns: 0, nextCheckInAt: null, picture: null },
    ...{ agent: "codex", model: null, effort: null, fast: false, permissions: "ask", subscription },
    ...{ status: "ready", failure: null, nameBy: null, previousName: null, renameId: null },
    ...{ commandsRev: 0, pictureRev: 0 },
  });
  const task = (id: string, title: string, isMain: boolean, runsOn: RunsOn | undefined) => ({
    ...{ id, botId: "moss", title, isMain, status: runsOn ? "running" : "idle", waitingFor: null },
    ...{ agentSessionId: null, agentSubscription: null, titleSource: "person", pinned: false },
    ...{ unread: false, archivedAt: null, startedBy: null, model: null, effort: null, fast: null },
    ...{ fastUnavailable: false, createdAt: 1, updatedAt: 1, lastSequence: 0, lastMessageAt: 1 },
    ...{ preview: "", ...(runsOn && { runsOn }) },
  });
  const shell = {
    ...{ t: "shell", sequence: 1 },
    tasks: [
      task("t1", "Moss", true, main),
      {
        ...task("t2", "Count the jars", false, other),
        ...(tries && { status: "failed", waitsForReset: true }),
      },
    ],
    bots: [bot("moss", "Moss", moss), bot("lark", "Lark", "codex")],
    subscriptions: listed.map((id) => ({
      ...{ id, agent: "codex", name: NAMES[id] ?? "Desk", limits: null, out: null },
      ...{ isDefault: id === "codex", models: [], modelsListed: false, modelsAt: null },
      ...{ homeChanged: false, ...(id === "codex" && { startsHere: true }) },
      ...(id !== "codex" && { state: "ready", signingIn: false, lastSignIn: null }),
    })),
    agents: [
      {
        ...{ agent: "codex", state: signedOut ? "not-signed-in" : "ready" },
        ...{ canInstall: true, canSignIn: true, lookedAt: 9 },
        ...{ installCommand: null, installing: false, installUnfinished: false, signingIn: false },
        ...{ lastSignIn: null, modelsListed: true, models: [] },
      },
    ],
  } as unknown as Parameters<typeof foldShell>[1];
  const state = foldShell({ ...initialState, connection } as never, shell, read as never);
  const { accounts } = foldAccounts(state, shell, read, 9);
  return { ...state, accounts: { ...initialAccountsState, ...accounts, status: "ready" } };
}

let shown: Renderer | null = null;
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = null;
});

async function mount(first: Facts, reply?: () => Promise<void>) {
  let facts = first;
  let now = stateOf(facts);
  const listeners = new Set<() => void>();
  const asked: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo,
    getState: () => now,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => {
      asked.push(command);
      if (reply && (command.type === "setAccountLabel" || command.type === "disconnectAccount"))
        return reply();
      return Promise.resolve({ folder: { outcome: "deleted" } });
    },
  } as unknown as ClawtrateBridge;
  function Page() {
    const { accounts, bots, connection } = useClawtrateState();
    const { body } = useProvidersSection({
      ...{ accounts, bots, connection, announce: () => {}, toNav: null, shown: true },
      ...{ initialShown: "codex:desk", onClose: () => {} },
    });
    const bound = accounts.bindings.find((each) => each.botId === "moss")!.account;
    return createElement(
      "main",
      null,
      createElement("section", null, body),
      createElement(SubscriptionRow, {
        botId: "moss",
        account: accounts.accounts.find((each) => each.id === bound) ?? null,
        ...{ bindings: accounts.bindings, siblings: accounts.accounts, onOpen: () => {} },
      }),
    );
  }
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: createElement(Page) }));
  });
  const becomes = (change: Partial<Facts>) =>
    act(async () => {
      facts = { ...facts, ...change };
      now = stateOf(facts);
      for (const listener of listeners) listener();
    });
  return { asked, becomes };
}

type Drawn = Instance & { children: (Drawn | string)[] };
/** Its words, a name's no-break spaces read as plain ones. */
const textOf = (node: Drawn | string): string =>
  typeof node === "string" ? node.replaceAll("\u00a0", " ") : node.children.map(textOf).join("");
const all = (match: (node: Instance) => boolean) => shown!.root.findAll(match) as Drawn[];
const asks = () => all((node) => node.type === "dialog").map((node) => textOf(node.children[0]!));
const page = () => textOf(all((node) => node.type === "section")[0]!);
const lineOf = (bot: string) =>
  all((node) => node.type === "button" && node.props["data-testid"] === `providers-bot-${bot}`)
    .flatMap((row) => row.findAll((node) => node.props.className === "sp-line") as Drawn[])
    .map(textOf);
const runsOnRow = () => all((node) => node.props["data-bs"] === "subscription")[0]!;
const press = (name: string) =>
  act(async () => {
    const [button] = all((node) => node.type === "button" && textOf(node as Drawn) === name);
    (button!.props.onClick as (event: object) => void)({});
  });

const renameButton = () => all((node) => node.props["data-bs"] === "rename")[0]!.props;
const openRename = () => act(() => (renameButton().onClick as () => void)());
const nameField = () =>
  all((node) => node.type === "input" && node.props["aria-label"] === "Name")[0]!.props;
const typeName = (value: string) =>
  act(() => (nameField().onChange as (event: unknown) => void)({ target: { value } }));
const enterName = () =>
  act(async () => {
    (nameField().onKeyDown as (event: unknown) => void)({ key: "Enter" });
  });
const done = () =>
  all((node) => node.type === "button" && node.props.children === "Done")[0]!.props;

const DESK = { id: "desk" };
const GONE = { id: "desk", removed: { agent: "codex", name: "Desk" } };
const FOLDERS =
  "Clawtrate keeps folders that may contain your files. Sign-in data may stay on studio.";

it("#8029: a removed subscription no longer leaves its unfinished rename in the Quit warning", async () => {
  let lost: readonly string[] = [];
  const stop = followUnsent((_, keys) => (lost = keys), undefined);
  try {
    const pending = Promise.withResolvers<void>();
    const at = await mount({ moss: "desk", listed: ["codex", "desk"] }, () => pending.promise);
    await act(() =>
      (all((node) => node.props["data-bs"] === "rename")[0]!.props.onClick as () => void)(),
    );
    const name = all((node) => node.type === "input" && node.props["aria-label"] === "Name")[0]!;
    await act(() =>
      (name.props.onChange as (event: unknown) => void)({ target: { value: "Studio" } }),
    );
    const rename = sheetKey("gw", null, "subscription-name", "codex:desk");
    const adding = sheetKey("gw", null, "subscription-name", "");
    keepSheet(adding, { agent: "codex", name: "Home" });
    const left = stateOf({ moss: "codex", listed: ["codex"] });
    forgetRemovedSheets(stateOf({ moss: "desk", listed: ["codex", "desk"] }));
    forgetRemovedSheets({ ...left, connection: { ...left.connection, connectedAt: 10 } });
    forgetRemovedSheets(stateOf({ moss: "codex", listed: [] }));
    expect(lost).toContain(`sheet ${rename}`);
    await press("Done");
    await at.becomes({ moss: "codex", listed: ["codex"] });
    forgetRemovedSheets(left);
    expect(lost).not.toContain(`sheet ${rename}`);
    await act(async () => pending.reject(new Error("Subscription removed.")));
    expect(lost).not.toContain(`sheet ${rename}`);
    expect(lost).toContain(`sheet ${adding}`);
  } finally {
    stop();
    forgetSheets("gw");
  }
});

it("#8029: Enter saves a subscription name once and a refusal leaves it ready to correct", async () => {
  const first = Promise.withResolvers<void>();
  const save = vi
    .fn<() => Promise<void>>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(undefined);
  const at = await mount({ moss: "desk", listed: ["codex", "desk"] }, save);
  await openRename();
  await typeName("Studio");
  await enterName();
  await enterName();
  expect(at.asked).toHaveLength(1);
  expect(nameField().readOnly).toBe(true);
  await act(async () => first.reject(new Error("That name is taken.")));
  expect(nameField()).toMatchObject({ value: "Studio", readOnly: false });
  await typeName("Garden");
  await enterName();
  expect(at.asked).toMatchObject([
    { type: "setAccountLabel", profileId: "codex:desk", label: "Studio", was: "Desk" },
    { type: "setAccountLabel", profileId: "codex:desk", label: "Garden", was: "Desk" },
  ]);
  expect(all((node) => node.props["data-bs"] === "rename")).toHaveLength(1);
});

it("#8029: you can type the next subscription name while a removal or rename finishes, then save it once", async () => {
  for (const previous of ["remove", "rename"] as const) {
    const first = Promise.withResolvers<void>();
    const reply = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(undefined);
    const at = await mount({ moss: "codex", listed: ["codex", "desk", "spare"] }, reply);
    if (previous === "remove") {
      await press("Remove…");
      await press("Remove");
    } else {
      await openRename();
      await typeName("Garden");
      await press("Done");
    }
    // The list loses Desk before its folder check finishes, or while another device removes it.
    await at.becomes({ listed: ["codex", "spare"] });
    const spare = all(
      (node) => node.type === "button" && node.props["data-account"] === "codex:spare",
    )[0]!;
    await act(() => (spare.props.onClick as () => void)());
    expect(renameButton().disabled).toBe(false);
    await openRename();
    expect(nameField().readOnly).toBe(false);
    await typeName("Studio");
    expect(done().disabled).toBe(true);
    await enterName();
    expect(at.asked).toHaveLength(1);

    await act(async () => {
      if (previous === "remove") first.resolve();
      else first.reject(new Error("Subscription removed."));
    });
    expect(nameField()).toMatchObject({ value: "Studio", readOnly: false });
    expect(done().disabled).toBe(false);
    await press("Done");
    expect(at.asked).toMatchObject([
      { profileId: "codex:desk" },
      { type: "setAccountLabel", profileId: "codex:spare", label: "Studio", was: "Spare" },
    ]);
    expect(renameButton().disabled).toBe(false);
    await act(() => shown!.unmount());
  }
});

it("#6725: before a removal, the job still running, its subscription and where new work goes; Cancel changes nothing", async () => {
  const at = await mount({ moss: "desk", listed: ["codex", "desk"], main: DESK });
  const said =
    "Moss's main task keeps running on Codex · Desk until it ends. New work for Moss goes to Codex.";
  expect(page()).toContain(said);
  await press("Remove…");
  expect(asks()).toEqual([`Remove Codex · Desk? ${said} ${FOLDERS}`]);
  // Another starts while it asks, then each ends: the question says what runs now.
  await at.becomes({ other: DESK });
  expect(asks()[0]).toContain(
    "Moss's main task and task “Count the jars” keep running on Codex · Desk until they end. New work",
  );
  await at.becomes({ main: undefined, other: undefined });
  expect(asks()).toEqual([`Remove Codex · Desk? Moss moves to Codex. ${FOLDERS}`]);
  await press("Cancel");
  expect(asks()).toEqual([]);
  expect(at.asked).toEqual([]);
  expect(textOf(runsOnRow())).toBe("Runs onCodex · Desk");
});

it("#7448: before a removal that moves its bots, says that a message waiting for the reset won't be tried", async () => {
  const listed = ["codex", "desk"];
  const ends =
    "One chat has a message waiting to be tried again. It won't be tried after this change.";
  await mount({ moss: "desk", listed, tries: true });
  expect(page()).toContain(`Moss moves to Codex. ${ends}`);
  await press("Remove…");
  expect(asks()).toEqual([`Remove Codex · Desk? Moss moves to Codex. ${ends} ${FOLDERS}`]);
  await act(() => shown!.unmount());
  // One whose bot isn't on it goes on waiting.
  await mount({ moss: "codex", listed, tries: true });
  await press("Remove…");
  expect(asks()).toEqual([`Remove Codex · Desk? ${FOLDERS}`]);
});

it("#7368: before a removal, that the subscription its bots move to is signed out", async () => {
  const at = await mount({ moss: "desk", listed: ["codex", "desk"], signedOut: true });
  const moves = "Moss moves to Codex. Codex is signed out, so it waits until you sign in.";
  expect(page()).toContain(moves);
  await press("Remove…");
  expect(asks()).toEqual([`Remove Codex · Desk? ${moves} ${FOLDERS}`]);
  await at.becomes({ main: DESK });
  expect(asks()[0]).toContain(
    "New work for Moss goes to Codex. Codex is signed out, so it waits until you sign in.",
  );
  await at.becomes({ main: undefined, signedOut: false });
  expect(asks()).toEqual([`Remove Codex · Desk? Moss moves to Codex. ${FOLDERS}`]);
});

it("#6725: once removed, Providers and Runs on keep the running job apart from the bot's new subscription until it ends", async () => {
  const at = await mount({ moss: "desk", listed: ["codex", "desk"], main: DESK });
  await press("Remove…");
  await press("Remove");
  expect(at.asked).toMatchObject([
    { type: "disconnectAccount", profileId: "codex:desk", moveBotsTo: "codex:codex" },
  ]);
  await at.becomes({ moss: "codex", listed: ["codex"], main: GONE });
  const still = "Main task still running on Codex · Desk (removed)";
  expect(page()).toContain("Subscription removed.");
  expect(lineOf("moss")).toEqual([still]);
  expect(lineOf("lark")).toEqual([]);
  expect(textOf(runsOnRow())).toBe(`Runs onCodex${still}`);
  expect(String(runsOnRow().props["aria-label"]).replaceAll("\u00a0", " ")).toContain(still);
  // A new one of the same name isn't the one it runs on.
  await at.becomes({ listed: ["codex", "desk-2"] });
  expect(lineOf("moss")).toEqual([still]);
  await at.becomes({ main: undefined });
  expect(lineOf("moss")).toEqual([]);
  expect(textOf(runsOnRow())).toBe("Runs onCodex");
});

it("#6725: a bot that moved off a subscription still names the job it runs there, and removing it says so", async () => {
  await mount({ moss: "codex", listed: ["codex", "desk"], other: DESK });
  expect(textOf(runsOnRow())).toBe("Runs onCodex“Count the jars” still running on Codex · Desk");
  await press("Remove…");
  expect(asks()).toEqual([
    `Remove Codex · Desk? Moss's task “Count the jars” keeps running on Codex · Desk until it ends. ${FOLDERS}`,
  ]);
});

it("#6725: the removal's confirmation says the chat will ask about a waiting message only on an engine that keeps it as sent; Cancel changes nothing", async () => {
  const listed = ["codex", "desk"];
  const asksFirst =
    "If a message is waiting for this subscription, the chat will ask before sending it with another one.";
  // A job on it, an idle bot on it, and a bot that moved off it, with a job there and with none.
  const cases: [Facts, string][] = [
    [
      { moss: "desk", listed, main: DESK },
      "Moss's main task keeps running on Codex · Desk until it ends. New work for Moss goes to Codex. ",
    ],
    [{ moss: "desk", listed }, "Moss moves to Codex. "],
    [
      { moss: "codex", listed, other: DESK },
      "Moss's task “Count the jars” keeps running on Codex · Desk until it ends. ",
    ],
    [{ moss: "codex", listed }, ""],
  ];
  for (const [facts, said] of cases)
    for (const waitsAsSent of [true, false, undefined]) {
      const at = await mount({ ...facts, waitsAsSent });
      const before = page();
      expect(before).not.toContain("If a message is waiting");
      await press("Remove…");
      const rule = waitsAsSent ? `${asksFirst} ` : "";
      expect(asks()).toEqual([`Remove Codex · Desk? ${said}${rule}${FOLDERS}`]);
      await press("Cancel");
      expect(asks()).toEqual([]);
      expect(page()).toBe(before);
      expect(at.asked).toEqual([]);
      await act(() => shown!.unmount());
    }
});

it("#6725: a bot with jobs on several subscriptions at once names each job with its own, and removing one names only what runs there", async () => {
  const listed = ["codex", "desk", "spare"];
  const at = await mount({ moss: "codex", listed, main: DESK, other: { id: "spare" } });
  expect(textOf(runsOnRow())).toBe(
    "Runs onCodexMain task still running on Codex · Desk · “Count the jars” still running on Codex · Spare",
  );
  await press("Remove…");
  expect(asks()).toEqual([
    `Remove Codex · Desk? Moss's main task keeps running on Codex · Desk until it ends. ${FOLDERS}`,
  ]);
  await press("Cancel");
  await at.becomes({ main: { ...GONE, id: "desk-1" } });
  expect(textOf(runsOnRow())).toContain(
    "Main task still running on Codex · Desk (removed) · “Count",
  );
  // One runs where the bot's new work goes, then the other ends: neither is said to run elsewhere.
  await at.becomes({ main: { id: "codex" } });
  expect(textOf(runsOnRow())).toBe("Runs onCodex“Count the jars” still running on Codex · Spare");
  await at.becomes({ other: undefined });
  expect(textOf(runsOnRow())).toBe("Runs onCodex");
});

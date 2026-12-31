// New bot and an added subscription's own sign-in (#6485): what it says of itself decides whether a
// bot can start on it, never its agent's default, whichever of the two is signed in.
import {
  initialAccountsState,
  initialState,
  type BotHome,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attemptAfter,
  attemptDone,
  attemptFor,
  keptAttempt,
} from "../src/bots/first-request-window.ts";
import { firstDraft } from "../src/bots/first-request.ts";
import { useHeldCreates } from "../src/bots/held-creates.ts";
import { recall, remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";
import { setProvidersPageHandler } from "../src/bots/providers-page.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
/** What a check drew, taken away after it: a dialog left open holds the next one's Create. */
const drawn: Renderer[] = [];
beforeEach(() => void vi.stubGlobal("innerHeight", 900));
afterEach(async () => {
  await act(async () => drawn.splice(0).forEach((tree) => tree.unmount()));
  remember("new-bot", null);
  remember(firstDraft("gw"), null);
  for (const first of [false, true]) {
    const kept = keptAttempt("gw", first);
    if (kept) attemptDone(kept, first);
  }
  vi.unstubAllGlobals();
});

type Own = GatewayAccount["ownSignIn"];
const DEFAULT = "codex:codex";
const WORK = "codex:w1";

const row = (id: string, more: Partial<GatewayAccount> = {}): GatewayAccount => ({
  ...{ id, provider: id.split(":")[0]!, label: "Default", type: null, status: "ok" },
  ...{ expiresAt: null, kind: "subscription", made: null, keptBy: null, logoutSupported: false },
  ...{ title: "Your ChatGPT plan", subscription: id.split(":")[1]! },
  ...more,
});
/**
 * Codex's own and Work, as the engine's client folds them: Work's `status` is Codex's own, and
 * `ownSignIn` is what a look of Work's folder found.
 */
const both = (own: "ok" | "missing", work: Own, more: Partial<GatewayAccount> = {}) => [
  row(DEFAULT, { status: own }),
  row(WORK, {
    status: own,
    label: "Work",
    title: "Work",
    ...(work && { ownSignIn: work }),
    ...more,
  }),
];
/** What stands under Create once the one shown went: its name on its row, and what to do. */
const gone = (name: string) => `${name} isn't available right now. Choose a subscription.`;
const OPENCODE = "opencode:opencode";
const openCode = (more: Partial<GatewayAccount> = {}) =>
  row(OPENCODE, { title: "OpenCode", freeModels: "chosen", ...more });
const model = (provider: string) => ({
  ...{ provider, id: "default", name: `${provider} picks`, available: true, levels: [] },
  defaultLevel: null,
});

const stateOf = (
  accounts: GatewayAccount[],
  more: { at?: number; bindings?: string[]; homes?: boolean } = {},
): ClawtrateState => {
  const read = { gatewayId: "gw", target: 1, connectedAt: more.at ?? 1 };
  return {
    ...initialState,
    connection: {
      ...{ ...initialState.connection, ...read, status: "connected", gatewayUrl: "ws://e" },
      ...{ engine: true, computer: "this Mac", canOperate: true, canManage: true },
    },
    engineAgents: [
      { agent: "codex", state: "ready", canSignIn: true } as EngineAgent,
      { agent: "claude", state: "ready", canSignIn: true } as EngineAgent,
    ],
    ...(more.homes && {
      botHomeId: "mac",
      botHomes: [
        {
          ...{ id: "mac", name: "this Mac", kind: "here", current: true, connected: true },
          ...{ gatewayId: "gw", bots: [], canManage: true, canOperate: true },
        } as unknown as BotHome,
      ],
    }),
    accounts: {
      ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: read },
      ...{ labels: true, accounts, models: ["codex", "claude", "opencode"].map(model) },
      bindings: (more.bindings ?? []).map((account, n) => ({
        ...{ botId: `b${n}`, provider: "codex", model: "default", account, mode: "account" },
      })) as never,
    },
  };
};

/** New bot opened again on what it kept. */
const reopen = (state: ClawtrateState) => open(state, { kept: true });

/** First setup as the app started again draws it: from fresh modules, with only what is on the disk. */
async function restart(state: ClawtrateState, first = true) {
  await act(async () => drawn.splice(0).forEach((tree) => tree.unmount()));
  vi.resetModules();
  const [bridge, screen] = await Promise.all([
    import("../src/bridge.tsx"),
    import("../src/bots/NewBot.tsx"),
  ]);
  return open(state, { first, kept: true, app: { ...bridge, ...screen } });
}

/** The browser's storage, empty, which outlives a restart. */
function disk() {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    key: (at: number) => [...kept.keys()][at] ?? null,
    get length() {
      return kept.size;
    },
  });
}

/** The dialog on its Runs on step, or first setup, over a state a check can change. */
async function open(
  start: ClawtrateState,
  {
    first = false,
    draft = {},
    setUp = null,
    kept = false,
    app = { BridgeProvider, NewBot },
    chooseFolder,
    answer = () => new Promise(() => {}),
  }: {
    first?: boolean;
    draft?: object;
    setUp?: EngineAgent["agent"] | null;
    kept?: boolean;
    app?: { BridgeProvider: typeof BridgeProvider; NewBot: typeof NewBot };
    /** What the engine answers a command with; without it, nothing yet. */
    answer?: (command: BridgeCommand) => Promise<unknown>;
    chooseFolder?: ClawtrateBridge["chooseFolder"];
  } = {},
) {
  let state = start;
  const sent: BridgeCommand[] = [];
  const onClose = vi.fn();
  const bridge = {
    chooseFolder,
    getState: () => state,
    subscribe: () => () => {},
    send: (command: BridgeCommand) => {
      sent.push(command);
      return Promise.resolve();
    },
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return answer(command);
    },
  } as unknown as ClawtrateBridge;
  const onCreated = vi.fn();
  if (!first && !kept)
    remember("new-bot", {
      draft: { name: "Ada", job: "Plans trips.", picture: null, account: null, ...draft },
      step: "account",
    });
  const shown = () =>
    createElement(app.BridgeProvider, {
      bridge,
      children: createElement(app.NewBot, {
        ...{ state, first, setUp, canSetUp: true, onClose, onCreated },
      }),
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(shown());
  });
  drawn.push(tree);
  const radio = (id: string) =>
    tree.root.findAll((node) => node.type === "button" && node.props["data-value"] === id)[0]!;
  const button = (name: string) =>
    tree.root.findAll((node) => node.type === "button" && textOf(node) === name)[0];
  const press = (node: { props: Record<string, unknown> }) =>
    act(async () => (node.props.onClick as () => void)());
  return {
    onClose,
    onCreated,
    radio,
    button,
    /** Each Sign in, by what is heard of it. */
    signIns: () =>
      tree.root
        .findAll((node) => node.type === "button" && textOf(node) === "Sign in")
        .map((node) => node.props["aria-label"] ?? "Sign in"),
    press,
    choose: (id: string) => press(radio(id)),
    /** Whether a row can be chosen, and what is heard of it. */
    can: (id: string) => radio(id).props["aria-disabled"] !== true,
    heard: (id: string) => String(radio(id).props["aria-label"]).replaceAll("\u00a0", " "),
    chosen: () =>
      tree.root
        .findAll((node) => node.type === "button" && node.props["aria-checked"] === true)
        .flatMap((node) => node.props["data-value"] ?? []),
    create: () =>
      tree.root.findAll(
        (node) => node.type === "button" && node.props["data-testid"] === "create",
      )[0]!,
    /** The lines under Create, as they are said. */
    text: () =>
      tree.root
        .findAll((node) => node.type === "p" && node.props.className !== "b-lead")
        .map((node) => textOf(node))
        .join("\n")
        .replaceAll("\u00a0", " "),
    /** What is in a field now. */
    value: (at: string) =>
      tree.root.findAll(
        ({ type, props }) => (type === "input" || type === "textarea") && props.id === at,
      )[0]!.props.value,
    type: (at: string, value: string) =>
      act(async () =>
        (
          tree.root.findAll(
            ({ type, props }) => (type === "input" || type === "textarea") && props.id === at,
          )[0]!.props.onChange as (event: object) => void
        )({ target: { value } }),
      ),
    creates: () => sent.filter((each) => each.type === "createBot" && each.name !== " "),
    /** What closes a Create's id: it can make no bot, so the engine only says which one it made. */
    closes: () => sent.filter((each) => each.type === "createBot" && each.name === " "),
    looksAsked: () => sent.filter((each) => each.type === "refreshAccounts"),
    now: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        tree.update(shown());
      }),
    close: () => act(async () => tree.update(null)),
  };
}

describe("New bot goes by each subscription's own sign-in", () => {
  for (const first of [false, true]) {
    const where = first ? "first setup" : "New bot";

    it(`#8095: ${where} keeps Ask me first when the previous bot runs on the program just set up`, async () => {
      const kiro = "kiro:kiro";
      const state = stateOf([row(kiro), row(DEFAULT)], { bindings: [kiro] });
      state.engineAgents!.push({ ...state.engineAgents![0]!, agent: "kiro", canAskFirst: false });
      state.accounts.models.push(model("kiro"));
      const draft = { permissions: "ask", job: "Plans trips.", name: "Ada", account: null };
      if (first) remember(firstDraft("gw"), { ...draft, gatewayId: "gw" });
      const dialog = await open(state, { first, draft, setUp: "kiro" });
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: DEFAULT, permissions: "ask" }]);
    });

    it(`#6485: ${where} offers and starts on Work signed in while Codex's own is signed out`, async () => {
      const dialog = await open(stateOf(both("missing", "ready")), { first });
      expect([dialog.can(DEFAULT), dialog.can(WORK)]).toEqual([false, true]);
      expect(dialog.heard(DEFAULT)).toBe("Codex, Not signed in");
      expect(dialog.heard(WORK)).toBe("Codex · Work");
      expect(dialog.chosen()).toEqual([WORK]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: WORK, provider: "codex" }]);
    });

    it(`#6485: ${where} never offers Work signed out while Codex's own is signed in`, async () => {
      const dialog = await open(stateOf(both("ok", "not-signed-in")), { first });
      expect([dialog.can(DEFAULT), dialog.can(WORK)]).toEqual([true, false]);
      expect(dialog.heard(WORK)).toBe("Codex · Work, Not signed in");
      expect(dialog.chosen()).toEqual([DEFAULT]);
      await dialog.choose(WORK);
      expect(dialog.chosen()).toEqual([DEFAULT]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: DEFAULT }]);
    });

    it(`#6485: ${where} offers both signed in, and neither signed out`, async () => {
      const dialog = await open(stateOf(both("ok", "ready")), { first });
      expect([dialog.can(DEFAULT), dialog.can(WORK)]).toEqual([true, true]);
      await dialog.close();
      remember("new-bot", null);
      const none = await open(stateOf(both("missing", "not-signed-in")), { first });
      expect([none.can(DEFAULT), none.can(WORK)]).toEqual([false, false]);
      expect(none.chosen()).toEqual([]);
      expect(none.create().props.disabled).toBe(true);
    });

    it(`#6485: ${where} holds the draft on Work when it signs out, and makes the bot there once it is back`, async () => {
      const dialog = await open(stateOf(both("ok", "ready")), { first });
      await dialog.choose(WORK);
      await dialog.now(stateOf(both("ok", "not-signed-in")));
      expect(dialog.chosen()).toEqual([WORK]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.text()).toContain(
        "Codex · Work isn't signed in on this Mac, so it can't run this bot.",
      );
      await dialog.press(dialog.create());
      expect(dialog.creates()).toEqual([]);
      await dialog.now(stateOf(both("ok", "ready")));
      expect(dialog.chosen()).toEqual([WORK]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: WORK }]);
    });

    it(`#6485: ${where} leads from Work signed out to its own sign-in, with the draft kept`, async () => {
      const opened: string[] = [];
      const forget = setProvidersPageHandler((account) => opened.push(account));
      const dialog = await open(stateOf(both("ok", "ready")), { first });
      await dialog.choose(WORK);
      expect(dialog.button("Sign in")).toBeUndefined();
      const out = stateOf(both("ok", "not-signed-in"));
      await dialog.now({ ...out, connection: { ...out.connection, status: "reconnecting" } });
      expect(dialog.button("Sign in")).toBeUndefined();
      await dialog.now(out);
      await dialog.press(dialog.button("Sign in")!);
      expect(opened).toEqual([WORK]);
      expect(dialog.onClose).toHaveBeenCalledTimes(1);
      const kept = first
        ? recall<{ account: string }>(firstDraft("gw"))
        : recall<{ draft: { account: string; job: string } }>("new-bot")?.draft;
      expect(kept).toMatchObject({ account: WORK, ...(first ? {} : { job: "Plans trips." }) });
      forget();
    });
  }

  it("#6485: only a finished look makes Work usable, and a row says what is known of it", async () => {
    const said: [Own, Partial<GatewayAccount>, string, boolean][] = [
      ["unchecked", {}, "Codex · Work, Not checked yet", false],
      ["unchecked", { neverSignedIn: true }, "Codex · Work, Not signed in", false],
      ["not-found", {}, "Codex · Work, Not on this Mac", false],
      [
        "not-signed-in",
        { ownSignedOutBecause: "unreachable" },
        "Codex · Work, Clawtrate can’t reach this sign-in",
        false,
      ],
      // Its program is there and doesn't say, as OpenCode's: nothing is known against it.
      ["unknown", {}, "Codex · Work", true],
      // An engine that says nothing of it.
      [undefined, {}, "Codex · Work", true],
    ];
    for (const [work, more, heard, can] of said) {
      const dialog = await open(stateOf(both("ok", work, more)));
      expect([dialog.heard(WORK).replace(/\.$/, ""), dialog.can(WORK)]).toEqual([heard, can]);
      await dialog.close();
      remember("new-bot", null);
    }
  });

  it("#6485: with Codex's own signed out, what is said of Work is what its own look found, never Codex's", async () => {
    const line = "so it can't run this bot.";
    const said: [Own, Partial<GatewayAccount>, string, string | null][] = [
      ["unchecked", {}, ", Not checked yet", `Codex · Work hasn't been checked yet, ${line}`],
      [
        ...(["unchecked", { neverSignedIn: true }, ", Not signed in"] as const),
        `Codex · Work isn't signed in on this Mac, ${line}`,
      ],
      ["not-signed-in", {}, ", Not signed in", `Codex · Work isn't signed in on this Mac, ${line}`],
      [
        ...(["not-signed-in", { ownSignedOutBecause: "unreachable" }] as const),
        ...([
          ", Clawtrate can’t reach this sign-in",
          "Clawtrate can’t reach this sign-in",
        ] as const),
      ],
      ["not-found", {}, ", Not on this Mac", `Codex isn't on this Mac, ${line}`],
      ["unknown", {}, "", null],
      ["ready", {}, "", null],
      // An engine that says nothing of it has only Codex's own.
      [undefined, {}, ", Not signed in", `Codex · Work isn't signed in on this Mac, ${line}`],
    ];
    for (const [work, more, heard, under] of said)
      for (const first of [false, true]) {
        const dialog = await open(stateOf(both("missing", work, more)), {
          first,
          draft: { account: WORK, provider: "codex", model: "default" },
        });
        const why = JSON.stringify([work, more, first]);
        expect(dialog.heard(WORK).replace(/\.$/, ""), why).toBe(`Codex · Work${heard}`);
        expect(dialog.can(WORK), why).toBe(under === null);
        if (!first && under !== null) expect(dialog.text(), why).toContain(under);
        await dialog.close();
        remember("new-bot", null);
        remember(firstDraft("gw"), null);
      }
  });

  it("#6485: after a restart with Codex's own signed out, Work waits for its look, and one that never ends leaves Check again", async () => {
    for (const first of [false, true]) {
      const dialog = await open(stateOf(both("missing", "unchecked"), { bindings: [WORK] }), {
        first,
      });
      expect(dialog.chosen()).toEqual([WORK]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.text()).toContain("Codex · Work hasn't been checked yet");
      // Only Codex's own, which is signed out, has Sign in.
      expect(dialog.signIns()).toEqual(["Sign in to Codex"]);
      await dialog.press(dialog.button("Check again")!);
      expect(dialog.looksAsked().at(-1)).toMatchObject({ fresh: true, named: true });
      // That look failed: nothing new is known.
      await dialog.now(stateOf(both("missing", "unchecked"), { bindings: [WORK] }));
      expect(dialog.heard(WORK)).toMatch(/^Codex · Work, Not checked yet\.?$/);
      await dialog.now(stateOf(both("missing", "ready"), { bindings: [WORK] }));
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: WORK }]);
      await dialog.close();
      remember("new-bot", null);
      attemptDone(keptAttempt("gw", first)!, first);
    }
  });

  it("#6485: subscriptions that read alike are told apart by which one was chosen, never by name", async () => {
    const twin = (id: string, own: NonNullable<Own>) =>
      row(id, { label: "Fieldwork", title: "Fieldwork", ownSignIn: own });
    const list = [
      row(DEFAULT),
      twin("codex:a", "not-signed-in"),
      twin("codex:b", "ready"),
      twin("claude:c", "ready"),
    ];
    const dialog = await open(stateOf(list));
    expect(list.map(({ id }) => dialog.can(id))).toEqual([true, false, true, true]);
    await dialog.choose("codex:b");
    // The other of that name changes; the one chosen doesn't.
    await dialog.now(stateOf([list[0]!, twin("codex:a", "ready"), ...list.slice(2)]));
    expect(dialog.chosen()).toEqual(["codex:b"]);
    await dialog.press(dialog.create());
    expect(dialog.creates()).toMatchObject([{ account: "codex:b", provider: "codex" }]);
  });
});

describe("New bot reads each added subscription again", () => {
  it("#6485: as it opens, after a reconnect, and on Check again beside one not checked", async () => {
    const dialog = await open(stateOf(both("ok", "unchecked")));
    expect(dialog.looksAsked()).toEqual([{ type: "refreshAccounts", named: true }]);
    await dialog.now(stateOf(both("ok", "unchecked"), { at: 2 }));
    expect(dialog.looksAsked()).toHaveLength(2);
    await dialog.press(dialog.button("Check again")!);
    expect(dialog.looksAsked().at(-1)).toEqual({
      ...{ type: "refreshAccounts", fresh: true, named: true },
    });
  });

  it("#6485: the last bot's subscription is suggested while it is looked at, and Create waits for that look", async () => {
    const last = { bindings: [WORK] };
    for (const own of ["ok", "missing"] as const) {
      const dialog = await open(stateOf(both(own, "unchecked"), last));
      expect(dialog.chosen()).toEqual([WORK]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.button("Set up an agent")).toBeUndefined();
      await dialog.now(stateOf(both(own, "ready"), last));
      expect(dialog.chosen()).toEqual([WORK]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: WORK }]);
      await dialog.close();
      remember("new-bot", null);
      attemptDone(keptAttempt("gw")!);
    }
  });
});

describe("the subscription shown with a folder preview", () => {
  const onMac = (accounts: GatewayAccount[]): ClawtrateState => {
    const state = stateOf(accounts, { homes: true });
    return {
      ...state,
      projectFolders: true,
      connection: { ...state.connection, scopes: ["owner"] },
    };
  };

  async function preview(first: boolean) {
    const dialog = await open(onMac(both("ok", "ready", { startsHere: true })), {
      first,
      kept: true,
      chooseFolder: async () => "Garden",
      answer: async (command) =>
        command.type === "previewBotFolder"
          ? {
              path: command.path,
              name: "Garden",
              job: "Plan what to plant.",
              instructions: "Check the forecast.",
              sources: ["AGENTS.md", "README.md"],
              left: [],
            }
          : undefined,
    });
    await dialog.press(dialog.button("From a folder")!);
    expect(dialog.value("b-job")).toBe("Plan what to plant.");
    await dialog.type("b-project-instructions", "Check the soil.");
    if (!first) await dialog.press(dialog.button("Next")!);
    expect(dialog.chosen()).toEqual([WORK]);
    expect(dialog.create().props.disabled).toBe(false);
    return dialog;
  }

  it("#8115: first setup keeps the folder's subscription when it signs out", async () => {
    const dialog = await preview(true);
    await dialog.now(onMac(both("ok", "not-signed-in", { startsHere: true })));
    expect(dialog.chosen()).toEqual([WORK]);
    expect(dialog.create().props.disabled).toBe(true);
    expect(dialog.value("b-project-instructions")).toBe("Check the soil.");
  });

  it("#8115: New bot waits for a choice when the folder's suggested subscription disappears", async () => {
    const dialog = await preview(false);
    await dialog.now(onMac([row(DEFAULT)]));
    expect(dialog.chosen()).toEqual([]);
    expect(dialog.create().props.disabled).toBe(true);
    expect(dialog.text()).toContain(gone("Codex · Work"));
    await dialog.choose(DEFAULT);
    expect(dialog.create().props.disabled).toBe(false);
  });
});

describe("a choice is never changed for the person", () => {
  it("#6485: first setup with something typed stays on the subscription it showed when another signs in or that one signs out", async () => {
    const dialog = await open(stateOf(both("missing", "ready")), { first: true });
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.type("b-job", "Plans trips.");
    await dialog.now(stateOf(both("ok", "ready")));
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.now(stateOf(both("ok", "not-signed-in")));
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.press(dialog.create());
    expect(dialog.creates()).toEqual([]);
    expect(dialog.text()).toContain("Codex · Work isn't signed in on this Mac");
    await dialog.now(stateOf(both("ok", "ready")));
    await dialog.press(dialog.create());
    expect(dialog.creates()).toMatchObject([{ account: WORK }]);
  });

  it("#6485: New bot starts nowhere else once the one it suggested was removed", async () => {
    const last = { bindings: [WORK] };
    const dialog = await open(stateOf(both("ok", "ready"), { ...last, homes: true }), {
      draft: { homeId: "mac" },
    });
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.now(stateOf([row(DEFAULT)], { homes: true }));
    expect(dialog.chosen()).toEqual([]);
    expect(dialog.create().props.disabled).toBe(true);
    expect(dialog.text()).toContain(gone("Codex · Work"));
  });

  it("#6485: Work stays chosen across a reconnect with other machines listed, signed in or out", async () => {
    const homes = { homes: true };
    const dialog = await open(stateOf(both("ok", "ready"), homes), { draft: { homeId: "mac" } });
    await dialog.choose(WORK);
    await dialog.now(stateOf(both("ok", "unchecked"), { ...homes, at: 2 }));
    expect(dialog.chosen()).toEqual([WORK]);
    expect(dialog.create().props.disabled).toBe(true);
    await dialog.now(stateOf(both("ok", "not-signed-in"), { ...homes, at: 2 }));
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.now(stateOf(both("ok", "ready"), { ...homes, at: 2 }));
    await dialog.press(dialog.create());
    expect(dialog.creates()).toMatchObject([{ account: WORK }]);
  });

  it("#6485: losing and getting back the right to make bots leaves the choice empty, says why, and starts on no other plan", async () => {
    const homes = { homes: true };
    const start = () => stateOf(both("ok", "ready"), homes);
    const dialog = await open(start(), { draft: { homeId: "mac" } });
    await dialog.choose(WORK);
    await dialog.type("b-request", "Plan my week.");
    const now = start();
    await dialog.now({ ...now, connection: { ...now.connection, canManage: false } });
    await dialog.now(now);
    const waits = async (at: typeof dialog) => {
      expect(at.chosen()).toEqual([]);
      expect(at.create().props.disabled).toBe(true);
      expect(at.text()).toContain(gone("Codex · Work"));
      expect(at.value("b-request")).toBe("Plan my week.");
      await at.press(at.create());
      expect(at.creates()).toEqual([]);
    };
    await waits(dialog);
    // Also once New bot is opened again.
    await dialog.close();
    const again = await reopen(start());
    await waits(again);
    await again.choose(DEFAULT);
    expect(again.text()).not.toContain("isn't available right now");
    await again.press(again.button("Create and ask")!);
    expect(again.creates()).toMatchObject([{ account: DEFAULT, name: "Ada", job: "Plans trips." }]);
  });

  it("#6485: with Work removed, nothing takes its place until the person chooses", async () => {
    for (const homes of [false, true]) {
      const dialog = await open(stateOf(both("ok", "ready"), { homes }), {
        draft: homes ? { homeId: "mac" } : {},
      });
      await dialog.choose(WORK);
      await dialog.now(stateOf([row(DEFAULT)], { homes }));
      expect(dialog.chosen()).toEqual([]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.text()).toContain(gone("Codex · Work"));
      await dialog.close();
    }
  });

  it("#6485: the line that says Work went uses the name its row had last", async () => {
    const dialog = await open(stateOf(both("ok", "ready")));
    await dialog.choose(WORK);
    await dialog.now(
      stateOf([row(DEFAULT), row(WORK, { label: "Studio", title: "Studio", ownSignIn: "ready" })]),
    );
    await dialog.now(stateOf([row(DEFAULT)]));
    expect(dialog.text()).toContain(gone("Codex · Studio"));
  });

  for (const how of ["shown", "shown beside typed words", "chosen"] as const)
    it(`#6485: first setup starts on no other plan once the one ${how} was removed`, async () => {
      const dialog = await open(stateOf(both("missing", "ready")), { first: true });
      expect(dialog.chosen()).toEqual([WORK]);
      if (how === "chosen") await dialog.choose(WORK);
      if (how !== "shown") await dialog.type("b-job", "Plans trips.");
      await dialog.now(stateOf([row(DEFAULT), row("claude:claude")]));
      expect(dialog.chosen()).toEqual([]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.text()).toContain(gone("Codex · Work"));
      expect(dialog.value("b-job")).toBe(how === "shown" ? "" : "Plans trips.");
      await dialog.press(dialog.create());
      expect(dialog.creates()).toEqual([]);
      await dialog.choose("claude:claude");
      expect(dialog.text()).not.toContain("isn't available right now");
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: "claude:claude" }]);
    });

  it("#6485: first setup with something typed stays on the only one it showed when a plan signs in, and starts on no other once that went", async () => {
    const kiro = row("kiro:kiro", { title: "Kiro" });
    const at = (list: GatewayAccount[]) => {
      const state = stateOf(list);
      return { ...state, accounts: { ...state.accounts, models: ["kiro", "codex"].map(model) } };
    };
    const dialog = await open(at([kiro]), { first: true });
    expect(dialog.chosen()).toEqual(["kiro:kiro"]);
    await dialog.type("b-job", "Plans trips.");
    await dialog.now(at([row(DEFAULT), kiro]));
    expect(dialog.chosen()).toEqual(["kiro:kiro"]);
    await dialog.now(at([row(DEFAULT)]));
    expect(dialog.chosen()).toEqual([]);
    expect(dialog.create().props.disabled).toBe(true);
    expect(dialog.text()).toContain(gone("Kiro"));
  });

  it("#6485: OpenCode on its own default stays chosen across a reconnect, and nothing takes its place once it went", async () => {
    const homes = { homes: true };
    const list = [row(DEFAULT), openCode()];
    const dialog = await open(stateOf(list, homes), { draft: { homeId: "mac" } });
    expect(dialog.chosen()).toEqual([DEFAULT]);
    await dialog.choose(OPENCODE);
    const again = stateOf(list, { ...homes, at: 2 });
    await dialog.now({ ...again, connection: { ...again.connection, status: "reconnecting" } });
    await dialog.now(again);
    expect(dialog.chosen()).toEqual([OPENCODE]);
    await dialog.now(stateOf([row(DEFAULT)], { ...homes, at: 3 }));
    expect(dialog.chosen()).toEqual([]);
    expect(dialog.create().props.disabled).toBe(true);
    expect(dialog.text()).toContain(gone("OpenCode"));
    await dialog.now(stateOf(list, { ...homes, at: 4 }));
    expect(dialog.chosen()).toEqual([OPENCODE]);
    await dialog.press(dialog.create());
    expect(dialog.creates()).toMatchObject([{ account: OPENCODE, provider: "opencode" }]);
  });

  it("#6485: a machine confirmed again on Try again keeps the subscription chosen on it", async () => {
    const homes = { homes: true };
    const start = stateOf(both("ok", "ready"), homes);
    const dialog = await open(start, { draft: { homeId: "mac" } });
    await dialog.choose(WORK);
    const elsewhere = { ...start, connection: { ...start.connection, gatewayId: "other" } };
    await dialog.now(elsewhere);
    await dialog.press(dialog.button("Try again")!);
    await dialog.now(start);
    expect(dialog.chosen()).not.toEqual([DEFAULT]);
    expect(recall<{ draft: { account: string } }>("new-bot")?.draft.account).toBe(WORK);
  });
});

describe("first setup's subscription, shown and never pressed, after the app starts again", () => {
  beforeEach(disk);
  /** First setup showing Work, with a job typed. */
  const typed = async () => {
    const dialog = await open(stateOf(both("missing", "ready")), { first: true });
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.type("b-job", "Plans trips.");
    return dialog;
  };

  it("#6485: it stays when a plan listed before it has signed in, and the bot is made there", async () => {
    await typed();
    // Twice: what a start only read is still there for the next.
    await restart(stateOf(both("ok", "ready")));
    const again = await restart(stateOf(both("ok", "ready")));
    expect(again.chosen()).toEqual([WORK]);
    expect(again.value("b-job")).toBe("Plans trips.");
    await again.press(again.create());
    expect(again.creates()).toMatchObject([{ account: WORK, job: "Plans trips." }]);
  });

  it("#6485: once it was removed, nothing is chosen, the typed words stay and Create waits for a choice", async () => {
    await typed();
    const again = await restart(stateOf([row(DEFAULT), row("claude:claude")]));
    expect(again.chosen()).toEqual([]);
    expect(again.create().props.disabled).toBe(true);
    expect(again.text()).toContain(gone("Codex · Work"));
    expect(again.value("b-job")).toBe("Plans trips.");
    await again.press(again.create());
    expect(again.creates()).toEqual([]);
    await again.choose("claude:claude");
    await again.press(again.create());
    expect(again.creates()).toMatchObject([{ account: "claude:claude", job: "Plans trips." }]);
  });

  it("#6485: signed out since, it stays chosen and holds Create beside a plan that is signed in", async () => {
    await typed();
    const again = await restart(stateOf(both("ok", "not-signed-in")));
    expect(again.chosen()).toEqual([WORK]);
    expect(again.create().props.disabled).toBe(true);
    expect(again.text()).toContain("Codex · Work isn't signed in on this Mac");
    await again.press(again.create());
    expect(again.creates()).toEqual([]);
  });

  it("#6485: it is kept too when the words were typed before it was first shown, and by the name it had last", async () => {
    const dialog = await open(stateOf(both("missing", "not-signed-in")), { first: true });
    expect(dialog.chosen()).toEqual([]);
    await dialog.type("b-job", "Plans trips.");
    await dialog.now(stateOf(both("missing", "ready")));
    expect(dialog.chosen()).toEqual([WORK]);
    const studio = { label: "Studio", title: "Studio" };
    await dialog.now(stateOf(both("missing", "ready", studio)));
    expect((await restart(stateOf(both("ok", "ready", studio)))).chosen()).toEqual([WORK]);
    const again = await restart(stateOf([row(DEFAULT)]));
    expect(again.chosen()).toEqual([]);
    expect(again.create().props.disabled).toBe(true);
    expect(again.text()).toContain(gone("Codex · Studio"));
  });

  it("#6485: it comes back with the words when the engine answers only after first setup opened", async () => {
    await typed();
    const now = stateOf(both("ok", "ready"));
    const again = await restart({ ...now, connection: { ...now.connection, gatewayId: null } });
    await again.now(now);
    expect(again.value("b-job")).toBe("Plans trips.");
    expect(again.chosen()).toEqual([WORK]);
  });

  it("#6485: with nothing typed or chosen, first setup goes by the default again", async () => {
    const dialog = await open(stateOf(both("missing", "ready")), { first: true });
    expect(dialog.chosen()).toEqual([WORK]);
    const again = await restart(stateOf(both("ok", "ready")));
    expect(again.chosen()).toEqual([DEFAULT]);
    await again.press(again.create());
    expect(again.creates()).toMatchObject([{ account: DEFAULT }]);
  });
});

describe("a Create held for Work", () => {
  const CHOSE = {
    ...{ name: "Ada", account: WORK, provider: "codex", model: "default" },
    ...{ effort: null, permissions: "ask" as const },
  };
  /** The window with New bot closed, its Create waiting. */
  async function held(state: ClawtrateState) {
    const sent: BridgeCommand[] = [];
    const take = (command: BridgeCommand) => {
      sent.push(command);
      return new Promise<never>(() => {});
    };
    const bridge = {
      getState: () => state,
      invoke: take,
      send: take,
    } as unknown as ClawtrateBridge;
    const Window = () => (useHeldCreates(bridge, state), null);
    // Its last try went on an earlier connection, so it goes again by itself on this one.
    attemptAfter(
      attemptFor(null, "", [], "gw", CHOSE, false, "earlier"),
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    );
    await act(async () => void drawn.push(create(createElement(Window))));
    return sent;
  }

  it("#6485: goes again to Work once its own look says it is signed in, whatever Codex's own is", async () => {
    expect(await held(stateOf(both("missing", "ready")))).toMatchObject([
      { type: "createBot", account: WORK },
    ]);
  });

  it("#6485: waits for a look of Work, and never goes while Work is signed out", async () => {
    expect(await held(stateOf(both("ok", "unchecked")))).toEqual([
      { type: "refreshAccounts", named: true },
    ]);
    attemptDone(keptAttempt("gw")!);
    expect(await held(stateOf(both("ok", "not-signed-in")))).toEqual([]);
  });

  it("#6485: New bot opened on it keeps it while Work is being looked at", async () => {
    attemptAfter(
      attemptFor(null, "", [], "gw", CHOSE),
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    );
    const dialog = await open(stateOf(both("ok", "unchecked")));
    expect(dialog.chosen()).toEqual([WORK]);
    expect(dialog.text()).not.toContain("can't be used now");
    await dialog.press(dialog.create());
    expect(dialog.creates()).toEqual([]);
    expect(keptAttempt("gw")).not.toBeNull();
  });

  for (const first of [false, true]) {
    const where = first ? "first setup" : "New bot";
    const UNCHECKED = stateOf(both("ok", "unchecked"));
    /**
     * Opened on a Create sent on an earlier connection. Its look of Work ends once `look` does, and
     * `became` is what the engine says once it is asked to close that Create's id, `kept` what it
     * then has of it, and `asked` how long it takes to say that it has none yet.
     */
    async function lost(
      became: () => object,
      look: Promise<unknown> = Promise.resolve(),
      kept = "refused",
      asked = async () => {},
    ) {
      attemptAfter(
        attemptFor(null, "Plan Rome.", [], "gw", CHOSE, first, "earlier"),
        new Error(
          "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
        ),
        first,
      );
      const { id } = keptAttempt("gw", first)!;
      let closed = false;
      const answer = async (command: BridgeCommand): Promise<unknown> => {
        if (command.type === "refreshAccounts") return look;
        if (command.type === "readBotMade")
          return closed ? { kind: kept } : asked().then(() => ({ kind: "none" }));
        if (command.type !== "createBot" || command.name !== " ") return new Promise(() => {});
        closed = true;
        return became();
      };
      return { id, dialog: await open(UNCHECKED, { first, answer }) };
    }
    const never = () => {
      throw new Error("A bot's name can't be empty.");
    };
    const unsaid = () => {
      throw new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      );
    };

    it(`#7012: ${where} is free again once Work's look ended with nothing and the engine never got the Create`, async () => {
      const { id, dialog } = await lost(never);
      expect(dialog.closes()).toMatchObject([{ commandId: id }]);
      expect(dialog.creates()).toEqual([]);
      expect(keptAttempt("gw", first)).toBeNull();
      if (!first)
        expect(dialog.text()).toContain(
          "Couldn't create Ada. Its subscription couldn't be checked.",
        );
      await dialog.choose(DEFAULT);
      expect(dialog.chosen()).toEqual([DEFAULT]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: DEFAULT }]);
      expect(dialog.creates()[0]).not.toMatchObject({ commandId: id });
    });

    it(`#7012: ${where} opens the bot that Create made, and sends no other`, async () => {
      const { dialog } = await lost(() => ({ botId: "ada", missing: [] }));
      expect(dialog.creates()).toEqual([]);
      expect(dialog.onCreated).toHaveBeenCalledTimes(1);
      expect(dialog.onCreated.mock.calls[0]!.slice(0, 3)).toMatchObject([
        "ada",
        undefined,
        { botId: "ada", text: "Plan Rome." },
      ]);
      expect(keptAttempt("gw", first)).toBeNull();
    });

    it(`#7012: ${where} keeps the Create while Work is looked at, and until the engine has said`, async () => {
      const look = Promise.withResolvers<void>();
      const { dialog } = await lost(unsaid, look.promise);
      expect(dialog.closes()).toEqual([]);
      await act(async () => look.resolve());
      expect(dialog.closes()).toHaveLength(1);
      // Its id may be closed by now: nothing else is chosen, and it never goes again as a Create.
      await dialog.choose(DEFAULT);
      expect(dialog.chosen()).toEqual([WORK]);
      await dialog.now(stateOf(both("ok", "ready"), { at: 2 }));
      expect(dialog.closes()).toHaveLength(2);
      expect(dialog.creates()).toEqual([]);
      expect(keptAttempt("gw", first)).not.toBeNull();
    });

    it(`#7012: ${where} keeps the Create when the engine refused to close its id without writing that down`, async () => {
      const { dialog } = await lost(never, undefined, "none");
      expect(dialog.closes()).toHaveLength(1);
      await dialog.choose(DEFAULT);
      expect(dialog.chosen()).toEqual([WORK]);
      expect(keptAttempt("gw", first)).not.toBeNull();
    });

    it(`#7012: ${where} never closes the Create's id when what the look found comes after its answer`, async () => {
      const asked = Promise.withResolvers<void>();
      const { id, dialog } = await lost(never, undefined, undefined, () => asked.promise);
      await dialog.now(stateOf(both("ok", "ready")));
      await act(async () => asked.resolve());
      expect(dialog.closes()).toEqual([]);
      expect(dialog.creates()).toMatchObject([{ account: WORK, commandId: id }]);
    });

    it(`#7012: ${where} finishes the Create under its id when Work's look finds it signed in`, async () => {
      const look = Promise.withResolvers<void>();
      const { id, dialog } = await lost(never, look.promise);
      await dialog.now(stateOf(both("ok", "ready")));
      await act(async () => look.resolve());
      expect(dialog.creates()).toMatchObject([{ account: WORK, commandId: id }]);
      expect(dialog.closes()).toEqual([]);
    });
  }
});
